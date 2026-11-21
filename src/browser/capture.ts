import type { CDPSession } from 'playwright';

import type { BrowserFrame } from '../shared/browser.ts';

type CapturedFrame = Omit<BrowserFrame, 'generation' | 'browserId' | 'sequence'>;
type ScreencastFrame = {
  sessionId: number;
  data: string;
  metadata: { deviceWidth: number; deviceHeight: number };
};

/** One latest-only queue per visible target. All pixels remain in memory. */
export class BrowserCapture {
  private pending?: CapturedFrame;
  private timer?: ReturnType<typeof setTimeout>;
  private stillTimer?: ReturnType<typeof setInterval>;
  private lastSent = 0;
  private closed = false;
  private takingStill = false;

  constructor(
    private readonly cdp: CDPSession,
    private readonly targetId: string,
    private readonly send: (frame: CapturedFrame) => void,
    private readonly fail: () => void,
  ) {}

  async start(): Promise<void> {
    this.cdp.on('Page.screencastFrame', this.onFrame);
    await this.still();
    await this.cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 60,
      maxWidth: 720,
      maxHeight: 1280,
      everyNthFrame: 1,
    });
    this.stillTimer = setInterval(() => void this.still().catch(this.fail), 1500).unref();
  }

  private readonly onFrame = (event: ScreencastFrame): void => {
    // ACK precedes all validation, rate limits, hidden-state and backpressure drops.
    void this.cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(this.fail);
    if (event.metadata.deviceWidth !== 720 || event.metadata.deviceHeight !== 1280) return;
    this.queue(event.data);
  };

  private async still(): Promise<void> {
    if (this.closed || this.takingStill) return;
    this.takingStill = true;
    try {
      const result: { data: string } = await this.cdp.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 60,
        captureBeyondViewport: false,
      });
      this.queue(result.data);
    } finally {
      this.takingStill = false;
    }
  }

  private queue(jpeg: string): void {
    if (this.closed || jpeg.length > 666668 || Buffer.byteLength(jpeg, 'base64') > 500_000) return;
    this.pending = {
      targetId: this.targetId,
      capturedAt: Date.now(),
      width: 720,
      height: 1280,
      jpeg,
    };
    if (this.timer) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        const frame = this.pending;
        this.pending = undefined;
        if (this.closed || !frame) return;
        this.lastSent = Date.now();
        this.send(frame);
      },
      Math.max(0, 100 - (Date.now() - this.lastSent)),
    ).unref();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.stillTimer);
    this.pending = undefined;
    await this.cdp.send('Page.stopScreencast').catch(() => {});
    this.cdp.off('Page.screencastFrame', this.onFrame);
    await this.cdp.detach().catch(() => {});
  }
}

import type { BrowserContext, CDPSession, Page } from 'playwright';

import type { BrowserDriver } from '../domain/browser/index.ts';
import type { JsonValue } from '../domain/sessions/index.ts';
import type { BrowserFrame, BrowserInput, BrowserTab } from '../shared/browser.ts';
import { BrowserCapture } from './capture.ts';
import { BrowserInputs } from './input.ts';
import { createRestrictedMcp, type RestrictedMcp } from './mcp.ts';

type FrameSink = (frame: Omit<BrowserFrame, 'generation' | 'browserId' | 'sequence'>) => void;

function displayUrl(value: string): string {
  try {
    const url = new URL(value);
    if (!['http:', 'https:', 'about:'].includes(url.protocol)) return '';
    url.username = '';
    url.password = '';
    return url.href.slice(0, 8192);
  } catch {
    return '';
  }
}

export class ManagedBrowserDriver implements BrowserDriver {
  private readonly pages = new Map<string, Page>();
  private browserCdp?: CDPSession;
  private readonly inputs = new BrowserInputs();
  private readonly captures = new Map<string, BrowserCapture>();
  private mcp?: RestrictedMcp;
  private botPage?: Page;
  private captureTail: Promise<void> = Promise.resolve();
  private failed = false;
  private closed = false;

  constructor(
    private readonly context: BrowserContext,
    private readonly outputDir: string,
    private readonly dispose: () => Promise<void>,
    private readonly changed: () => void,
  ) {
    context.pages().forEach((page) => this.observePage(page));
    context.on('page', (page) => this.observePage(page));
    context.on('close', () => {
      this.failed = true;
    });
    this.botPage = context.pages()[0];
  }

  private observePage(page: Page): void {
    this.inputs.observe(page);
    page.on('dialog', () => this.changed());
  }

  async initialize(): Promise<void> {
    const browser = this.context.browser();
    if (!browser) throw new Error('Browser target discovery unsupported');
    this.browserCdp = await browser.newBrowserCDPSession();
    this.mcp = await createRestrictedMcp(this.context, this.outputDir);
    await this.tabs();
  }

  async tabs(): Promise<Array<BrowserTab>> {
    this.assertReady();
    for (const [id, page] of this.pages) if (page.isClosed()) this.pages.delete(id);
    for (const page of this.context.pages()) {
      if ([...this.pages.values()].includes(page)) continue;
      const session = await this.context.newCDPSession(page);
      try {
        const info: { targetInfo: { targetId: string } } =
          await session.send('Target.getTargetInfo');
        this.pages.set(info.targetInfo.targetId, page);
      } finally {
        await session.detach();
      }
    }
    const targets: { targetInfos: Array<{ targetId: string; title: string; url: string }> } =
      await this.browserCdp!.send('Target.getTargets');
    return [...this.pages].flatMap(([targetId, page]) => {
      const target = targets.targetInfos.find((info) => info.targetId === targetId);
      if (!target) return [];
      const dialog = this.inputs.dialog(page);
      return [
        {
          targetId,
          title: target.title.slice(0, 512),
          url: displayUrl(target.url),
          botSelected: page === this.botPage,
          ...(dialog ? { dialog } : {}),
        },
      ];
    });
  }

  list(): Promise<JsonValue> {
    this.assertReady();
    if (!this.mcp) throw new Error('Browser bot detached');
    return this.mcp.list();
  }

  async call(name: string, args: JsonValue): Promise<JsonValue> {
    this.assertReady();
    if (!this.mcp) throw new Error('Browser bot detached');
    const result = await this.mcp.call(name, args);
    if (
      name === 'browser_tabs' &&
      args &&
      typeof args === 'object' &&
      !Array.isArray(args) &&
      args.action === 'select'
    )
      this.botPage = this.context.pages()[args.index as number];
    return result;
  }

  async detachBot(): Promise<void> {
    const mcp = this.mcp;
    await mcp?.detach();
    this.mcp = undefined;
  }

  async refreshBot(): Promise<void> {
    this.assertReady();
    if (this.mcp || !this.botPage || this.botPage.isClosed())
      throw new Error('Browser bot target ended');
    for (const page of this.context.pages()) {
      await page.clearConsoleMessages();
      await page.clearPageErrors();
    }
    // The pinned public Page API has no clearRequests. A new MCP owns only new listeners.
    const mcp = await createRestrictedMcp(this.context, this.outputDir);
    this.mcp = mcp;
    await mcp.call('browser_tabs', { action: 'list' });
    const index = this.context.pages().indexOf(this.botPage);
    if (index < 0) throw new Error('Browser bot target ended');
    await mcp.call('browser_tabs', { action: 'select', index });
    await mcp.call('browser_snapshot', {});
  }

  private page(targetId: string): Page {
    this.assertReady();
    const page = this.pages.get(targetId);
    if (!page || page.isClosed()) throw new Error('Browser target ended');
    return page;
  }

  releaseInputs(targetId: string): Promise<void> {
    const page = this.pages.get(targetId);
    return page ? this.inputs.release(page) : Promise.resolve();
  }

  input(targetId: string, input: BrowserInput): Promise<void> {
    if (this.mcp) return Promise.reject(new Error('Browser bot still attached'));
    return this.inputs.apply(this.page(targetId), input);
  }

  capture(targetIds: Array<string>, sink: FrameSink): Promise<void> {
    this.captureTail = this.captureTail.then(() => this.updateCapture(targetIds, sink));
    return this.captureTail;
  }

  private async updateCapture(targetIds: Array<string>, sink: FrameSink): Promise<void> {
    if (this.closed) return;
    this.assertReady();
    for (const [id, capture] of this.captures) {
      if (targetIds.includes(id)) continue;
      await capture.close();
      this.captures.delete(id);
    }
    for (const targetId of targetIds) {
      if (this.captures.has(targetId)) continue;
      const cdp = await this.context.newCDPSession(this.page(targetId));
      const capture = new BrowserCapture(cdp, targetId, sink, () => {
        this.failed = true;
      });
      this.captures.set(targetId, capture);
      await capture.start();
    }
  }

  private assertReady(): void {
    if (this.closed || this.failed) throw new Error('Browser unavailable');
  }

  async close(): Promise<void> {
    this.closed = true;
    const captures = [...this.captures.values()].map((capture) => capture.close());
    const detached = this.mcp?.close().catch(() => {});
    this.mcp = undefined;
    // A modal can block page CDP. Terminate the owner before awaiting those channels.
    await this.dispose();
    await Promise.all([this.captureTail.catch(() => {}), detached, ...captures]);
  }
}

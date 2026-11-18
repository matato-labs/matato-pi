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
  private readonly discoveries = new WeakMap<Page, Promise<string | undefined>>();
  private readonly loading = new WeakSet<Page>();
  private browserCdp?: CDPSession;
  private readonly inputs = new BrowserInputs();
  private readonly captures = new Map<string, BrowserCapture>();
  private mcp?: RestrictedMcp;
  private botPage?: Page;
  private capturePending?: { targets: Array<string>; sink: FrameSink };
  private captureTail?: Promise<void>;
  private failed = false;
  private closed = false;

  constructor(
    private readonly context: BrowserContext,
    private readonly outputDir: string,
    private readonly dispose: () => Promise<void>,
    private readonly changed: () => void,
  ) {
    context.pages().forEach((page) => this.observePage(page));
    context.on('page', (page) => {
      this.observePage(page);
      this.changed();
    });
    context.on('close', () => {
      this.failed = true;
      if (!this.closed) this.changed();
    });
    this.botPage = context.pages()[0];
  }

  private observePage(page: Page): void {
    this.inputs.observe(page);
    page.on('dialog', () => this.changed());
    page.on('close', () => this.changed());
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
      let discovery = this.discoveries.get(page);
      if (!discovery) {
        discovery = this.discoverTarget(page);
        this.discoveries.set(page, discovery);
      }
      const id = await discovery;
      if (id && !page.isClosed()) this.pages.set(id, page);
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
          ...(this.loading.has(page) ? { loading: true } : {}),
          ...(dialog ? { dialog } : {}),
        },
      ];
    });
  }

  private async discoverTarget(page: Page): Promise<string | undefined> {
    let session: CDPSession | undefined;
    try {
      session = await this.context.newCDPSession(page);
      const info: { targetInfo: { targetId: string } } = await session.send('Target.getTargetInfo');
      // Keep page events independent of frame capture. Loading is best-effort metadata.
      const observer = session;
      session = undefined;
      void this.observeLoading(page, observer).catch(() => observer.detach().catch(() => {}));
      return info.targetInfo.targetId;
    } catch (error) {
      if (!page.isClosed()) throw error;
    } finally {
      await session?.detach().catch((error: Error) => {
        if (!page.isClosed()) throw error;
      });
    }
  }

  private async observeLoading(page: Page, session: CDPSession): Promise<void> {
    type Frame = { id: string; loaderId: string; parentId?: string };
    type Lifecycle = { frameId: string; loaderId: string; name: string };

    const tree: { frameTree: { frame: Frame } } = await session.send('Page.getFrameTree');
    let mainFrame = tree.frameTree.frame;
    const setLoading = (loading: boolean) => {
      if (page.isClosed() || this.loading.has(page) === loading) return;
      if (loading) this.loading.add(page);
      else this.loading.delete(page);
      this.changed();
    };
    let sawLoadingEvent = false;
    const update = ({ frameId }: { frameId: string }, loading: boolean) => {
      if (frameId !== mainFrame.id) return;
      sawLoadingEvent = true;
      setLoading(loading);
    };
    session.on('Page.frameStartedLoading', (event: { frameId: string }) => update(event, true));
    session.on('Page.frameStoppedLoading', (event: { frameId: string }) => update(event, false));
    session.on('Page.frameNavigated', ({ frame }: { frame: Frame }) => {
      if (!frame.parentId) mainFrame = frame;
    });
    await session.send('Page.enable');

    // Chromium replays the current document's lifecycle when enabled, including for new popups.
    let committed: string | undefined;
    let loaded: string | undefined;
    const seed = ({ frameId, loaderId, name }: Lifecycle) => {
      if (frameId !== mainFrame.id) return;
      if (name === 'commit') committed = loaderId;
      if (name === 'load') loaded = loaderId;
    };
    session.on('Page.lifecycleEvent', seed);
    await session.send('Page.setLifecycleEventsEnabled', { enabled: true });
    session.off('Page.lifecycleEvent', seed);
    if (!sawLoadingEvent && committed === mainFrame.loaderId)
      setLoading(loaded !== mainFrame.loaderId);
    await session.send('Page.setLifecycleEventsEnabled', { enabled: false });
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
    if (this.closed) return Promise.resolve();
    this.capturePending = { targets: targetIds, sink };
    return (this.captureTail ??= Promise.resolve().then(() => this.flushCapture()));
  }

  private async flushCapture(): Promise<void> {
    try {
      while (this.capturePending && !this.closed) {
        const { targets, sink } = this.capturePending;
        this.capturePending = undefined;
        await this.updateCapture(targets, sink);
      }
    } finally {
      this.capturePending = undefined;
      this.captureTail = undefined;
    }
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
      const page = this.pages.get(targetId);
      if (!page || page.isClosed()) continue;
      await this.startCapture(targetId, page, sink);
    }
  }

  private async startCapture(targetId: string, page: Page, sink: FrameSink): Promise<void> {
    try {
      const cdp = await this.context.newCDPSession(page);
      const capture = new BrowserCapture(cdp, targetId, sink, () => {
        if (!page.isClosed()) this.failed = true;
      });
      this.captures.set(targetId, capture);
      await capture.start();
    } catch (error) {
      if (!page.isClosed()) throw error;
      await this.captures.get(targetId)?.close();
      this.captures.delete(targetId);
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
    await Promise.all([this.captureTail?.catch(() => {}), detached, ...captures]);
  }
}

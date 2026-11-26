import type {
  BrowserClientMessage,
  BrowserRuntimeScope,
  BrowserState,
} from '../../shared/browser.ts';
import type { JsonValue, Session } from '../sessions/index.ts';
import {
  BrowserLaunchFailure,
  BrowserStartupError,
  type BrowserDependencies,
  type BrowserDriver,
  type BrowserOwner,
  type BrowserViewer,
} from './types.ts';
import { BrowserViewers } from './viewers.ts';

const viewport = { width: 720, height: 1280, deviceScaleFactor: 1 } as const;

export class BrowserService {
  private readonly owners = new Map<string, BrowserOwner>();
  private readonly resources = new Set<BrowserOwner>();
  private readonly viewers: BrowserViewers;
  private launchTail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly ports: BrowserDependencies) {
    this.viewers = new BrowserViewers(ports, (owner) => this.changed(owner));
  }

  track(session: Session, generation: string): void {
    if (this.closed) return;
    if (this.ports.available && !this.ports.available(session)) {
      void this.revoke(session.id).catch(() => {});
      return;
    }
    const previous = this.owners.get(session.id);
    if (previous?.generation === generation && !previous.closed) return;
    const previousCleanup = previous ? this.end(previous) : undefined;
    void previousCleanup?.catch(() => {});
    const scope = {
      workspaceId: this.ports.workspaceId,
      sessionId: session.id,
      generation,
      browserId: this.ports.secret(),
    };
    const owner: BrowserOwner = {
      session: { ...session },
      generation,
      botGeneration: generation,
      scope,
      status: 'not-started',
      tabs: [],
      viewers: new Map(),
      sequence: 0,
      closed: false,
      previousCleanup,
    };
    this.owners.set(session.id, owner);
  }

  authorizeBotGeneration(
    sessionId: string,
    runtimeGeneration: string,
    botGeneration: string,
  ): boolean {
    const owner = this.owners.get(sessionId);
    if (!owner || owner.generation !== runtimeGeneration) return false;
    owner.botGeneration = botGeneration;
    return true;
  }

  assertRuntime(sessionId: string, generation: string, browserId: string): void {
    const owner = this.owners.get(sessionId);
    if (!owner || owner.generation !== generation || owner.scope.browserId !== browserId)
      throw new Error('Browser runtime changed');
  }

  reconcile(): void {
    for (const owner of this.owners.values())
      if (!owner.closed && this.ports.available && !this.ports.available(owner.session))
        void this.end(owner).catch(() => {});
  }

  revoke(sessionId: string, generation?: string): Promise<void> {
    const owner = this.owners.get(sessionId);
    if (!owner || (generation && owner.generation !== generation)) return Promise.resolve();
    return this.end(owner);
  }

  private end(owner: BrowserOwner): Promise<void> {
    if (owner.cleanup) return owner.cleanup;
    owner.closed = true;
    owner.status = 'ended';
    owner.capacityBlocked = false;
    owner.tabs = [];
    this.viewers.revoke(owner);
    owner.cleanup = (async () => {
      await owner.starting?.catch(() => {});
      // Terminate first to unblock modal or uncertain work.
      await owner.driver?.close();
      await owner.failedClose?.();
      await owner.botWork?.catch(() => {});
      owner.driver = undefined;
      owner.starting = undefined;
      owner.failedClose = undefined;
      owner.previousCleanup = undefined;
      owner.tabs = [];
      this.resources.delete(owner);
    })().catch(() => {
      owner.cleanup = undefined;
      owner.status = 'uncertain';
      throw new Error('Browser cleanup unconfirmed');
    });
    return owner.cleanup;
  }

  browsingSessions(): Array<string> {
    return [...this.resources]
      .filter((owner) => !owner.closed && ['starting', 'watching'].includes(owner.status))
      .map((owner) => owner.session.id);
  }

  metadata(sessionId: string): BrowserState {
    const owner = this.owners.get(sessionId);
    if (!owner)
      return {
        sessionId,
        generation: null,
        browserId: null,
        status: 'not-started',
        tabs: [],
        viewport,
      };
    return {
      sessionId,
      generation: owner.generation,
      browserId: owner.scope.browserId,
      status: owner.status,
      ...(owner.capacityBlocked ? { unavailableReason: 'capacity' as const } : {}),
      tabs: owner.tabs.map((tab) => ({ ...tab })),
      viewport,
    };
  }

  private required(sessionId: string, generation?: string): BrowserOwner {
    const owner = this.owners.get(sessionId);
    if (!owner || owner.closed || (generation !== undefined && generation !== owner.generation))
      throw new Error('Browser generation unavailable');
    return owner;
  }

  async bot(
    sessionId: string,
    generation: string,
    operation: { type: 'list' } | { type: 'call'; name: string; arguments: JsonValue },
  ): Promise<JsonValue> {
    const owner = this.required(sessionId);
    if (owner.botGeneration !== generation) throw new Error('Browser generation unavailable');
    const driver = await this.ensure(owner);
    if (owner.closed || owner.botGeneration !== generation || owner.status !== 'watching')
      throw new Error('Browser generation unavailable');
    const result = await this.runBot(owner, () =>
      operation.type === 'list' ? driver.list() : driver.call(operation.name, operation.arguments),
    );
    if (owner.closed || this.owners.get(sessionId) !== owner)
      throw new Error('Browser generation ended');
    const tabs = await driver.tabs();
    if (owner.closed) throw new Error('Browser generation ended');
    owner.tabs = tabs;
    this.changed(owner);
    return result;
  }

  async openLink(sessionId: string, url: URL): Promise<string> {
    const owner = this.required(sessionId);
    const driver = await this.ensure(owner);
    if (owner.closed || owner.status !== 'watching') throw new Error('Browser unavailable');
    const targetId = await driver.openLink(url);
    const state = await this.inspect(sessionId);
    if (owner.closed || !state.tabs.some((tab) => tab.targetId === targetId))
      throw new Error('Browser target unavailable');
    return targetId;
  }

  async closeTab(sessionId: string, scope: BrowserRuntimeScope, targetId: string): Promise<void> {
    this.assertRuntime(sessionId, scope.generation, scope.browserId);
    const owner = this.required(sessionId);
    const driver = owner.driver;
    if (
      !driver ||
      owner.status !== 'watching' ||
      !owner.tabs.some((tab) => tab.targetId === targetId) ||
      [...owner.viewers.values()].some((viewer) => viewer.targetId === targetId && viewer.inputWork)
    )
      throw new Error('Browser tab unavailable');
    await this.runBot(owner, async () => {
      await driver.closeTab(targetId);
      return null;
    });
    await this.inspect(sessionId);
  }

  private async runBot(owner: BrowserOwner, run: () => Promise<JsonValue>): Promise<JsonValue> {
    if (owner.botWork) throw new Error('Browser operation already active');
    const work = Promise.resolve().then(run);
    owner.botWork = work;
    try {
      return await work;
    } catch (error) {
      if (!owner.closed) {
        owner.status = 'uncertain';
        this.changed(owner);
      }
      throw error;
    } finally {
      owner.botWork = undefined;
    }
  }

  private ensure(owner: BrowserOwner): Promise<BrowserDriver> {
    if (owner.closed) return Promise.reject(new Error('Browser ended'));
    if (owner.driver) return Promise.resolve(owner.driver);
    if (owner.starting) return owner.starting;
    if (owner.capacityBlocked && this.resources.size < 2) {
      owner.capacityBlocked = false;
      owner.status = 'not-started';
    }
    if (this.resources.size >= 2) {
      owner.capacityBlocked = true;
      owner.status = 'unsupported';
      return Promise.reject(new Error('Browser capacity reached'));
    }
    if (['unsupported', 'crashed'].includes(owner.status))
      return Promise.reject(new Error('Browser unavailable'));
    this.resources.add(owner);
    owner.status = 'starting';
    const work = this.launchTail
      .then(async () => {
        if (owner.closed) throw new Error('Browser ended');
        await owner.previousCleanup;
        const driver = await this.ports.launch(owner.scope, () => {
          if (owner.closed || this.owners.get(owner.session.id) !== owner) return;
          void this.inspect(owner.session.id).catch(() => {});
        });
        owner.driver = driver;
        if (owner.closed) throw new Error('Browser ended');
        const tabs = await driver.tabs();
        if (owner.closed) throw new Error('Browser ended');
        owner.tabs = tabs;
        owner.status = 'watching';
        this.changed(owner);
        return driver;
      })
      .catch((error: Error) => {
        owner.status = owner.closed ? 'ended' : 'unsupported';
        if (error instanceof BrowserLaunchFailure) owner.failedClose = error.close;
        if (!owner.driver && !owner.failedClose) this.resources.delete(owner);
        if (!owner.closed && error instanceof BrowserStartupError) throw error;
        throw new Error('Browser unavailable');
      });
    owner.starting = work;
    this.launchTail = work.then(
      () => {},
      () => {},
    );
    return work;
  }

  async inspect(sessionId: string): Promise<BrowserState> {
    const owner = this.owners.get(sessionId);
    if (owner?.driver && !owner.closed) {
      try {
        const tabs = await owner.driver.tabs();
        if (!owner.closed) {
          owner.tabs = tabs;
          this.changed(owner);
        }
      } catch {
        if (!owner.closed) this.fail(owner);
      }
    }
    return this.metadata(sessionId);
  }

  admission(sessionId: string) {
    return this.viewers.issue(this.required(sessionId));
  }

  connect(
    sessionId: string,
    token: string,
    send: BrowserViewer['send'],
    end: () => void,
  ): BrowserViewer {
    return this.viewers.connect(sessionId, token, send, end);
  }

  message(
    viewer: BrowserViewer,
    message: Exclude<BrowserClientMessage, { type: 'admit' }>,
  ): Promise<void> {
    return this.viewers.message(viewer, message);
  }

  disconnect(viewer: BrowserViewer): Promise<void> {
    return this.viewers.disconnect(viewer);
  }

  private changed(owner: BrowserOwner): void {
    if (owner.closed) return;
    this.viewers.broadcast(owner, this.metadata(owner.session.id));
    const targets = [
      ...new Set(
        [...owner.viewers.values()]
          .filter(
            (viewer) =>
              viewer.visible && owner.tabs.some((tab) => tab.targetId === viewer.targetId),
          )
          .map((viewer) => viewer.targetId),
      ),
    ];
    void owner.driver
      ?.capture(targets, (frame) => {
        this.viewers.frame(owner, frame);
        this.inspectFrame(owner);
      })
      .catch(() => {
        if (owner.closed) return;
        this.fail(owner);
      });
  }

  private inspectFrame(owner: BrowserOwner): void {
    if (owner.closed || owner.inspecting || this.ports.now() - (owner.inspectedAt ?? 0) < 1000)
      return;
    owner.inspectedAt = this.ports.now();
    owner.inspecting = true;
    void this.inspect(owner.session.id)
      .finally(() => {
        owner.inspecting = false;
      })
      .catch(() => {});
  }

  private fail(owner: BrowserOwner): void {
    void this.end(owner).catch(() => {});
    owner.status = 'crashed';
  }

  async revokeAll(): Promise<void> {
    await Promise.all(
      [...new Set([...this.owners.values(), ...this.resources])].map((owner) => this.end(owner)),
    );
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.revokeAll();
  }
}

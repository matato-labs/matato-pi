import {
  isBrowserRelease,
  type BrowserClientMessage,
  type BrowserFrame,
  type BrowserServerMessage,
} from '../../shared/browser.ts';
import type {
  BrowserDependencies,
  BrowserDisplayFrame,
  BrowserOwner,
  BrowserViewer,
} from './types.ts';

export class BrowserViewers {
  private readonly tokens = new Map<
    string,
    { owner: BrowserOwner; targetId: string; expiresAt: number }
  >();

  constructor(
    private readonly ports: BrowserDependencies,
    private readonly changed: (owner: BrowserOwner) => void,
  ) {}

  issue(owner: BrowserOwner) {
    if (!owner.driver || owner.closed || !owner.tabs.length) throw new Error('Browser unavailable');
    for (const [token, entry] of this.tokens)
      if (entry.expiresAt <= this.ports.now()) this.tokens.delete(token);
    if (this.tokens.size >= 128) throw new Error('Browser admission capacity');
    const token = this.ports.secret();
    const expiresAt = this.ports.now() + 30_000;
    const target = owner.tabs.find((tab) => tab.botSelected) ?? owner.tabs[0]!;
    this.tokens.set(token, { owner, targetId: target.targetId, expiresAt });
    return { token, expiresAt };
  }

  connect(
    sessionId: string,
    token: string,
    send: BrowserViewer['send'],
    end: () => void,
  ): BrowserViewer {
    const entry = this.tokens.get(token);
    this.tokens.delete(token);
    if (!entry || entry.owner.session.id !== sessionId || entry.expiresAt <= this.ports.now())
      throw new Error('Browser admission expired');
    const { owner, targetId } = entry;
    if (owner.closed || !owner.driver || owner.viewers.size >= 2)
      throw new Error('Browser viewer unavailable');
    const viewer: BrowserViewer = {
      id: this.ports.secret(),
      owner,
      targetId,
      visible: true,
      send,
      end,
      sentFrames: new Map(),
    };
    owner.viewers.set(viewer.id, viewer);
    this.changed(owner);
    return viewer;
  }

  revoke(owner: BrowserOwner): void {
    for (const [token, entry] of this.tokens) if (entry.owner === owner) this.tokens.delete(token);
    for (const viewer of owner.viewers.values()) {
      this.clearFrame(viewer);
      viewer.send({ type: 'ended' });
      viewer.end();
    }
    owner.viewers.clear();
  }

  async disconnect(viewer: BrowserViewer): Promise<void> {
    const owner = viewer.owner;
    owner.viewers.delete(viewer.id);
    try {
      if (
        owner.lease?.viewerId === viewer.id &&
        !owner.closed &&
        !['disconnected', 'revoked'].includes(owner.admission.state)
      )
        await owner.admission.disconnect(owner.lease.controller);
    } finally {
      this.changed(owner);
    }
  }

  async message(
    viewer: BrowserViewer,
    message: Exclude<BrowserClientMessage, { type: 'admit' }>,
  ): Promise<void> {
    const owner = viewer.owner;
    if (owner.closed || !owner.driver || owner.viewers.get(viewer.id) !== viewer)
      throw new Error('Stale browser viewer');
    this.expire(owner);
    if (message.type === 'visible') {
      viewer.visible = message.visible;
      this.clearFrame(viewer);
      try {
        if (
          !message.visible &&
          owner.lease?.viewerId === viewer.id &&
          !['disconnected', 'revoked'].includes(owner.admission.state)
        )
          await owner.admission.disconnect(owner.lease.controller);
      } finally {
        this.changed(owner);
      }
      return;
    }
    if (message.type === 'select') {
      if (
        owner.lease?.viewerId === viewer.id ||
        !owner.tabs.some((tab) => tab.targetId === message.targetId)
      )
        throw new Error('Browser target unavailable');
      viewer.targetId = message.targetId;
      this.clearFrame(viewer);
    }
    if (message.type === 'displayed') {
      const frame = viewer.sentFrames.get(message.sequence) ?? viewer.displayedFrame;
      this.assertFrame(viewer, message, frame);
      if (message.sequence < (viewer.displayed ?? 0)) throw new Error('Stale displayed frame');
      viewer.displayed = message.sequence;
      viewer.displayedFrame = frame;
      for (const sequence of viewer.sentFrames.keys())
        if (sequence <= message.sequence) viewer.sentFrames.delete(sequence);
    }
    if (message.type === 'take') await this.take(viewer);
    if (message.type === 'return') await this.return(viewer, message.lease);
    if (message.type === 'input') await this.input(viewer, message);
    this.changed(owner);
  }

  private async take(viewer: BrowserViewer): Promise<void> {
    const owner = viewer.owner;
    const admissionState = owner.admission.state;
    if (!viewer.visible || !viewer.frame || owner.lease || admissionState !== 'bot')
      throw new Error('Browser control unavailable');
    this.assertFrame(viewer, viewer.frame);
    const controller = { ...owner.scope, controllerId: viewer.id, targetId: viewer.targetId };
    const lease = {
      secret: this.ports.secret(),
      viewerId: viewer.id,
      controller,
      expiresAt: this.ports.now() + 120_000,
      ready: false,
    };
    owner.lease = lease;
    try {
      const drain = owner.admission.take(controller);
      this.changed(owner);
      await drain;
      // Close MCP's passive page listeners before accepting any human input.
      await owner.admission.input(controller, () => owner.driver!.detachBot());
      owner.admission.assertController(controller);
      if (owner.viewers.get(viewer.id) !== viewer || !viewer.visible)
        throw new Error('Viewer disconnected');
      lease.ready = true;
      // shortcut: a lease lost before delivery needs session stop; add authenticated owner recovery if needed.
      viewer.send({ type: 'lease', lease: lease.secret, targetId: viewer.targetId });
    } catch {
      if (owner.admission.state === 'human') await owner.admission.disconnect(controller);
      throw new Error('Browser control unavailable');
    }
  }

  private async return(viewer: BrowserViewer, secret: string): Promise<void> {
    const owner = viewer.owner;
    const lease = owner.lease;
    if (!lease || lease.secret !== secret || viewer.targetId !== lease.controller.targetId)
      throw new Error('Browser lease unavailable');
    // A disconnected owner can return with its old secret, never acquire input on a new socket.
    if (lease.viewerId !== viewer.id && owner.admission.state !== 'disconnected')
      throw new Error('Browser controller unavailable');
    const work = owner.admission.return(lease.controller, () => owner.driver!.refreshBot());
    this.changed(owner);
    await work;
    owner.lease = undefined;
  }

  private async input(
    viewer: BrowserViewer,
    message: Extract<BrowserClientMessage, { type: 'input' }>,
  ): Promise<void> {
    const { owner } = viewer;
    const lease = owner.lease;
    if (!lease || lease.viewerId !== viewer.id || lease.secret !== message.lease || !viewer.visible)
      throw new Error('Browser controller unavailable');
    const operation = message.input;
    const dialogDecision = operation.kind === 'dialog';
    if (dialogDecision) {
      const dialog = owner.tabs.find((tab) => tab.targetId === viewer.targetId)?.dialog;
      if (
        dialog?.id !== operation.dialogId ||
        operation.dialogId <= (owner.answeredDialogs?.get(viewer.targetId) ?? 0)
      )
        throw new Error('Stale browser dialog');
    }
    this.assertFrame(
      viewer,
      message,
      viewer.displayedFrame,
      isBrowserRelease(operation) || dialogDecision,
    );
    if (
      viewer.displayed !== message.sequence ||
      !Number.isFinite(message.scale) ||
      message.scale <= 0 ||
      !Number.isFinite(message.offsetX) ||
      !Number.isFinite(message.offsetY) ||
      Math.abs(message.offsetX) > 100000 ||
      Math.abs(message.offsetY) > 100000
    )
      throw new Error('Browser frame mapping invalid');
    lease.expiresAt = this.ports.now() + 120_000;
    await owner.admission.input(lease.controller, async () => {
      // A tab inspection can still report the dialog while its response is in flight.
      if (dialogDecision)
        (owner.answeredDialogs ??= new Map()).set(viewer.targetId, operation.dialogId);
      await owner.driver!.input(viewer.targetId, operation);
      // A modal can stop frames. Publish its metadata without waiting for another frame.
      const tabs = await owner.driver!.tabs();
      if (!owner.closed) owner.tabs = tabs;
    });
  }

  private assertFrame(
    viewer: BrowserViewer,
    frame: Pick<BrowserFrame, 'browserId' | 'generation' | 'targetId' | 'sequence'>,
    latest: BrowserDisplayFrame | undefined = viewer.frame,
    nonPixelInput = false,
  ): void {
    if (
      !latest ||
      frame.browserId !== viewer.owner.scope.browserId ||
      frame.generation !== viewer.owner.generation ||
      frame.targetId !== viewer.targetId ||
      frame.sequence !== latest.sequence ||
      (this.ports.now() - latest.capturedAt > 3000 && !nonPixelInput)
    )
      throw new Error('Stale browser frame');
  }

  frame(
    owner: BrowserOwner,
    frame: Omit<BrowserFrame, 'generation' | 'browserId' | 'sequence'>,
  ): void {
    if (owner.closed || frame.jpeg.length > 666668 || frame.width !== 1280 || frame.height !== 720)
      return;
    this.expire(owner);
    const next: BrowserFrame = {
      ...frame,
      generation: owner.generation,
      browserId: owner.scope.browserId,
      sequence: ++owner.sequence,
    };
    for (const viewer of owner.viewers.values()) {
      if (!viewer.visible || viewer.targetId !== frame.targetId) continue;
      if (!viewer.send({ type: 'frame', ...next })) continue;
      viewer.frame = next;
      const { jpeg: _jpeg, width: _width, height: _height, ...metadata } = next;
      viewer.sentFrames.set(next.sequence, metadata);
      if (viewer.sentFrames.size > 32)
        viewer.sentFrames.delete(viewer.sentFrames.keys().next().value!);
    }
  }

  private expire(owner: BrowserOwner): void {
    const lease = owner.lease;
    if (!lease || owner.admission.state !== 'human' || lease.expiresAt > this.ports.now()) return;
    void owner.admission
      .disconnect(lease.controller)
      .finally(() => this.changed(owner))
      .catch(() => {});
  }

  private clearFrame(viewer: BrowserViewer): void {
    viewer.frame = undefined;
    viewer.displayed = undefined;
    viewer.displayedFrame = undefined;
    viewer.sentFrames.clear();
  }

  broadcast(
    owner: BrowserOwner,
    state: Extract<BrowserServerMessage, { type: 'state' }>['state'],
  ): void {
    this.expire(owner);
    for (const viewer of owner.viewers.values()) {
      const targetExists = owner.tabs.some((tab) => tab.targetId === viewer.targetId);
      if (!targetExists) this.clearFrame(viewer);
      // Keep the controller bound to its original target until explicit return.
      if (!targetExists && owner.lease?.viewerId !== viewer.id) {
        const fallback = owner.tabs.find((tab) => tab.botSelected) ?? owner.tabs[0];
        viewer.targetId = fallback?.targetId ?? '';
      }
      viewer.send({
        type: 'state',
        state,
        targetId: viewer.targetId,
        viewerId: viewer.id,
        controller:
          owner.lease?.viewerId === viewer.id &&
          owner.lease.ready &&
          owner.admission.state === 'human',
      });
    }
  }
}

export type BrowserScope = Readonly<{
  workspaceId: string;
  sessionId: string;
  generation: string;
  browserId: string;
}>;

export type BrowserController = BrowserScope & Readonly<{ controllerId: string; targetId: string }>;

export type BrowserAdmissionState =
  | 'bot'
  | 'draining'
  | 'human'
  | 'disconnected'
  | 'returning'
  | 'uncertain'
  | 'revoked';

// One instance owns one browser generation. Revoke it before replacing that browser.
export class BrowserAdmission {
  private phase: BrowserAdmissionState = 'bot';
  private readonly scope: BrowserScope;
  private controller?: BrowserController;
  private active?: Promise<void>;
  private controlWork?: Promise<void>;
  private revision = 0;

  constructor(
    scope: BrowserScope,
    private readonly releaseInputs: (controller: BrowserController) => Promise<void>,
  ) {
    if (Object.values(scope).some((value) => !value)) throw new Error('Invalid browser scope');
    this.scope = Object.freeze({ ...scope });
  }

  get state(): BrowserAdmissionState {
    return this.phase;
  }

  private checkScope(scope: BrowserScope): void {
    if (
      Object.keys(this.scope).some(
        (key) => this.scope[key as keyof BrowserScope] !== scope[key as keyof BrowserScope],
      )
    ) {
      throw new Error('Stale browser scope');
    }
    if (this.phase === 'revoked') throw new Error('Browser admission revoked');
  }

  private checkController(controller: BrowserController): void {
    this.checkScope(controller);
    if (
      !this.controller ||
      Object.keys(this.controller).some(
        (key) =>
          this.controller?.[key as keyof BrowserController] !==
          controller[key as keyof BrowserController],
      )
    ) {
      throw new Error('Browser controller does not own this target');
    }
  }

  private uncertain(): void {
    if (this.phase !== 'revoked') this.phase = 'uncertain';
  }

  private checkTransition(revision: number, phase: BrowserAdmissionState): void {
    if (this.revision !== revision || this.phase !== phase)
      throw new Error('Browser handoff interrupted');
  }

  async run<T>(scope: BrowserScope, work: () => Promise<T>): Promise<T> {
    this.checkScope(scope);
    if (this.phase !== 'bot') throw new Error('Browser admission paused');
    return this.runWork(work);
  }

  async input<T>(controller: BrowserController, work: () => Promise<T>): Promise<T> {
    this.assertController(controller);
    return this.runWork(work);
  }

  private runWork<T>(work: () => Promise<T>): Promise<T> {
    if (this.active) throw new Error('Browser operation already active');
    const result = Promise.resolve()
      .then(work)
      .catch((error: Error) => {
        this.uncertain();
        throw error;
      })
      .finally(() => {
        this.active = undefined;
      });
    this.active = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async take(controller: BrowserController): Promise<void> {
    this.checkScope(controller);
    if (!controller.controllerId || !controller.targetId)
      throw new Error('Invalid browser controller');
    if (this.phase !== 'bot' || this.controller) throw new Error('Browser control unavailable');

    this.controller = Object.freeze({ ...controller });
    this.phase = 'draining';
    const revision = ++this.revision;
    await this.active;
    this.checkTransition(revision, 'draining');
    this.phase = 'human';
  }

  assertController(controller: BrowserController): void {
    this.checkController(controller);
    if (this.phase !== 'human') throw new Error('Browser human input paused');
  }

  async return<T>(controller: BrowserController, refresh: () => Promise<T>): Promise<T> {
    this.checkController(controller);
    if (!['human', 'disconnected'].includes(this.phase) || this.controlWork) {
      throw new Error('Browser return unavailable');
    }

    this.phase = 'returning';
    const revision = ++this.revision;
    const result = this.finishReturn(Object.freeze({ ...controller }), refresh, revision);
    const completed = result
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        if (this.controlWork === completed) this.controlWork = undefined;
      });
    this.controlWork = completed;
    return result;
  }

  private async finishReturn<T>(
    controller: BrowserController,
    refresh: () => Promise<T>,
    revision: number,
  ): Promise<T> {
    await this.active;
    this.checkTransition(revision, 'returning');
    try {
      await this.releaseInputs(controller);
    } catch (error) {
      this.uncertain();
      throw error;
    }
    this.checkTransition(revision, 'returning');
    let snapshot: T;
    try {
      snapshot = await refresh();
    } catch (error) {
      this.uncertain();
      throw error;
    }
    this.checkTransition(revision, 'returning');
    this.controller = undefined;
    this.phase = 'bot';
    return snapshot;
  }

  async disconnect(controller: BrowserController): Promise<void> {
    this.checkController(controller);
    if (
      !['human', 'draining', 'returning', 'uncertain'].includes(this.phase) ||
      (this.phase === 'uncertain' && this.controlWork)
    )
      throw new Error('Browser disconnect unavailable');

    if (this.phase !== 'uncertain') this.phase = 'disconnected';
    ++this.revision;
    const previous = this.controlWork;
    const work = this.releaseAfterDrain(Object.freeze({ ...controller }), previous);
    const completed = work.finally(() => {
      if (this.controlWork === completed) this.controlWork = undefined;
    });
    this.controlWork = completed;
    return completed;
  }

  private async releaseAfterDrain(
    controller: BrowserController,
    previous?: Promise<void>,
  ): Promise<void> {
    await this.active;
    await previous;
    try {
      await this.releaseInputs(controller);
    } catch (error) {
      this.uncertain();
      throw error;
    }
  }

  revoke(): Promise<void> {
    this.phase = 'revoked';
    ++this.revision;
    return this.controller
      ? this.releaseAfterDrain(this.controller, this.controlWork)
      : (this.active ?? Promise.resolve());
  }
}

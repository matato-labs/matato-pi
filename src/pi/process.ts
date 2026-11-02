import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import type { DialogResponse, PiEvent, RpcCommand, RpcResponse } from '../domain/sessions/index.js';
import { JsonlFramer } from './framer.js';
import { parseRecord } from './protocol.js';
import type { ChildEnvironment } from './environment.js';
import { PiDiagnostics } from './diagnostics.js';
import { ProcessOwnership } from './processOwnership.js';

type Pending = {
  resolve(response: RpcResponse): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

export type ProcessOptions = {
  executable: string;
  args: Array<string>;
  cwd: string;
  environment: ChildEnvironment;
  timeoutMs?: number;
  shutdownGraceMs?: number;
  platform?: NodeJS.Platform;
  /**
   * Receive a validated runtime event.
   * @param event - Event emitted by Pi.
   * @returns Nothing.
   */
  onEvent(event: PiEvent): void;
  /**
   * Receive confirmed process-tree termination.
   * @param error - Redacted exit or failure reason.
   * @returns Nothing.
   */
  onExit(error: string): void;
  /**
   * Receive the first protocol, delivery, or process failure.
   * @param error - Failure message.
   * @returns Nothing.
   */
  onFailure?(error: string): void;
};

export class PiProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly framer = new JsonlFramer();
  private readonly ownership = new ProcessOwnership();
  private readonly pending = new Map<string, Pending>();
  private sequence = 0;
  private readonly diagnostics: PiDiagnostics;
  private failure: Error | null = null;
  private closing = false;
  private ended = false;
  private parentExited = false;
  private treeFailure: Error | null = null;
  private treeCleanup: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private readonly exit: Promise<void>;

  /**
   * Spawn a Pi RPC worker with protocol and process-tree supervision.
   * @param options - Executable, environment, time limits, and lifecycle callbacks.
   * @throws If spawning fails synchronously because process options are invalid.
   */
  constructor(private readonly options: ProcessOptions) {
    this.diagnostics = new PiDiagnostics(options.environment);
    this.child = spawn(options.executable, options.args, {
      cwd: options.cwd,
      env: { ...options.environment, ...this.ownership.environment },
      stdio: 'pipe',
      detached: this.platform !== 'win32',
      windowsHide: true,
    });
    this.exit = new Promise((resolve) =>
      this.child.once('close', (code, signal) => {
        void this.finishExit(code, signal).finally(resolve);
      }),
    );
    this.child.once('exit', () => {
      this.parentExited = true;
      void this.cleanupTree().catch(() => {});
    });
    this.child.once('error', (error) =>
      this.fail(new Error(`Could not start Pi: ${error.message}`)),
    );
    this.child.stdin.on('error', (error) =>
      this.fail(new Error(`Pi command delivery failed: ${error.message}`)),
    );
    this.child.stderr.on('data', (chunk: Buffer) => this.diagnostics.push(chunk));
    this.child.stdout.on('data', (chunk: Buffer) => this.receive(chunk));
  }

  private async finishExit(code: number | null, signal: NodeJS.Signals | null): Promise<void> {
    this.parentExited = true;
    this.ended = true;
    let reason = this.exitReason(code, signal);
    try {
      if (!this.failure) this.framer.finish().forEach((line) => this.record(line));
    } catch (error) {
      if (error instanceof Error) reason = error.message;
    }
    this.fail(this.failure ?? new Error(reason));
    // Kill descendants before releasing the runtime's admission reservation.
    try {
      await this.cleanupTree();
    } catch {
      return;
    }
    this.options.onExit(this.failure?.message ?? reason);
  }

  private get platform(): NodeJS.Platform {
    return this.options.platform ?? process.platform;
  }

  private cleanupTree(): Promise<void> {
    if (this.treeCleanup) return this.treeCleanup;
    this.treeCleanup = this.signalTree('SIGKILL')
      .then(() => (this.platform === 'win32' ? undefined : this.ownership.kill()))
      .then(() => this.ownership.cleanArtifacts())
      .catch((error: Error) => {
        this.treeFailure = error;
        this.fail(
          new Error('Pi process-tree termination was not confirmed; admission remains reserved'),
        );
        throw error;
      });
    return this.treeCleanup;
  }

  private exitReason(code: number | null, signal: NodeJS.Signals | null): string {
    if (this.closing) return 'Pi process stopped before completion';
    const reason = `Pi exited with ${signal ? `signal ${signal}` : `status ${code}`}`;
    const diagnostics = this.diagnostics.finish();
    return diagnostics ? `${reason}: ${diagnostics}` : reason;
  }

  private receive(chunk: Buffer): void {
    if (this.failure) return;
    try {
      this.framer.push(chunk).forEach((line) => this.record(line));
    } catch (error) {
      this.fail(
        error instanceof Error ? error : new Error('Pi emitted an invalid protocol object'),
      );
      void this.stop().catch(() => {});
    }
  }

  private record(line: string): void {
    const record = parseRecord(line);
    if (!record) return;
    if (record.type !== 'response') {
      this.options.onEvent(record);
      return;
    }
    if (!record.id) return;
    const pending = this.pending.get(record.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(record.id);
    pending.resolve(record);
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.options.onFailure?.(error.message);
  }

  private write(payload: RpcCommand | DialogResponse, id?: string): Promise<void> {
    if (this.failure || this.closing)
      return Promise.reject(this.failure ?? new Error('Pi is stopping'));

    const body = JSON.stringify(id ? { ...payload, id } : payload) + '\n';
    if (Buffer.byteLength(body) > 16_777_216)
      return Promise.reject(new Error('Pi command exceeds protocol record budget'));
    return new Promise((resolve, reject) =>
      this.child.stdin.write(body, 'utf8', (error) => (error ? reject(error) : resolve())),
    );
  }

  /**
   * Send one correlated RPC command without retrying uncertain delivery.
   * @param command - Command to send to Pi.
   * @returns The matching response, including unsuccessful RPC responses.
   * @throws Rejects on shutdown, failure, timeout, excessive pending commands, or write failure.
   */
  request(command: RpcCommand): Promise<RpcResponse> {
    if (this.failure || this.closing)
      return Promise.reject(this.failure ?? new Error('Pi is stopping'));
    if (this.pending.size >= 64) return Promise.reject(new Error('Too many pending Pi commands'));

    const id = `rpc:${++this.sequence}`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Pi command timed out; delivery is uncertain and was not retried'));
      }, this.options.timeoutMs ?? 15_000);
      this.pending.set(id, { resolve, reject, timer });
      void this.write(command, id).catch((error: Error) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  /**
   * Deliver an extension dialog response without waiting for an RPC reply.
   * @param response - Response for the pending extension dialog.
   * @returns Completion of the stdin write.
   * @throws Rejects if stopping, failed, over budget, or unable to write.
   */
  respond(response: DialogResponse): Promise<void> {
    return this.write(response);
  }

  /**
   * Stop the worker and confirm termination of its process tree.
   * @returns Shared shutdown completion; failed live-parent cleanup can be retried.
   * @throws Rejects if process-tree termination cannot be confirmed.
   */
  stop(): Promise<void> {
    if (!this.stopPromise && this.treeFailure && !this.parentExited) {
      this.treeCleanup = null;
      this.treeFailure = null;
    }
    this.stopPromise ??= this.stopTree().catch((error) => {
      // After parent exit, a PID-only retry cannot establish ownership of its descendants (notably on Windows).
      if (!this.parentExited) this.stopPromise = null;
      throw error;
    });
    return this.stopPromise;
  }

  private async stopTree(): Promise<void> {
    this.closing = true;
    if (this.platform === 'win32') await this.cleanupTree();
    if (!this.ended) this.child.stdin.end();
    const grace = this.options.shutdownGraceMs ?? 500;
    await Promise.race([this.exit, delay(grace)]);
    if (!this.ended) {
      await this.signalTree('SIGTERM');
      await Promise.race([this.exit, delay(grace)]);
    }
    await this.cleanupTree();
    if (!this.ended) await Promise.race([this.exit, delay(2000)]);
    if (this.treeFailure || !this.ended)
      throw new Error('Runtime could not be stopped; admission remains reserved');
  }

  private async signalTree(signal: NodeJS.Signals): Promise<void> {
    const pid = this.child.pid;
    if (!pid) return;
    if (this.platform === 'win32') {
      await new Promise<void>((resolve, reject) =>
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], (error) =>
          error ? reject(error) : resolve(),
        ),
      );
      return;
    }
    try {
      process.kill(-pid, signal);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') throw error;
    }
  }
}

import { createHash, randomUUID } from 'node:crypto';

import { ChannelError } from './types.js';

import { targetBinding } from './routing.js';

import type {
  ChannelProvider,
  ChannelSecrets,
  ChannelSessions,
  ChannelsRepository,
  Connection,
  NewRecord,
  NormalizedEvent,
  Provider,
  ProviderSink,
} from './types.js';

export type ConfigureConnection = Partial<
  Pick<
    Connection,
    | 'id'
    | 'provider'
    | 'label'
    | 'secret_ref'
    | 'enabled'
    | 'mode'
    | 'agent_id'
    | 'allowed_sender_ids'
    | 'allowed_destination_ids'
    | 'config'
  >
>;

/**
 * Computes the credential identity used to detect token rotation.
 * @param token - Credential to hash without storing its plaintext.
 * @returns SHA-256 hexadecimal digest.
 */
export const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Rejects empty and wildcard allowlist entries.
 * @param ids - Exact provider identities to validate.
 * @throws {ChannelError} If an entry is blank or contains a wildcard.
 */
export function exactIds(ids: Array<string>): void {
  if (ids.some((id) => !id.trim() || id.includes('*'))) throw new ChannelError('invalid_allowlist');
}

interface ConnectionsDependencies {
  repository: ChannelsRepository;
  secrets: ChannelSecrets;
  providers: Record<Provider, ChannelProvider>;
  sessions: ChannelSessions;

  /**
   * Provisions a bot session owner for an integration.
   * @param provider - Integration requiring a bot.
   * @returns Provisioned agent ID.
   */
  provisionBot?(provider: Provider): number;

  /**
   * Builds the ingress callbacks for a pinned connection.
   * @param connection - Provider connection snapshot.
   * @returns Callbacks for events, cursors and provider failure.
   */
  sink(connection: Connection): ProviderSink;

  /**
   * Notifies the runtime that a connection generation lost authority.
   * @param connection - Revoked connection snapshot.
   */
  revoked?(connection: Connection): void;
}

function defaults(): NewRecord<Connection> {
  return {
    provider: 'telegram',
    label: '',
    secret_ref: '',
    bot_id: null,
    credential_fingerprint: null,
    enabled: false,
    mode: 'polling',
    state: 'disconnected',
    last_error: null,
    epoch: 1,
    cursor: null,
    next_attempt_at: null,
    agent_id: null,
    allowed_sender_ids: [],
    allowed_destination_ids: [],
    config: {},
  };
}

function validateConnection(value: NewRecord<Connection>, current?: Connection) {
  if (!value.label.trim() || !value.secret_ref.trim()) throw new ChannelError('invalid_connection');
  if (!['telegram', 'discord'].includes(value.provider)) throw new ChannelError('invalid_provider');
  if (value.mode !== (value.provider === 'telegram' ? 'polling' : 'gateway'))
    throw new ChannelError('unsupported_mode');
  if (current?.bot_id && current.provider !== value.provider)
    throw new ChannelError('verified_identity_requires_new_connection');
  exactIds(value.allowed_sender_ids);
  exactIds(value.allowed_destination_ids);
}

function validSave(provider: Provider, token: string, ids: Array<string>, target: string) {
  if (!['telegram', 'discord'].includes(provider)) throw new ChannelError('invalid_integration');
  exactIds(ids);
  if (!ids.length) throw new ChannelError('invalid_allowlist');
  if (!(provider === 'telegram' ? /^-?\d+$/ : /^\d+$/).test(target) || target.length > 200)
    throw new ChannelError('invalid_target_channel');
  if (token.trim().length > 16_384) throw new ChannelError('invalid_token');
}

interface OwnedAdapter {
  id: number;
  epoch: number;
  /**
   * Stops the owned provider adapter.
   * @returns Optional promise confirming adapter shutdown.
   * @throws {Error} If shutdown cannot be confirmed.
   */
  stop: () => void | Promise<void>;
  stopping?: Promise<void>;
}

export class ConnectionsManager {
  private readonly adapters = new Set<OwnedAdapter>();
  private readonly pending = new Set<Promise<void>>();
  private closePromise?: Promise<void>;
  private cleanupConfirmed = false;
  private readonly saving = new Map<Provider, Promise<void>>();
  private readonly adapterStarts = new Map<number, { epoch: number; work: Promise<void> }>();
  private closing = false;

  /**
   * Creates one owner for connection configuration and provider adapters.
   * @param ports - Storage, secrets, sessions and provider lifecycle services.
   */
  constructor(readonly ports: ConnectionsDependencies) {}

  private get repo() {
    return this.ports.repository;
  }

  private assertOpen() {
    if (this.closing) throw new ChannelError('connection_closed');
  }

  private track<T>(operation: () => Promise<T>): Promise<T> {
    this.assertOpen();

    const work = operation();
    const settled = work.then(
      () => {},
      () => {},
    );

    this.pending.add(settled);
    void settled.then(() => this.pending.delete(settled));

    return work;
  }

  private stopAdapter(adapter: OwnedAdapter): Promise<void> {
    return (adapter.stopping ??= Promise.resolve()
      .then(adapter.stop)
      .then(
        () => {
          this.adapters.delete(adapter);
        },
        (error) => {
          adapter.stopping = undefined;
          throw error;
        },
      ));
  }

  private async stopAdapters(id: number) {
    const owned = [...this.adapters].filter((adapter) => adapter.id === id);
    const results = await Promise.allSettled(owned.map((adapter) => this.stopAdapter(adapter)));

    if (results.some((result) => result.status === 'rejected'))
      throw new ChannelError('provider_stop_unconfirmed');
  }

  /**
   * Loads a required connection.
   * @param id - Stored connection ID.
   * @returns Connection record.
   * @throws {ChannelError} If the connection does not exist.
   */
  required(id: number): Connection {
    const connection = this.repo.getConnection(id);

    if (!connection) throw new ChannelError('not_found');

    return connection;
  }

  private retire(id: number) {
    for (const binding of this.repo.listBindings(id))
      if (binding.state === 'active') this.repo.updateBinding(binding.id, { state: 'retired' });
  }

  /**
   * Creates or updates a disconnected connection after validation.
   * @param input - Connection fields; include id to update an existing record.
   * @returns Saved connection.
   * @throws {ChannelError} If closed, connected, missing or invalid.
   */
  configure(input: ConfigureConnection): Connection {
    this.assertOpen();

    const current = input.id === undefined ? undefined : this.required(input.id);

    if (current?.state === 'connected') throw new ChannelError('disconnect_first');

    const value = { ...defaults(), ...current, ...input };
    const { id: ignoredId, ...changes } = input;

    void ignoredId;
    validateConnection(value, current);

    return current
      ? this.repo.updateConnection(current.id, changes)
      : this.repo.insertConnection(value);
  }

  /**
   * Revokes a connection generation, retires bindings and stops owned adapters.
   * @param id - Connection to disconnect.
   * @returns Resolves after adapter shutdown completes.
   * @throws {ChannelError} If closed, missing or provider shutdown is unconfirmed.
   */
  async disconnect(id: number): Promise<void> {
    return this.track(() => this.disconnectConnection(id));
  }

  private async disconnectConnection(id: number): Promise<void> {
    const current = this.required(id);

    this.repo.transaction(() => {
      this.repo.updateConnection(id, { state: 'disconnected', epoch: current.epoch + 1 });
      this.retire(id);
    });
    this.ports.revoked?.(current);
    await this.adapterStarts.get(id)?.work.catch(() => {});
    await this.stopAdapters(id);
  }

  private matching(
    current: Connection | undefined,
    snapshot: Connection,
    value: string | null,
  ): boolean {
    if (!current || !value || !current.bot_id) return false;
    if (current.state !== 'connected' || !current.enabled) return false;

    const keys = ['epoch', 'secret_ref', 'provider', 'bot_id', 'credential_fingerprint'] as const;

    return (
      keys.every((key) => current[key] === snapshot[key]) &&
      fingerprint(value) === current.credential_fingerprint
    );
  }

  /**
   * Reads credentials only for the unchanged verified connection snapshot.
   * @param connection - Connection and generation whose token is requested.
   * @returns Matching token, or null if closed, unavailable or revoked.
   */
  async token(connection: Connection): Promise<string | null> {
    if (this.closing) return null;

    return this.track(() => this.readToken(connection));
  }

  private async readToken(connection: Connection): Promise<string | null> {
    let value: string | null;

    try {
      value = await this.ports.secrets.get(connection.secret_ref);
    } catch {
      value = null;
    }

    if (this.closing) return null;

    const current = this.repo.getConnection(connection.id);

    if (this.matching(current, connection, value)) return value;
    if (current?.state === 'connected' && current.epoch === connection.epoch) {
      // A poller discovering its own revocation cannot wait for itself to stop.
      void this.disconnect(current.id).catch(() => {});
    }

    return null;
  }

  /**
   * Blocks a current connection and revokes its bindings after provider failure.
   * @param connection - Failed provider's connection snapshot.
   * @throws {ChannelError} If the connection no longer exists.
   */
  fail(connection: Connection): void {
    if (this.closing) return;

    const current = this.required(connection.id);

    if (current.epoch !== connection.epoch || current.state !== 'connected') return;
    this.repo.transaction(() => {
      this.repo.updateConnection(connection.id, {
        state: 'blocked',
        epoch: current.epoch + 1,
        last_error: 'Provider connection stopped',
      });
      this.retire(connection.id);
    });
    this.ports.revoked?.(current);
    void this.stopAdapters(connection.id).catch(() => {});
  }

  private block(connection: Connection): never {
    this.fail(connection);
    throw new ChannelError('connection_blocked');
  }

  /**
   * Restarts the adapter and target binding for a verified connection.
   * @param connection - Current connected snapshot to resume.
   * @returns Resolves when the adapter is attached.
   * @throws {ChannelError} If closed, stale, blocked or adapter shutdown fails.
   */
  async resume(connection: Connection): Promise<void> {
    this.assertOpen();

    const starting = this.adapterStarts.get(connection.id);

    if (starting?.epoch === connection.epoch) return starting.work;

    const work = this.track(() => this.resumeAdapter(connection, starting?.work));

    this.adapterStarts.set(connection.id, { epoch: connection.epoch, work });

    try {
      await work;
    } finally {
      if (this.adapterStarts.get(connection.id)?.work === work)
        this.adapterStarts.delete(connection.id);
    }
  }

  private async resumeAdapter(connection: Connection, previous?: Promise<void>) {
    await previous?.catch(() => {});

    const credential = await this.resumeToken(connection);

    this.assertOpen();
    await this.bindTarget(connection);

    const active = [...this.adapters].some(
      (adapter) => adapter.id === connection.id && adapter.epoch === connection.epoch,
    );

    if (active) return;
    await this.stopAdapters(connection.id);
    this.assertOpen();
    if (this.required(connection.id).epoch !== connection.epoch)
      throw new ChannelError('forbidden_or_stale');
    await this.startAdapter(connection, credential);
  }

  private async resumeToken(connection: Connection): Promise<string> {
    const credential = await this.token(connection);

    if (!credential || !connection.allowed_sender_ids.length || connection.agent_id === null)
      this.block(connection);
    if (connection.mode !== (connection.provider === 'telegram' ? 'polling' : 'gateway'))
      this.block(connection);

    return credential;
  }

  private async startAdapter(connection: Connection, credential: string) {
    try {
      const stop = await this.ports.providers[connection.provider].start?.(
        connection,
        credential,
        this.ports.sink(connection),
      );

      await this.attach(connection, stop);
    } catch {
      this.block(connection);
    }
  }

  private async attach(connection: Connection, stop: (() => void | Promise<void>) | undefined) {
    if (!stop) return;

    const adapter = { id: connection.id, epoch: connection.epoch, stop };

    this.adapters.add(adapter);

    const current = this.required(connection.id);

    if (this.closing || current.epoch !== connection.epoch || current.state !== 'connected')
      await this.stopAdapter(adapter);
  }

  private async verify(connection: Connection) {
    try {
      const token = await this.ports.secrets.get(connection.secret_ref);

      this.assertOpen();
      if (!token) throw new ChannelError('identity_verification_failed');

      const identity = await this.ports.providers[connection.provider].verify(token);

      if (!identity.id) throw new ChannelError('identity_verification_failed');

      return { token, id: identity.id };
    } catch {
      throw new ChannelError('identity_verification_failed');
    }
  }

  /**
   * Verifies bot identity, activates a new generation and starts its adapter.
   * @param id - Configured connection to activate.
   * @returns Current connected record.
   * @throws {ChannelError} If configuration, credentials or provider identity are invalid or changed.
   */
  async connect(id: number): Promise<Connection> {
    return this.track(() => this.connectConnection(id));
  }

  private connectable(id: number): Connection {
    const connection = this.required(id);

    if (connection.state === 'connected') throw new ChannelError('already_connected');
    if (!connection.enabled || !connection.allowed_sender_ids.length)
      throw new ChannelError('disabled_or_missing_allowlist');
    if (connection.agent_id === null) throw new ChannelError('bot_required');

    return connection;
  }

  private async connectConnection(id: number): Promise<Connection> {
    const before = this.connectable(id);
    const identity = await this.verify(before);

    if (before.bot_id !== null && before.bot_id !== identity.id)
      throw new ChannelError('bot_identity_changed_requires_new_connection');

    const afterToken = await this.ports.secrets.get(before.secret_ref);

    this.assertOpen();
    if (
      JSON.stringify(this.required(id)) !== JSON.stringify(before) ||
      afterToken !== identity.token
    )
      throw new ChannelError('configuration_or_credential_changed');

    const connected = this.activate(before, identity);

    await this.resume(connected);

    return this.required(id);
  }

  private activate(before: Connection, identity: { id: string; token: string }): Connection {
    return this.repo.transaction(() => {
      const duplicate = this.repo
        .listConnections()
        .some(
          (other) =>
            other.id !== before.id &&
            other.provider === before.provider &&
            other.state === 'connected' &&
            other.bot_id === identity.id,
        );

      if (duplicate) throw new ChannelError('bot_identity_already_connected');
      this.retire(before.id);

      return this.repo.updateConnection(before.id, {
        epoch: before.epoch + 1,
        state: 'connected',
        last_error: null,
        bot_id: identity.id,
        credential_fingerprint: fingerprint(identity.token),
      });
    });
  }

  private async bindTarget(connection: Connection): Promise<void> {
    const target = connection.config.target_channel_id;

    if (typeof target !== 'string' || targetBinding(this.repo, connection)) return;

    const sessionId = await this.ports.sessions.create({
      id: randomUUID(),
      name: connection.label,
      agent_id: connection.agent_id,
      source: 'channel',
    });

    this.assertOpen();
    this.repo.transaction(() => {
      const current = this.required(connection.id);

      if (current.epoch !== connection.epoch || current.state !== 'connected')
        throw new ChannelError('forbidden_or_stale');
      if (targetBinding(this.repo, current)) return;
      this.repo.insertBinding({
        connection_id: connection.id,
        channel_key: target,
        guild_key: '',
        thread_key: '',
        scope_key: 'target',
        session_id: sessionId,
        state: 'active',
        epoch: connection.epoch,
      });
    });
  }

  /**
   * Saves integration credentials and routing, then connects the provider.
   * @param provider - Provider integration to save.
   * @param suppliedToken - New token, or blank to retain the stored token.
   * @param ids - Exact sender identities allowed to use the integration.
   * @param targetChannelId - Provider channel or chat ID for the shared conversation.
   * @returns Verified connected integration.
   * @throws {ChannelError} If validation, secret storage, provisioning or connection fails.
   */
  async save(
    provider: Provider,
    suppliedToken: string,
    ids: Array<string>,
    targetChannelId: string,
  ): Promise<Connection> {
    return this.track(() => this.saveIntegration(provider, suppliedToken, ids, targetChannelId));
  }

  private async saveIntegration(
    provider: Provider,
    suppliedToken: string,
    ids: Array<string>,
    targetChannelId: string,
  ): Promise<Connection> {
    const target = targetChannelId?.trim() ?? '';

    validSave(provider, suppliedToken, ids, target);
    if (!this.ports.secrets.configured()) throw new ChannelError('not_configured');

    const previous = this.saving.get(provider) ?? Promise.resolve();
    let release = () => {};
    const lock = new Promise<void>((resolve) => {
      release = resolve;
    });

    this.saving.set(provider, lock);
    await previous;

    try {
      return await this.saveProvider(provider, suppliedToken, ids, target);
    } finally {
      release();
      if (this.saving.get(provider) === lock) this.saving.delete(provider);
    }
  }

  private async saveProvider(
    provider: Provider,
    suppliedToken: string,
    ids: Array<string>,
    target: string,
  ): Promise<Connection> {
    this.assertOpen();

    const existing = this.repo
      .listConnections()
      .find((connection) => connection.provider === provider);
    const value =
      suppliedToken.trim() || (existing ? await this.ports.secrets.get(existing.secret_ref) : null);

    this.assertOpen();
    if (!value) throw new ChannelError('token_required');
    if (existing) await this.disconnect(existing.id);
    this.assertOpen();

    const key = `channels.${provider}.botToken`;

    await this.ports.secrets.put(key, value);
    this.assertOpen();

    const saved = this.repo.transaction(() => {
      const agentId = existing?.agent_id ?? this.ports.provisionBot?.(provider);

      if (agentId === undefined) throw new ChannelError('bot_provisioning_unavailable');

      return this.configure({
        ...(existing ? { id: existing.id } : {}),
        provider,
        label: provider === 'telegram' ? 'Telegram' : 'Discord',
        secret_ref: key,
        mode: provider === 'telegram' ? 'polling' : 'gateway',
        enabled: true,
        agent_id: agentId,
        allowed_sender_ids: [...new Set(ids)],
        allowed_destination_ids: [target],
        config: { target_channel_id: target },
      });
    });

    this.repo.updateConnection(saved.id, {
      ...(saved.credential_fingerprint !== fingerprint(value)
        ? { bot_id: null, cursor: null, credential_fingerprint: null }
        : {}),
      last_error: null,
      next_attempt_at: null,
    });

    return this.connect(saved.id);
  }

  /**
   * Lets the provider resolve an incoming route using current credentials.
   * @param connection - Verified connection snapshot.
   * @param event - Normalized incoming event.
   * @returns Provider-prepared event, or the original event if no preparation is needed.
   * @throws {ChannelError} If closed, stale or provider route validation fails.
   */
  async prepare(connection: Connection, event: NormalizedEvent) {
    return this.track(async () => {
      const value = await this.token(connection);

      this.assertOpen();
      if (!value) throw new ChannelError('forbidden_or_stale');

      return this.ports.providers[connection.provider].prepare?.(connection, value, event) ?? event;
    });
  }

  /**
   * Reopens the manager only after confirmed adapter cleanup.
   * @throws {ChannelError} If previous provider shutdown is unconfirmed.
   */
  open() {
    if (!this.closing) return;
    if (!this.cleanupConfirmed) throw new ChannelError('provider_stop_unconfirmed');
    this.closing = false;
    this.cleanupConfirmed = false;
    this.closePromise = undefined;
  }

  /**
   * Fences new work and waits for pending operations and owned adapters.
   * @returns Resolves after confirmed cleanup.
   * @throws {ChannelError} If any provider adapter remains owned.
   */
  close(): Promise<void> {
    this.closing = true;

    return (this.closePromise ??= this.shutdown().catch((error) => {
      this.closePromise = undefined;
      throw error;
    }));
  }

  private async shutdown() {
    const stopping = Promise.allSettled(
      [...this.adapters].map((adapter) => this.stopAdapter(adapter)),
    );

    // Late starts attach to ownership before stopping; their enclosing work remains in pending.
    while (this.pending.size) await Promise.all(this.pending);
    await stopping;
    if (this.adapters.size) throw new ChannelError('provider_stop_unconfirmed');
    this.cleanupConfirmed = true;
  }
}

/**
 * Creates the connection manager for one channel owner.
 * @param dependencies - Storage, secrets, providers and lifecycle callbacks.
 * @returns Manager for validated configuration and provider lifecycles.
 */
export function createConnections(dependencies: ConnectionsDependencies) {
  return new ConnectionsManager(dependencies);
}

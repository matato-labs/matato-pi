import { afterEach, beforeEach, expect, it } from 'vitest';

import { channelEvent, channelsFixture, deferred } from './channelsFixture.ts';

let fixture: ReturnType<typeof channelsFixture>;

beforeEach(() => {
  fixture = channelsFixture();
});

afterEach(async () => {
  await fixture.close();
});

it('defaults disabled and refuses wildcard or empty exact sender identities', async () => {
  const { channels, secrets } = fixture;

  secrets.set('key', 'token');

  const value = {
    provider: 'telegram' as const,
    label: 'Test',
    secret_ref: 'key',
    mode: 'polling' as const,
  };
  const saved = channels.configureConnection(value);

  expect(saved.enabled).toBe(false);
  await expect(channels.connect(saved.id)).rejects.toThrow('disabled_or_missing_allowlist');
  expect(() => channels.configureConnection({ ...value, allowed_sender_ids: ['*'] })).toThrow(
    'invalid_allowlist',
  );
  await expect(channels.saveIntegration('telegram', 'secret', [], '-9')).rejects.toThrow(
    'invalid_allowlist',
  );
  expect(channels.listConnections()).toHaveLength(1);
});

it('refuses to connect a botless low-level connection', async () => {
  fixture.secrets.set('key', 'token');

  const saved = fixture.channels.configureConnection({
    provider: 'telegram',
    label: 'Botless',
    secret_ref: 'key',
    mode: 'polling',
    enabled: true,
    allowed_sender_ids: ['7'],
  });

  await expect(fixture.channels.connect(saved.id)).rejects.toThrow('bot_required');
  expect(fixture.start).not.toHaveBeenCalled();
});

it('delegates credential storage to the secret port and never persists plaintext in channel rows', async () => {
  const saved = await fixture.channels.saveIntegration(
    'telegram',
    'privateCredential',
    ['7'],
    '-9',
  );

  expect(saved.bot_id).toBe('123');
  expect(saved.state).toBe('connected');
  expect(fixture.secrets.get(saved.secret_ref)).toBe('privateCredential');
  expect(JSON.stringify(fixture.repository.listConnections())).not.toContain('privateCredential');
  expect(saved.credential_fingerprint).toMatch(/^[a-f0-9]{64}$/);

  fixture.repository.updateConnection(saved.id, { cursor: '321' });

  const reused = await fixture.channels.saveIntegration('telegram', ' ', ['8'], '-9');

  expect(reused.id).toBe(saved.id);
  expect(reused.secret_ref).toBe(saved.secret_ref);
  expect(fixture.secrets.size).toBe(1);
  expect(reused.cursor).toBe('321');
  expect(reused.allowed_sender_ids).toEqual(['8']);
  expect(reused.epoch).toBeGreaterThan(saved.epoch);
  expect(fixture.stopAdapter).toHaveBeenCalledTimes(1);
});

it.each(['', 'privateCredential', 'replacement'])(
  'keeps a legacy secret reference for active integration edits: %s',
  async (token) => {
    const old = await fixture.online();
    const key = 'channels.telegram.botToken';

    await fixture.channels.disconnect(old.id);
    fixture.secrets.set(key, fixture.secrets.get(old.secret_ref)!);
    fixture.secrets.delete(old.secret_ref);
    fixture.channels.configureConnection({ id: old.id, secret_ref: key });
    await fixture.channels.connect(old.id);

    const edited = await fixture.channels.saveIntegration('telegram', token, ['8']);

    expect(edited.id).toBe(old.id);
    expect(edited.agent_id).toBe(old.agent_id);
    expect(edited.secret_ref).toBe(key);
    expect(fixture.secrets.size).toBe(1);
    expect(fixture.secrets.get(key)).toBe(token || 'privateCredential');
  },
);

it('invalid integration edits leave an active connection and its token untouched', async () => {
  const saved = await fixture.online();

  await expect(
    fixture.channels.saveIntegration('telegram', 'replacement', ['*'], '-9'),
  ).rejects.toThrow('invalid_allowlist');
  expect(fixture.channels.status(saved.id)?.epoch).toBe(saved.epoch);
  expect(fixture.channels.status(saved.id)?.state).toBe('connected');
  expect(fixture.secrets.get('channel.token')).toBe('privateCredential');
});

it('fences replacement credentials without allowing stale notifications to revoke a new epoch', async () => {
  const saved = await fixture.online();
  const admitted = await fixture.channels.receiveEvent(saved.id, saved.epoch, channelEvent());

  fixture.secrets.set(saved.secret_ref, 'replacement');

  await expect(
    fixture.channels.receiveEvent(saved.id, saved.epoch, channelEvent('later')),
  ).rejects.toThrow('forbidden_or_stale');
  expect(fixture.channels.status(saved.id)?.state).toBe('disconnected');
  expect(fixture.repository.getBinding(admitted.binding_id!)?.state).toBe('retired');

  const current = await fixture.channels.connect(saved.id);

  await expect(
    fixture.channels.receiveEvent(saved.id, saved.epoch, channelEvent('stale')),
  ).rejects.toThrow('forbidden_or_stale');
  expect(fixture.channels.status(saved.id)?.epoch).toBe(current.epoch);
  expect(fixture.channels.status(saved.id)?.state).toBe('connected');
});

it('does not activate an identity response after the credential changed mid-flight', async () => {
  const pending = deferred<{ id: string }>();

  fixture.verify.mockImplementationOnce(() => pending.promise);

  const configuring = fixture.online();

  await Promise.resolve();
  fixture.secrets.set('channel.token', 'replacement');
  pending.resolve({ id: '123' });

  await expect(configuring).rejects.toThrow('configuration_or_credential_changed');
  expect(fixture.channels.listConnections()[0].state).toBe('disconnected');
});

it('allows only one connected owner per verified provider bot, including alias tokens', async () => {
  const original = await fixture.online();

  fixture.secrets.set('alias', 'sameBotDifferentToken');

  const second = fixture.channels.configureConnection({
    provider: 'telegram',
    mode: 'polling',
    label: 'Alias',
    agent_id: original.agent_id,
    secret_ref: 'alias',
    enabled: true,
    allowed_sender_ids: ['7'],
  });

  await expect(fixture.channels.connect(second.id)).rejects.toThrow(
    'bot_identity_already_connected',
  );
  expect(fixture.channels.status(second.id)?.state).toBe('disconnected');
});

it('distinguishes pinned identity reconnect from intentional integration replacement', async () => {
  const old = await fixture.online();

  await fixture.channels.disconnect(old.id);
  fixture.verify.mockResolvedValue({ id: '456' });

  await expect(fixture.channels.connect(old.id)).rejects.toThrow(
    'bot_identity_changed_requires_new_connection',
  );

  const replacement = await fixture.channels.saveIntegration(
    'telegram',
    'newBotToken',
    ['7'],
    '-9',
  );

  expect(replacement.bot_id).toBe('456');
  expect(replacement.id).toBe(old.id);
  expect(replacement.secret_ref).toBe(old.secret_ref);
  expect(fixture.secrets.get(old.secret_ref)).toBe('newBotToken');
  expect(fixture.secrets.size).toBe(1);
});

import { readdirSync } from 'node:fs';

import { afterEach, expect, it, vi } from 'vitest';

import { createChannelMedia } from '../../../src/channel/ingress/mediaBridge.ts';
import { createMediaStore } from '../../../src/channel/ingress/mediaStore.ts';
import * as transportModule from '../../../src/channel/ingress/mediaTransport.ts';
import { createChannelsRepository } from '../../../src/storage/channelsRepository.ts';
import { openDatabase } from '../../../src/storage/database.ts';
import { deferred, response, temporaryRoot } from './fixtures.ts';

const databases: Array<ReturnType<typeof openDatabase>> = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();

  vi.restoreAllMocks();
});

function mockTransport() {
  const downloads = vi.fn(async () => response('%PDF-document'));
  const getFile = vi.fn(async () => ({ file_id: 'opaque', file_path: 'docs/file.pdf' }));

  vi.spyOn(transportModule, 'createMediaTransport').mockImplementation((dependencies) => ({
    async download(request) {
      if (!(await dependencies.getToken(request.connectionId, request.connectionEpoch)))
        throw new Error('revoked');

      return downloads();
    },
    async getTelegramFile(id, fileId, signal, epoch) {
      void fileId;
      void signal;

      if (!(await dependencies.getToken(id, epoch))) throw new Error('revoked');

      return getFile();
    },
  }));

  return { downloads, getFile };
}

function bridgeFixture() {
  const database = openDatabase(':memory:');

  databases.push(database);

  const repository = createChannelsRepository(database);
  const root = temporaryRoot();
  const connection = repository.insertConnection({
    provider: 'discord',
    label: 'test',
    secret_ref: 'fake',
    bot_id: '1',
    credential_fingerprint: 'test',
    enabled: true,
    mode: 'gateway',
    state: 'connected',
    epoch: 1,
    cursor: null,
    next_attempt_at: null,
    agent_id: null,
    last_error: null,
    allowed_sender_ids: ['7'],
    allowed_destination_ids: ['9'],
    config: {},
  });
  const binding = repository.insertBinding({
    connection_id: connection.id,
    channel_key: '9',
    guild_key: '',
    thread_key: '',
    scope_key: '9',
    session_id: null,
    state: 'active',
    epoch: 1,
  });
  const event = repository.insertEvent({
    connection_id: connection.id,
    binding_id: binding.id,
    connection_epoch: 1,
    binding_epoch: 1,
    event_key: 'media',
    payload: {
      event_key: 'media',
      kind: 'message',
      actor_key: '7',
      channel_key: '9',
      text: 'caption',
      external_message_key: '100',
      metadata: {
        attachments: [
          {
            provider: 'discord',
            channel_id: '9',
            message_id: '100',
            id: '50',
            url: 'https://cdn.discordapp.com/attachments/9/50/file',
          },
        ],
      },
    },
    prepared_input: null,
    media_artifacts: {},
    state: 'pending',
    turn_id: null,
    admission_session_id: null,
    interaction_ack_state: null,
    error: null,
  });
  const token = vi.fn(async () => 'credential');
  const { downloads, getFile } = mockTransport();
  const media = createChannelMedia({ repository, root, token });

  return {
    database,
    repository,
    root,
    connection,
    binding,
    event,
    token,
    downloads,
    getFile,
    media,
  };
}

it('bridges SQL event fields into persisted exact prepared input and retained ownership', async () => {
  const state = bridgeFixture();

  await state.media.recover();
  await state.media.prepare(state.event.id);
  await state.media.flush();

  const event = state.repository.getEvent(state.event.id)!;

  expect(event.state).toBe('pending');
  expect(Object.values(event.media_artifacts)).toEqual([true]);
  expect(event.prepared_input?.message).toContain('application/octet-stream; 13 bytes');
  expect(state.token).toHaveBeenCalledWith(state.connection);

  const row = state.database.sqlite
    .prepare<[], { prepared_input: string; media_artifacts: string }>(
      'SELECT prepared_input, media_artifacts FROM channel_events',
    )
    .get()!;

  expect(JSON.parse(row.prepared_input)).toEqual(event.prepared_input);
  expect(JSON.parse(row.media_artifacts)).toEqual(event.media_artifacts);

  await state.media.stop();
});

it('connection and binding epoch fences reject preparation before credentials or transport', async () => {
  const state = bridgeFixture();

  state.repository.updateBinding(state.binding.id, { epoch: 2 });
  await state.media.prepare(state.event.id);
  await state.media.flush();

  expect(state.repository.getEvent(state.event.id)?.state).toBe('pending');
  expect(state.token).not.toHaveBeenCalled();
  expect(state.downloads).not.toHaveBeenCalled();

  state.repository.updateBinding(state.binding.id, { epoch: 1 });
  state.repository.updateConnection(state.connection.id, { epoch: 2 });
  await state.media.prepare(state.event.id);

  expect(state.downloads).not.toHaveBeenCalled();
});

it.each(['disconnect', 'reset'] as const)(
  '%s and restart preserve completed documents while reclaiming false ownership',
  async (operation) => {
    const state = bridgeFixture();
    const files = createMediaStore(state.root);

    await state.media.prepare(state.event.id);
    await state.media.flush();

    const retained = Object.keys(state.repository.getEvent(state.event.id)!.media_artifacts)[0];
    const candidate = files.admit(Buffer.from('interrupted'), () => {});

    state.repository.updateEvent(state.event.id, {
      state: 'completed',
      prepared_input: null,
      media_artifacts: { [retained]: true, [candidate.id]: false },
    });

    if (operation === 'disconnect')
      state.repository.updateConnection(state.connection.id, { state: 'disconnected', epoch: 2 });
    else state.repository.updateBinding(state.binding.id, { state: 'retired', epoch: 2 });

    await state.media.cleanup(state.event.id);

    const restarted = createChannelMedia({
      repository: state.repository,
      root: state.root,
      token: state.token,
    });

    await restarted.recover();

    expect(state.repository.getEvent(state.event.id)).toMatchObject({
      state: 'completed',
      prepared_input: null,
      media_artifacts: { [retained]: true },
    });
    expect(readdirSync(state.root)).toEqual([retained]);
    expect(files.read(retained).data.toString()).toBe('%PDF-document');

    await restarted.stop();
  },
);

it('an old getFile job cannot read replacement credentials after rotation', async () => {
  const state = bridgeFixture();
  const entered = deferred<void>();
  const file = deferred<{ file_id: string; file_path: string }>();

  state.getFile.mockImplementation(async () => {
    entered.resolve();

    return file.promise;
  });
  state.repository.updateConnection(state.connection.id, { provider: 'telegram', mode: 'polling' });
  state.repository.updateEvent(state.event.id, {
    payload: {
      ...state.event.payload,
      metadata: {
        attachments: [{ file_id: 'opaque', kind: 'document', channel_id: '9', message_id: '100' }],
      },
    },
  });
  await state.media.prepare(state.event.id);
  await entered.promise;
  state.repository.updateConnection(state.connection.id, {
    epoch: 2,
    credential_fingerprint: 'replacement',
  });
  file.resolve({ file_id: 'opaque', file_path: 'docs/file.pdf' });
  await state.media.flush();

  expect(state.token).toHaveBeenCalledTimes(1);
  expect(state.token).toHaveBeenCalledWith(expect.objectContaining({ epoch: 1 }));
  expect(state.downloads).not.toHaveBeenCalled();
  expect(state.repository.getEvent(state.event.id)).toMatchObject({
    state: 'cancelled',
    prepared_input: null,
    media_artifacts: {},
  });
});

it('stop fences further preparation until recovery', async () => {
  const state = bridgeFixture();

  await state.media.stop();
  await state.media.prepare(state.event.id);

  expect(state.downloads).not.toHaveBeenCalled();

  await state.media.recover();
  await state.media.prepare(state.event.id);
  await state.media.flush();

  expect(state.downloads).toHaveBeenCalledOnce();
});

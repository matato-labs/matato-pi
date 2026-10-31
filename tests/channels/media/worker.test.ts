import { readdirSync } from 'node:fs';

import { afterEach, expect, it, vi } from 'vitest';

import { createMediaWorker } from '../../../src/channel/ingress/mediaWorker.ts';
import type { MediaResponse } from '../../../src/channel/ingress/mediaTypes.ts';
import { attachment, deferred, fixture, mediaEvent, response } from './fixtures.ts';

afterEach(() => vi.useRealTimers());

function blockedPreparation() {
  const blocked = deferred<void>();
  const pending = deferred<MediaResponse>();
  const state = fixture(async (request) => {
    if (request.provider === 'discord' && request.url.endsWith('blocked')) {
      blocked.resolve();

      return pending.promise;
    }

    return response('private file');
  });

  state.attach([
    attachment(),
    attachment({ id: '51', url: 'https://cdn.discordapp.com/attachments/9/51/blocked' }),
  ]);

  return { ...state, blocked, pending };
}

it('bounds two concurrent jobs and rejects duplicate/stale reservations', async () => {
  const pending = deferred<MediaResponse>();
  const state = fixture(() => pending.promise);

  state.repository.events.set(2, mediaEvent({ id: 2 }));
  state.repository.events.set(3, mediaEvent({ id: 3 }));

  expect(state.worker.prepare(1)).toEqual({ ok: true });
  expect(state.worker.prepare(1)).toEqual({ error: 'already_reserved' });
  expect(state.worker.prepare(2)).toEqual({ ok: true });
  expect(state.worker.prepare(3)).toEqual({ error: 'busy' });

  state.revoke();
  pending.resolve(response('later'));
  await state.worker.flush();

  expect(state.event().state).toBe('cancelled');
  expect(state.worker.prepare(3)).toEqual({ error: 'forbidden_or_stale' });
});

it('revocation aborts a blocked download, cleans registered files, and rejects late completion', async () => {
  const state = blockedPreparation();
  const foreign = state.files.admit(Buffer.from('other owner'), () => {});

  state.worker.prepare(1);
  await state.blocked.promise;

  expect(Object.values(state.event().mediaArtifacts)).toEqual([false]);

  state.revoke();
  await state.worker.cleanup(1);

  expect(state.event()).toMatchObject({
    state: 'cancelled',
    preparedInput: null,
    mediaArtifacts: {},
  });

  const closed = deferred<void>();
  const close = vi.fn(() => closed.resolve());

  state.pending.resolve({ ...response('late document'), close });
  await closed.promise;

  expect(close).toHaveBeenCalledOnce();
  expect(readdirSync(state.root)).toEqual([foreign.id]);
});

it('download deadlines reclaim earlier candidates and do not wait for an uncooperative transport', async () => {
  vi.useFakeTimers();

  const state = blockedPreparation();

  state.worker.prepare(1);
  await state.blocked.promise;
  await vi.advanceTimersByTimeAsync(15_000);
  await state.worker.flush();

  expect(state.event()).toMatchObject({
    state: 'media_failed',
    preparedInput: null,
    mediaArtifacts: {},
  });
  expect(readdirSync(state.root)).toEqual([]);

  state.pending.resolve(response('late'));
});

it('caps the entire multi-attachment preparation at 45 seconds', async () => {
  vi.useFakeTimers();

  const state = fixture(
    async () =>
      new Promise((resolve) => {
        setTimeout(() => resolve(response('document')), 14_000);
      }),
  );

  state.attach(
    ['50', '51', '52', '53'].map((id) =>
      attachment({ id, url: `https://cdn.discordapp.com/attachments/9/${id}/file` }),
    ),
  );
  state.worker.prepare(1);
  await vi.advanceTimersByTimeAsync(45_000);
  await state.worker.flush();

  expect(state.event()).toMatchObject({
    state: 'media_failed',
    preparedInput: null,
    mediaArtifacts: {},
  });
  expect(readdirSync(state.root)).toEqual([]);

  await vi.advanceTimersByTimeAsync(14_000);
});

it('owner recovery interrupts running jobs without replay and retains other successful documents', async () => {
  const state = blockedPreparation();
  const foreign = state.files.admit(Buffer.from('other event'), () => {});

  state.repository.events.set(
    2,
    mediaEvent({ id: 2, state: 'queued', mediaArtifacts: { [foreign.id]: true } }),
  );
  state.worker.prepare(1);
  await state.blocked.promise;
  await state.worker.recover();

  expect(state.event()).toMatchObject({
    state: 'media_failed',
    preparedInput: null,
    mediaArtifacts: {},
    error: 'Attachment processing was interrupted; not replayed.',
  });
  expect(readdirSync(state.root)).toEqual([foreign.id]);
  expect(state.worker.prepare(1)).toEqual({ error: 'already_reserved' });

  state.pending.resolve(response('late'));
});

it('restart recovers persisted false markers, including registrations without bytes', async () => {
  const state = fixture();
  const artifact = state.files.admit(Buffer.from('interrupted'), () => {});
  const missing = 'a'.repeat(32);

  state.repository.updateEvent(1, {
    state: 'preparing',
    mediaArtifacts: { [artifact.id]: false, [missing]: false },
  });

  const restarted = createMediaWorker(state.dependencies);

  await restarted.recover();

  expect(state.event()).toMatchObject({ state: 'media_failed', mediaArtifacts: {} });
  expect(readdirSync(state.root)).toEqual([]);
});

it('failed deletions remain durably owned until a subsequent recovery succeeds', async () => {
  const state = fixture(async () => response(''));
  const artifact = state.files.admit(Buffer.from('interrupted'), () => {});

  state.repository.updateEvent(1, { state: 'preparing', mediaArtifacts: { [artifact.id]: false } });

  const remove = vi.spyOn(state.files, 'delete').mockImplementation(() => {
    throw new Error('filesystem unavailable');
  });

  await state.worker.recover();

  expect(state.event().mediaArtifacts).toEqual({ [artifact.id]: false });

  remove.mockRestore();
  await state.worker.recover();

  expect(state.event().mediaArtifacts).toEqual({});
  expect(readdirSync(state.root)).toEqual([]);
});

it('success keeps retained documents after admission, revocation and recovery', async () => {
  const state = fixture();

  state.worker.prepare(1);
  await state.worker.flush();

  const artifacts = state.event().mediaArtifacts;

  expect(Object.values(artifacts)).toEqual([true]);

  state.repository.updateEvent(1, { state: 'completed', preparedInput: null });
  await state.worker.recover();

  expect(state.event().mediaArtifacts).toEqual(artifacts);

  state.revoke();
  await state.worker.cleanup(1);
  await state.worker.recover();

  expect(state.event().mediaArtifacts).toEqual(artifacts);
  expect(state.files.read(Object.keys(artifacts)[0]).data.toString()).toBe('private file');
});

it('reports persistence failures and recovers their durable candidate ownership', async () => {
  const state = fixture();
  const update = state.repository.updateEvent.bind(state.repository);
  const failure = vi.spyOn(state.repository, 'updateEvent').mockImplementation((id, changes) => {
    if (changes.preparedInput) throw new Error('database unavailable');

    update(id, changes);
  });

  state.worker.prepare(1);

  await expect(state.worker.flush()).rejects.toThrow('media_persistence_failed');
  expect(state.event().state).toBe('preparing');
  expect(Object.values(state.event().mediaArtifacts)).toEqual([false]);

  failure.mockRestore();
  await state.worker.recover();

  expect(state.event()).toMatchObject({ state: 'media_failed', mediaArtifacts: {} });
  expect(readdirSync(state.root)).toEqual([]);
});

it('provider failures are persisted without credentials, URLs or prepared input', async () => {
  const state = fixture(async () => {
    throw new Error('https://api.telegram.org/file/botSECRET');
  });

  state.worker.prepare(1);
  await state.worker.flush();

  expect(state.event()).toMatchObject({
    state: 'media_failed',
    preparedInput: null,
    error: 'Attachment processing failed; no agent turn was started.',
  });
  expect(JSON.stringify(state.event())).not.toContain('SECRET');
});

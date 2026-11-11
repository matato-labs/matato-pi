import { randomUUID } from 'node:crypto';

import { onTestFinished, vi } from 'vitest';

import {
  createSubscriptionsService,
  type SubscriptionRunnerStart,
  type SubscriptionWorker,
  type SubscriptionsRepository,
} from '../src/domain/subscriptions/index.ts';
import type { TurnInput } from '../src/domain/sessions/index.ts';
import { createSubscriptionsRepository } from '../src/storage/subscriptionsRepository.ts';
import { storageFixture } from './storageFixtures.ts';

export function subscriptionsFixture() {
  const storage = storageFixture();
  const agent = storage.agents.create({ name: 'Subscriber' });
  const repository = createSubscriptionsRepository(storage);
  const starts: Array<SubscriptionRunnerStart> = [];
  const workers: Array<SubscriptionWorker> = [];
  const turns = new Map<string, { id: string; status: string; input: TurnInput }>();
  const submit = vi.fn((ownerId: number, key: string, input: TurnInput) => {
    if (ownerId !== agent.id) throw new Error('Wrong owner');
    const existing = turns.get(key);

    if (existing) {
      if (JSON.stringify(existing.input) !== JSON.stringify(input))
        throw new Error('Turn input conflict');

      return existing;
    }
    const turn = { id: randomUUID(), status: 'queued', input: structuredClone(input) };

    turns.set(key, turn);

    return turn;
  });
  const sessions = {
    submit,
    getTurn: (id: string) => [...turns.values()].find((turn) => turn.id === id) ?? null,
  };
  const artifacts = { snapshot: vi.fn(async (path: string) => `snapshot:${path}`) };
  const runner = {
    start: vi.fn(async (input: SubscriptionRunnerStart) => {
      starts.push(input);
      const worker = { stop: vi.fn(async () => {}) };

      workers.push(worker);

      return worker;
    }),
  };
  const onError = vi.fn();
  const makeService = (repo: SubscriptionsRepository = repository) => {
    const service = createSubscriptionsService({
      repository: repo,
      agents: storage.agents,
      sessions,
      artifacts,
      runner,
      onError,
    });

    onTestFinished(async () => {
      await service.close();
    });

    return service;
  };
  const service = makeService();
  const input = { scriptPath: '/events/feed.ts', config: { interval: 30 } };

  return {
    ...storage,
    agent,
    repository,
    starts,
    workers,
    turns,
    submit,
    sessions,
    artifacts,
    runner,
    onError,
    makeService,
    service,
    input,
  };
}

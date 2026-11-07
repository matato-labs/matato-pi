import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { channelEvent, channelsFixture } from './channelsFixture.ts';

describe('channel owner lifecycle', () => {
  let fixture: ReturnType<typeof channelsFixture>;

  beforeEach(() => {
    fixture = channelsFixture();
  });

  afterEach(async () => {
    await fixture.close();
  });

  it('does not duplicate an adapter when an already-connected service starts', async () => {
    await fixture.online();
    await fixture.channels.start();
    await fixture.channels.start();

    expect(fixture.start).toHaveBeenCalledTimes(1);

    await fixture.channels.close();

    expect(fixture.stopAdapter).toHaveBeenCalledTimes(1);
  });

  it('can restart the same owner while preserving durable connection and session history', async () => {
    const connection = await fixture.online();

    await fixture.channels.start();

    const original = await fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('original'),
    );

    await fixture.channels.flush();

    const sessionId = fixture.repository.getBinding(original.binding_id!)?.session_id;

    await fixture.channels.close();

    expect(fixture.channels.status(connection.id)?.state).toBe('connected');

    await fixture.channels.start();

    const next = await fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('next'),
    );

    await fixture.channels.flush();

    expect(fixture.repository.getBinding(next.binding_id!)?.session_id).toBe(sessionId);
    expect(fixture.repository.getEvent(next.id)?.state).toBe('running');
    expect(fixture.submitTurn).toHaveBeenCalledTimes(2);
    expect(fixture.start).toHaveBeenCalledTimes(2);
  });

  it('marks failed providers blocked and invalidates their routes without leaking errors', async () => {
    const connection = await fixture.online();
    const event = await fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent(),
    );
    const sink = fixture.start.mock.calls[0][2];

    sink.failed?.('privateCredential');

    expect(fixture.channels.status(connection.id)).toMatchObject({
      state: 'blocked',
      epoch: connection.epoch + 1,
    });
    expect(fixture.repository.getBinding(event.binding_id!)?.state).toBe('retired');
    expect(fixture.repository.getEvent(event.id)?.state).toBe('cancelled');
    expect(JSON.stringify(fixture.channels.status(connection.id))).not.toContain(
      'privateCredential',
    );

    await fixture.channels.connect(connection.id);

    const current = fixture.channels.status(connection.id)!;

    sink.failed?.('late');

    expect(fixture.channels.status(connection.id)?.epoch).toBe(current.epoch);
    expect(fixture.channels.status(connection.id)?.state).toBe('connected');
  });
});

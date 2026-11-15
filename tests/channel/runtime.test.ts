import Database from 'better-sqlite3';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Provider, Snapshot } from '../../src/shared/apiTypes.ts';
import {
  connectIntegration,
  conversationFor,
  outgoingMessages,
  receiveMessage,
  test,
} from '../support/channels/fixtures.ts';

const providers: Array<Provider> = ['telegram', 'discord'];

test.concurrent('recovery cancels legacy preparation, ignores prepared input, and preserves history and files', async ({
  channelBed: bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'A completed reply.' }] });
  const connection = await connectIntegration(bed);
  await receiveMessage(bed, 'telegram');
  await expect.poll(() => outgoingMessages(bed, 'telegram'), { timeout: 5000 }).toHaveLength(1);

  const data = join(bed.environment.HOME!, '.config', 'matato-pi-dev');
  const database = new Database(join(data, 'matato-pi.sqlite3'));
  const legacyInput = JSON.stringify({
    message: 'Legacy prepared text must not reach Pi.',
    images: [{ type: 'image', data: 'legacy', mimeType: 'image/png' }],
  });
  const artifacts = JSON.stringify({ 'retained.txt': true });
  const mediaDirectory = join(data, 'channelMedia');
  mkdirSync(mediaDirectory);
  const retainedFile = join(mediaDirectory, 'retained.txt');
  writeFileSync(retainedFile, 'Retained historical file.');

  try {
    const history = database.prepare<[number], { state: string; prepared_input: string }>(
      'SELECT * FROM channel_events WHERE connection_id = ? ORDER BY id LIMIT 1',
    );
    await expect.poll(() => history.get(connection.id)?.state).toBe('completed');
    await bed.cli.stop();
    database
      .prepare(
        'UPDATE channel_events SET prepared_input = ?, media_artifacts = ? WHERE connection_id = ?',
      )
      .run(legacyInput, artifacts, connection.id);
    const completed = history.get(connection.id);

    for (const state of ['preparing', 'media_failed', 'pending'])
      database
        .prepare(
          `INSERT INTO channel_events
         (connection_id, binding_id, event_key, connection_epoch, binding_epoch, payload,
          prepared_input, media_artifacts, state, turn_id, admission_session_id,
          interaction_ack_state, error, inserted_at, updated_at)
         SELECT connection_id, binding_id, event_key || ':' || ?, connection_epoch, binding_epoch,
          json_set(payload, '$.text', 'Fresh text only.'), prepared_input, media_artifacts,
          ?, NULL, NULL, NULL, NULL, inserted_at, updated_at
         FROM channel_events WHERE connection_id = ? ORDER BY id LIMIT 1`,
        )
        .run(state, state, connection.id);

    bed.pi.configure({ turns: [{ text: 'Text still works.' }] });
    await bed.restart();

    await expect.poll(() => outgoingMessages(bed, 'telegram'), { timeout: 5000 }).toHaveLength(2);
    expect(history.get(connection.id)).toEqual(completed);
    const rows = database
      .prepare<[number], { state: string; prepared_input: string; media_artifacts: string }>(
        'SELECT state, prepared_input, media_artifacts FROM channel_events WHERE connection_id = ? ORDER BY id',
      )
      .all(connection.id);
    expect(rows.map((row) => row.state)).toEqual([
      'completed',
      'cancelled',
      'cancelled',
      'completed',
    ]);
    for (const row of rows) {
      expect(row.prepared_input).toBe(legacyInput);
      expect(row.media_artifacts).toBe(artifacts);
    }
    const prompts = bed.pi.commands().filter((command) => command.type === 'prompt');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatchObject({ message: expect.stringContaining('Fresh text only.') });
    expect(prompts[1]).not.toHaveProperty('images');
    expect(JSON.stringify(prompts)).not.toContain('Legacy prepared text');
    expect(readFileSync(retainedFile, 'utf8')).toBe('Retained historical file.');
  } finally {
    database.close();
  }
}, 15_000);

test.concurrent.for(providers)(
  '%s disconnect revokes an in-flight reply before the same route reconnects',
  { timeout: 15_000 },
  async (provider, { channelBed: bed, expect }) => {
    bed.pi.configure({
      turns: [
        {
          hold: true,
          text: 'This stale reply must not be delivered.',
          events: [
            { type: 'extension_ui_request', id: 'confirm', method: 'confirm', title: 'Continue?' },
          ],
        },
        { text: 'This reply belongs to the new connection.' },
      ],
    });
    const connection = await connectIntegration(bed, provider);
    const session = await conversationFor(bed, connection);
    const path = `/api/ui/sessions/${session.id}`;
    await receiveMessage(bed, provider);
    await expect
      .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.dialog, {
        timeout: 5000,
      })
      .toMatchObject({ id: 'confirm' });

    const disconnected = await bed.request(`/api/ui/connections/${connection.id}/disconnect`, {
      method: 'POST',
    });
    const resumed = await bed.request(`${path}/respond`, {
      method: 'POST',
      json: { type: 'extension_ui_response', id: 'confirm', confirmed: true },
    });

    expect(disconnected.status).toBe(204);
    expect(resumed.status).toBe(204);
    await expect
      .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.status, {
        timeout: 5000,
      })
      .toBe('settled');
    const reconnected = await connectIntegration(bed, provider);
    expect(reconnected.id).toBe(connection.id);
    expect(reconnected.epoch).toBeGreaterThan(connection.epoch);
    await receiveMessage(bed, provider, { id: 2 });

    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(1);
    expect(outgoingMessages(bed, provider)[0].body).toMatchObject(
      provider === 'telegram'
        ? { chat_id: '42', text: 'This reply belongs to the new connection.' }
        : { content: 'This reply belongs to the new connection.' },
    );
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(2);
  },
);

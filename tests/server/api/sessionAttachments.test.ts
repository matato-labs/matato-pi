import { existsSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import {
  confirmTurn,
  holdForConfirmation,
  promptsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';
import { retainedData } from '../../support/bots/retainedData.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import { createTestBed, type TestBed } from '../../support/testBed.ts';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQAAAAA3bvkkAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==',
  'base64',
);

function workspace(bed: TestBed) {
  return join(bed.root, 'home', '.config', 'matato-pi-dev', 'workspace');
}

test('queued attachments stay in the workspace and reach Pi as paths only', async ({
  bed,
  expect,
}) => {
  bed.pi.configure({
    models: [{ provider: 'mock', id: 'text-only', input: ['text'] }],
    turns: [holdForConfirmation(), { text: 'Queued answer.' }],
    responses: { abort: { success: false, error: 'Abort denied.' } },
  });
  const { session } = await createConversation(bed);
  await submitPrompt(bed, session.id, 'Hold this work.');
  await expect
    .poll(async () => (await snapshot(bed, session.id)).view.dialog)
    .toMatchObject({ id: 'hold' });

  const files = [
    { name: 'notes.csv', bytes: Buffer.from('hall,capacity\nCafé,24\n' + 'a'.repeat(24_001)) },
    { name: 'Map.PNG', bytes: png },
    { name: 'Map.PNG', bytes: png },
  ];
  const route = `/api/ui/sessions/${session.id}/command`;
  const response = await bed.request(route, {
    method: 'POST',
    json: {
      type: 'follow_up',
      message: 'Compare these files.',
      attachments: files.map(({ name, bytes }) => ({ name, data: bytes.toString('base64') })),
    },
  });
  expect(response.status, await response.text()).toBe(204);
  const queued = (await snapshot(bed, session.id)).view.queued_turns;
  expect(queued).toHaveLength(1);
  expect(queued?.[0]?.hasImages).toBeFalsy();
  expect(promptsFor(bed, session.id)).toHaveLength(1);

  const root = join(workspace(bed), 'attachments');
  const directories = readdirSync(root);
  expect(directories).toHaveLength(1);
  const references = files.map(({ name, bytes }, index) => {
    const path = join(root, directories[0]!, `${index + 1}-${name}`);
    expect(readFileSync(path)).toEqual(bytes);
    return { name, path };
  });

  const aborted = await bed.request(route, { method: 'POST', json: { type: 'abort' } });
  expect(aborted.status).toBe(422);
  expect((await snapshot(bed, session.id)).view.queued_turns).toEqual(queued);
  await confirmTurn(bed, session.id);

  await expect.poll(async () => (await snapshot(bed, session.id)).view.messages).toHaveLength(4);
  const prompts = promptsFor(bed, session.id);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]?.message).toContain('Compare these files.');
  expect(prompts[1]?.message).toContain(JSON.stringify(references));
  expect(prompts[1]?.message).not.toContain('Café,24');
  expect(prompts[1]?.images).toBeUndefined();
});

test('private web ingress stores an attachment for the server-side Pi process', async ({
  expect,
  onTestFinished,
}) => {
  const origin = 'https://workspace.example:8443';
  const bed = await createTestBed({}, { environment: { MATATO_PI_EXTERNAL_ORIGIN: origin } });
  onTestFinished(bed.close);
  const { session } = await createConversation(bed);

  const response = await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    json: {
      type: 'prompt',
      message: '',
      attachments: [{ name: 'remote.png', data: png.toString('base64') }],
    },
  });

  expect(response.status, await response.text()).toBe(204);
  const root = join(workspace(bed), 'attachments');
  const path = join(root, readdirSync(root)[0]!, '1-remote.png');
  expect(readFileSync(path)).toEqual(png);
  await expect
    .poll(() => promptsFor(bed, session.id))
    .toMatchObject([
      { message: expect.stringContaining(JSON.stringify({ name: 'remote.png', path })) },
    ]);
  expect(promptsFor(bed, session.id)[0]?.images).toBeUndefined();
});

test('rejected attachments leave the workspace and turn queue unchanged', async ({
  bed,
  expect,
}) => {
  const { agent, session } = await createConversation(bed);
  const before = (await snapshot(bed, session.id)).view;
  const savedTurns = retainedData(bed, agent.id).turns;

  for (const { name, data, reason } of [
    { name: '../outside.txt', data: Buffer.from('text'), reason: 'name' },
    { name: 'image.heic', data: png, reason: 'JPEG' },
    { name: 'image.jpg', data: png, reason: 'extension' },
    { name: 'fake.pdf', data: Buffer.from('not a PDF'), reason: 'extension' },
    { name: 'binary.txt', data: Buffer.from([0, 255]), reason: 'UTF-8' },
    { name: 'large.txt', data: Buffer.alloc(4 * 1024 * 1024 + 1, 'a'), reason: '4 MiB' },
  ]) {
    const rejected = await bed.request(`/api/ui/sessions/${session.id}/command`, {
      method: 'POST',
      json: {
        type: 'prompt',
        message: 'Do not queue me',
        attachments: [{ name, data: data.toString('base64') }],
      },
    });
    expect(rejected.status).toBe(422);
    const { error } = await rejected.json();
    expect(error).toContain(name);
    expect(error).toContain(reason);
  }

  const after = (await snapshot(bed, session.id)).view;
  expect(after.messages).toEqual(before.messages);
  expect(after.queued_turns).toEqual(before.queued_turns);
  expect(retainedData(bed, agent.id).turns).toEqual(savedTurns);
  expect(existsSync(join(workspace(bed), 'attachments'))).toBe(false);
  expect(bed.pi.records()).toEqual([]);
});

test('an attachments symlink cannot redirect an upload outside the workspace', async ({
  bed,
  expect,
}) => {
  const { agent, session } = await createConversation(bed);
  const savedTurns = retainedData(bed, agent.id).turns;
  symlinkSync(bed.root, join(workspace(bed), 'attachments'));
  const outside = readdirSync(bed.root);

  const response = await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    json: {
      type: 'prompt',
      message: 'Review the map.',
      attachments: [{ name: 'map.png', data: png.toString('base64') }],
    },
  });

  expect(response.status).toBe(500);
  expect(readdirSync(bed.root)).toEqual(outside);
  expect(retainedData(bed, agent.id).turns).toEqual(savedTurns);
});

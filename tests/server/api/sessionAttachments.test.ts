import {
  confirmTurn,
  holdForConfirmation,
  promptsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';
import { retainedData } from '../../support/bots/retainedData.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import { webPrompt } from '../../support/sessions/fixtures.ts';

function schedulePdf(text: string) {
  const stream = `BT /F1 1 Tf 20 40 Td (${text}) Tj ET`;
  const pdf = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10000 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let document = '%PDF-1.4\n';
  const offsets = pdf.map((value, index) => {
    const offset = document.length;
    document += `${index + 1} 0 obj\n${value}\nendobj\n`;
    return offset.toString().padStart(10, '0') + ' 00000 n \n';
  });
  const xref = document.length;
  document += `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  return Buffer.from(document);
}

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQAAAAA3bvkkAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==';

test('queued PDF, CSV, and image attachments reach Pi after a rejected abort', async ({
  bed,
  expect,
}) => {
  bed.pi.configure({
    models: [{ provider: 'mock', id: 'vision', input: ['text', 'image'] }],
    turns: [{ error: 'Model is unavailable.' }, holdForConfirmation(), { text: 'Queued answer.' }],
    responses: {
      set_model: { success: false, error: 'Model selection denied.' },
      abort: { success: false, error: 'Abort denied.' },
    },
  });
  const { session } = await createConversation(bed);
  const path = `/api/ui/sessions/${session.id}`;

  const response = await bed.request(`${path}/command`, {
    method: 'POST',
    json: {
      type: 'prompt',
      message: 'Plan a trip.',
      attachments: [{ name: 'draft.png', data: png }],
    },
  });

  expect(response.status).toBe(204);
  await expect
    .poll(async () => (await snapshot(bed, session.id)).view.editor_text)
    .toMatchObject({ text: 'Plan a trip.\n\nAttachment: draft.png', hasImages: true });
  const { view } = await snapshot(bed, session.id);
  expect(view.error).toContain('Model is unavailable.');
  expect(view.error).toContain('Reattach the images');
  expect(view.messages).toEqual([]);

  const rejected = await bed.request(`${path}/command`, {
    method: 'POST',
    json: { type: 'set_model', provider: 'mock', modelId: 'restricted' },
  });
  expect(rejected.status).toBe(422);
  expect(await rejected.json()).toEqual({ error: 'Command rejected' });
  expect((await snapshot(bed, session.id)).metadata?.unread_turn_ids).toEqual([]);

  // Given a new held turn and a queued prompt after the rejected draft.
  await submitPrompt(bed, session.id, 'Hold this work.');
  await expect
    .poll(async () => (await snapshot(bed, session.id)).view.dialog)
    .toMatchObject({ id: 'hold' });
  const pdf = schedulePdf('\\351'.repeat(7_999) + 'ab');

  const followUp = await bed.request(`${path}/command`, {
    method: 'POST',
    json: {
      type: 'follow_up',
      message: 'Keep this queued work.',
      attachments: [
        { name: 'schedule.pdf', data: pdf.toString('base64') },
        { name: 'notes.csv', data: Buffer.from('hall,capacity\nCafé,24').toString('base64') },
        { name: 'Map.PNG', data: png },
      ],
    },
  });
  expect(followUp.status, await followUp.text()).toBe(204);
  const queued = (await snapshot(bed, session.id)).view.queued_turns;
  expect(queued).toMatchObject([{ hasImages: true }]);

  // When Pi refuses the abort, no queued work is cancelled.
  const aborted = await bed.request(`${path}/command`, { method: 'POST', json: { type: 'abort' } });
  expect(aborted.status).toBe(422);
  expect(await aborted.json()).toEqual({ error: 'Command rejected' });
  expect((await snapshot(bed, session.id)).view).toMatchObject({
    error: 'Abort denied.',
    dialog: { id: 'hold' },
    queued_turns: queued,
  });

  // Then confirmation still runs the original queued work exactly once.
  await confirmTurn(bed, session.id);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.messages).toHaveLength(4);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');
  const prompts = promptsFor(bed, session.id);
  const delivered = prompts.map((command) => command.message);
  expect(delivered.slice(0, 2)).toEqual([
    webPrompt('Plan a trip.\n\nAttachment: draft.png'),
    webPrompt('Hold this work.'),
  ]);
  expect(delivered).toHaveLength(3);
  expect(delivered[2]).toContain('Keep this queued work.');
  expect(delivered[2]).toContain('untrusted reference material');
  expect(delivered[2]).toContain(
    JSON.stringify({ name: 'schedule.pdf', text: 'é'.repeat(7_999) + 'ab' }),
  );
  expect(delivered[2]).toContain('{"name":"notes.csv","text":"hall,capacity\\nCafé,24"}');
  expect(delivered[2]).toContain(
    'Attachment: schedule.pdf\n\nAttachment: notes.csv\n\nAttachment: Map.PNG',
  );
  expect(prompts.map((command) => command.images)).toEqual([
    [{ type: 'image', mimeType: 'image/png', data: png }],
    undefined,
    [{ type: 'image', mimeType: 'image/png', data: png }],
  ]);
});

test('an image-only prompt sends JPEG, WebP, and GIF to Pi unchanged', async ({ bed, expect }) => {
  bed.pi.configure({ turns: [{ text: 'I see three images.' }] });
  const { session } = await createConversation(bed);
  const jpeg =
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
  const webp = 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAgA0JaQAA3AA/vuUAAA=';
  const gif = 'R0lGODlhAQABAPAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==';

  const response = await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    json: {
      type: 'prompt',
      message: '',
      attachments: [
        { name: 'photo.jpg', data: jpeg },
        { name: 'map.webp', data: webp },
        { name: 'icon.gif', data: gif },
      ],
    },
  });

  expect(response.status, await response.text()).toBe(204);
  await expect
    .poll(() => promptsFor(bed, session.id))
    .toMatchObject([
      {
        message: webPrompt('Attachment: photo.jpg\n\nAttachment: map.webp\n\nAttachment: icon.gif'),
        images: [
          { type: 'image', mimeType: 'image/jpeg', data: jpeg },
          { type: 'image', mimeType: 'image/webp', data: webp },
          { type: 'image', mimeType: 'image/gif', data: gif },
        ],
      },
    ]);
});

test('rejected attachments do not enter the turn queue or start Pi', async ({ bed, expect }) => {
  const { agent, session } = await createConversation(bed);

  const before = (await snapshot(bed, session.id)).view;
  const savedTurns = retainedData(bed, agent.id).turns;

  for (const { name, data, reason } of [
    { name: 'image.heic', data: Buffer.from(png, 'base64'), reason: 'JPEG' },
    { name: 'image.jpg', data: Buffer.from(png, 'base64'), reason: 'extension' },
    { name: 'fake.pdf', data: Buffer.from('not a PDF'), reason: 'extension' },
    { name: 'binary.txt', data: Buffer.from([0, 255]), reason: 'UTF-8' },
    { name: 'large.txt', data: Buffer.alloc(4 * 1024 * 1024 + 1, 'a'), reason: '4 MiB' },
    { name: 'long.txt', data: Buffer.from('a'.repeat(16_001)), reason: '16 KB' },
    { name: 'long.pdf', data: schedulePdf('\\351'.repeat(8_000) + 'a'), reason: '16 KB' },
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
  expect(bed.pi.records()).toEqual([]);
});

test('a text-only model rejects images but accepts a document-only turn', async ({
  bed,
  expect,
}) => {
  bed.pi.configure({
    models: [{ provider: 'mock', id: 'text-only', input: ['text'] }],
    turns: [{ text: 'The hall seats 24.' }],
  });
  const { agent, session } = await createConversation(bed);
  const path = `/api/ui/sessions/${session.id}/command`;
  const savedTurns = retainedData(bed, agent.id).turns;

  const rejected = await bed.request(path, {
    method: 'POST',
    json: { type: 'prompt', message: '', attachments: [{ name: 'map.png', data: png }] },
  });

  expect(rejected.status).toBe(422);
  expect(await rejected.json()).toMatchObject({
    error: expect.stringContaining('does not support images'),
  });
  expect((await snapshot(bed, session.id)).view.queued_turns).toEqual([]);
  expect(retainedData(bed, agent.id).turns).toEqual(savedTurns);
  expect(promptsFor(bed, session.id)).toEqual([]);

  const accepted = await bed.request(path, {
    method: 'POST',
    json: {
      type: 'prompt',
      message: '',
      attachments: [
        { name: 'capacity.txt', data: Buffer.from('The hall seats 24.').toString('base64') },
      ],
    },
  });

  expect(accepted.status, await accepted.text()).toBe(204);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.messages).toHaveLength(2);
  const prompts = promptsFor(bed, session.id);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]?.message).toContain('Attachment: capacity.txt');
  expect(prompts[0]?.message).toContain('{"name":"capacity.txt","text":"The hall seats 24."}');
  expect(prompts[0]?.images).toBeUndefined();
});

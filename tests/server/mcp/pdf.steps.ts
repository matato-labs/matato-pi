import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { PDF } from '@libpdf/core';

import type { JsonObject } from '../../../src/domain/sessions/index.ts';
import { callLocal } from './localFixture.ts';

interface PdfWorld {
  cwd: string;
  pdf: (name: string, args: JsonObject, signal?: AbortSignal) => Promise<string>;
  original: Buffer;
  encrypted: string;
}

Given('a private MCP PDF workspace', async function (this: PdfWorld) {
  if (process.platform !== 'linux') return 'skipped';
  this.cwd = await mkdtemp(join(tmpdir(), 'mcp-pdf-'));
  this.pdf = (name, args, signal) => callLocal(this.cwd, 'pdf_' + name, args, signal);
});

After({ tags: '@localPdf' }, async function (this: PdfWorld) {
  if (this.cwd) await rm(this.cwd, { recursive: true, force: true });
});

Given('a two-page source PDF', async function (this: PdfWorld) {
  const { cwd, pdf } = this;
  await pdf('create', { output: 'source.pdf', textPages: ['First page', 'Second page'] });
  this.original = await readFile(join(cwd, 'source.pdf'));
});

When(
  'the bot splits, merges, rotates and watermarks selected pages',
  { timeout: 30000 },
  async function (this: PdfWorld) {
    const { pdf } = this;
    await pdf('split', {
      input: '@source.pdf',
      output: 'split.pdf',
      pages: { first: 2, last: 2 },
    });
    await pdf('merge', { inputs: ['split.pdf', 'source.pdf'], output: 'merged.pdf' });
    await pdf('rotate', {
      input: 'merged.pdf',
      output: 'rotated.pdf',
      degrees: 90,
      pages: { first: 2, last: 2 },
    });
    await pdf('watermark', {
      input: 'rotated.pdf',
      output: 'marked.pdf',
      text: 'DRAFT\r\nCOPY',
      pages: { first: 3, last: 3 },
    });
  },
);

Then('the resulting PDF contains the selected text and rotations', async function (this: PdfWorld) {
  const { cwd, pdf } = this;
  const text = await pdf('text', { input: 'marked.pdf' });
  assert.match(
    text,
    /Page 1:\nSecond page\n\nPage 2:\nFirst page\n\nPage 3:\nSecond page\s+DRAFT\nCOPY/,
  );
  const marked = await PDF.load(await readFile(join(cwd, 'marked.pdf')));
  assert.deepEqual(
    marked.getPages().map((page) => page.rotation),
    [0, 90, 0],
  );
});

Then(
  'invalid ranges and overwrites leave the original PDF intact',
  async function (this: PdfWorld) {
    const { cwd, pdf, original } = this;
    await assert.rejects(
      pdf('split', { input: 'source.pdf', output: 'invalid.pdf', pages: { first: 2, last: 1 } }),
      /range.*ordered/i,
    );
    await assert.rejects(
      pdf('rotate', { input: 'source.pdf', output: 'source.pdf', degrees: 90 }),
      /output already exists/i,
    );
    assert.deepEqual(await readFile(join(cwd, 'source.pdf')), original);
    assert.deepEqual((await readdir(cwd)).sort(), [
      'marked.pdf',
      'merged.pdf',
      'rotated.pdf',
      'source.pdf',
      'split.pdf',
    ]);
  },
);

Given('PDF documents that exceed the byte and line limits', async function (this: PdfWorld) {
  const { cwd } = this;
  for (const [name, pages, rows, label] of [
    ['report.pdf', 33, 20, 'a'.repeat(50)],
    ['rows.pdf', 50, 22, 'Row'],
  ] as const) {
    const report = PDF.create();
    const text = Array<string>(rows).fill(label).join('\n');
    Array.from({ length: pages }, () => report.addPage().drawText(text, { x: 48, y: 750 }));
    await writeFile(join(cwd, name), await report.save());
  }
});

Then('extracted PDF text includes a warning within both limits', async function (this: PdfWorld) {
  const { pdf } = this;
  for (const input of ['report.pdf', 'rows.pdf']) {
    const text = await pdf('text', { input });
    assert.match(text, /Truncated.*narrower range/);
    assert.ok(Buffer.byteLength(text) <= 32 * 1024);
    assert.ok(text.split('\n').length <= 1000);
  }
});

const password = "Synthetic $'password";
const wrong = 'Invalid password';
Given('a PDF and two private password files', async function (this: PdfWorld) {
  const { cwd, pdf } = this;
  await writeFile(join(cwd, 'password'), `${password}\n`, { mode: 0o600 });
  await writeFile(join(cwd, 'wrong'), wrong, { mode: 0o600 });
  await pdf('create', { output: 'source.pdf', textPages: ['Protected\r\ncontent'] });
});

When('the bot encrypts a PDF copy', async function (this: PdfWorld) {
  this.encrypted = await this.pdf('encrypt', {
    input: 'source.pdf',
    output: 'locked.pdf',
    passwordFile: 'password',
  });
});

Then(
  'reading without a password or with a wrong password fails privately',
  async function (this: PdfWorld) {
    const { cwd, pdf, encrypted } = this;
    assert(!encrypted.includes(password));
    await assert.rejects(pdf('text', { input: 'locked.pdf' }), /encrypted/i);
    await assert.rejects(
      pdf('decrypt', { input: 'locked.pdf', output: 'unlocked.pdf', passwordFile: 'wrong' }),
      (error: Error) => {
        assert.match(error.message, /incorrect PDF password/i);
        assert(!error.message.includes(wrong));
        return true;
      },
    );
    await assert.rejects(readFile(join(cwd, 'unlocked.pdf')), { code: 'ENOENT' });
  },
);

Then(
  'the correct password unlocks a new readable PDF without revealing the password',
  async function (this: PdfWorld) {
    const { pdf } = this;
    const decrypted = await pdf('decrypt', {
      input: 'locked.pdf',
      output: 'unlocked.pdf',
      passwordFile: 'password',
    });
    assert(!decrypted.includes(password));
    assert.match(await pdf('text', { input: 'unlocked.pdf' }), /Protected\ncontent/);
  },
);

Given('a PDF form with text and checkbox fields', async function (this: PdfWorld) {
  const { cwd } = this;
  const document = PDF.create();
  const page = document.addPage();
  const form = document.getOrCreateForm();
  await page.drawField(form.createTextField('customer'), { x: 50, y: 100, width: 200, height: 25 });
  await page.drawField(form.createCheckbox('approved'), { x: 50, y: 50, width: 20, height: 20 });
  await writeFile(join(cwd, 'form.pdf'), await document.save());
});

When('the bot fills the PDF form', async function (this: PdfWorld) {
  const { pdf } = this;
  await pdf('fill', {
    input: 'form.pdf',
    output: 'filled.pdf',
    fields: [
      { name: 'customer', value: 'Ada' },
      { name: 'approved', value: true },
    ],
  });
});

Then('the PDF contains the customer and approval', async function (this: PdfWorld) {
  const { cwd } = this;
  const filled = (await PDF.load(await readFile(join(cwd, 'filled.pdf')))).getForm();
  assert.equal(filled?.getTextField('customer')?.getValue(), 'Ada');
  assert.equal(filled?.getCheckbox('approved')?.isChecked(), true);
});

When('the bot clears the PDF form', async function (this: PdfWorld) {
  const { pdf } = this;
  await pdf('fill', {
    input: 'filled.pdf',
    output: 'cleared.pdf',
    fields: [
      { name: 'customer', value: '' },
      { name: 'approved', value: false },
    ],
  });
});

Then('the PDF fields are empty', async function (this: PdfWorld) {
  const { cwd } = this;
  const cleared = (await PDF.load(await readFile(join(cwd, 'cleared.pdf')))).getForm();
  assert.equal(cleared?.getTextField('customer')?.getValue(), '');
  assert.equal(cleared?.getCheckbox('approved')?.isChecked(), false);
});

Given('a symlink to a PDF workspace directory', async function (this: PdfWorld) {
  const { cwd } = this;
  await mkdir(join(cwd, 'safe'));
  await symlink(join(cwd, 'safe'), join(cwd, 'alias'));
});

When(
  'the bot tries traversal, symlinks and a cancelled PDF write',
  async function (this: PdfWorld) {
    const { pdf } = this;
    const create = { textPages: ['New PDF'] };
    await assert.rejects(
      pdf('create', { ...create, output: '../escape.pdf' }),
      /workspace.*traversal/i,
    );
    await assert.rejects(
      pdf('create', { ...create, output: 'alias/escape.pdf' }),
      /without symlinks/i,
    );
    await assert.rejects(pdf('text', { input: 'alias/input.pdf' }), /without symlinks/i);
    await assert.rejects(
      pdf('create', { ...create, output: 'cancelled.pdf' }, AbortSignal.abort()),
      { name: 'AbortError' },
    );
  },
);

Then('no PDF output is published', async function (this: PdfWorld) {
  const { cwd } = this;
  assert.deepEqual(await readdir(join(cwd, 'safe')), []);
  await assert.rejects(readFile(join(cwd, 'cancelled.pdf')), { code: 'ENOENT' });
});

import { existsSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { createMediaStore } from '../src/channel/ingress/mediaStore.js';
import { apiFixture } from './apiFixture.js';

const suffix = '.delete-00000000-0000-0000-0000-000000000000';

test.each(['outside', 'symlink', 'ancestor-symlink'])(
  'recovery rejects %s transcript journal paths without deleting the target',
  async (kind) => {
    const f = await apiFixture();
    const target = join(f.root, 'private.jsonl');
    let original = join(f.root, 'history', 'transcript.jsonl');

    writeFileSync(target, 'must survive');
    if (kind === 'outside') {
      original = join(f.root, 'outside.jsonl');
      writeFileSync(`${original}${suffix}`, 'must also survive');
    } else if (kind === 'symlink') {
      symlinkSync(target, `${original}${suffix}`);
    } else {
      const alias = join(f.root, 'historyAlias');

      symlinkSync(join(f.root, 'history'), alias);
      original = join(alias, 'transcript.jsonl');
      writeFileSync(`${original}${suffix}`, 'must also survive');
    }
    f.database.sqlite
      .prepare(`INSERT INTO agent_deletion_files
      (original, staged, agent_id, source) VALUES (?, ?, 99999, 'general')`)
      .run(original, `${original}${suffix}`);

    expect(() => f.deletionRepository.recover()).toThrow(/Invalid/);
    expect(readFileSync(target, 'utf8')).toBe('must survive');
    expect(existsSync(`${original}${suffix}`)).toBe(true);
    expect(f.database.sqlite.prepare('SELECT * FROM agent_deletion_files').all()).toHaveLength(1);
  },
);

test('recovery rejects arbitrary media paths and does not follow a media symlink', async () => {
  const f = await apiFixture();
  const target = join(f.root, 'private');

  writeFileSync(target, 'must survive');
  f.database.sqlite
    .prepare(`INSERT INTO agent_deletion_files
    (original, staged, agent_id, source) VALUES (?, ?, 99999, 'media')`)
    .run(target, target);
  expect(() => f.deletionRepository.recover()).toThrow('Invalid media path');
  expect(readFileSync(target, 'utf8')).toBe('must survive');
  f.database.sqlite.prepare('DELETE FROM agent_deletion_files').run();
  const files = createMediaStore(join(f.root, 'media'));
  const artifact = files.admit(Buffer.from('original'), () => {});
  const path = files.localPath(artifact.id);

  unlinkSync(path);
  symlinkSync(target, path);
  f.database.sqlite
    .prepare(`INSERT INTO agent_deletion_files
    (original, staged, agent_id, source) VALUES (?, ?, 99999, 'media')`)
    .run(path, path);
  expect(f.deletionRepository.recover()).toBe(1);
  expect(existsSync(path)).toBe(false);
  expect(readFileSync(target, 'utf8')).toBe('must survive');
});

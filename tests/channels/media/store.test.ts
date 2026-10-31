import {
  chmodSync,
  closeSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { createMediaStore } from '../../../src/channel/ingress/mediaStore.ts';
import { temporaryRoot } from './fixtures.ts';

it('durably registers before private bytes exist, and uses exact legacy descriptor fields', () => {
  const root = temporaryRoot();
  const store = createMediaStore(root);
  const artifact = store.admit(Buffer.from('GIF89a-test'), (id) => {
    expect(readdirSync(root)).toEqual([]);
    expect(id).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  expect(artifact).toEqual({
    id: artifact.id,
    size: 11,
    content_type: 'image/gif',
    filename: `${artifact.id}.gif`,
  });
  expect(store.read(artifact.id).data.toString()).toBe('GIF89a-test');
  expect(lstatSync(root).mode & 0o777).toBe(0o700);
  expect(lstatSync(store.localPath(artifact.id)).mode & 0o777).toBe(0o600);

  store.delete(artifact.id);
  store.delete(artifact.id);

  expect(readdirSync(root)).toEqual([]);
});

it('creates no file when ownership registration is rejected', () => {
  const root = temporaryRoot();
  const store = createMediaStore(root);

  expect(() =>
    store.admit(Buffer.from('private'), () => {
      throw new Error('rejected');
    }),
  ).toThrow('rejected');
  expect(readdirSync(root)).toEqual([]);
});

it('rejects traversal, symlink files/root/ancestors and never deletes outside its root', () => {
  const parent = temporaryRoot();
  const root = join(parent, 'store');
  const store = createMediaStore(root);
  const foreign = join(parent, 'foreign');

  writeFileSync(foreign, 'secret');

  expect(() => store.read('../../foreign')).toThrow('invalid_artifact');
  expect(() => store.delete('../../foreign')).toThrow('invalid_artifact');

  const artifact = store.admit(Buffer.from('owned'), () => {});

  rmSync(join(root, artifact.id));
  symlinkSync(foreign, join(root, artifact.id));

  expect(() => store.read(artifact.id)).toThrow();
  expect(() => store.localPath(artifact.id)).toThrow();
  expect(() => store.admit(Buffer.from('another'), () => {})).toThrow('unsafe_media_store');

  store.delete(artifact.id);

  expect(readFileSync(foreign, 'utf8')).toBe('secret');

  rmSync(root, { recursive: true });
  symlinkSync(parent, root);

  expect(() => store.admit(Buffer.from('bad'), () => {})).toThrow('unsafe_media_root');
  expect(() => createMediaStore(join(root, 'child')).admit(Buffer.from('bad'), () => {})).toThrow(
    'unsafe_media_root',
  );
});

it('caps per-file bytes, retained byte usage and file count', () => {
  const root = temporaryRoot();
  const store = createMediaStore(root);

  expect(() => store.admit(Buffer.alloc(0), () => {})).toThrow('empty_artifact');
  expect(() => store.admit(Buffer.alloc(10_000_001), () => {})).toThrow('media_too_large');

  const quota = join(root, 'quota');
  const fd = openSync(quota, 'wx');

  ftruncateSync(fd, 100_000_000);
  closeSync(fd);

  expect(() => store.admit(Buffer.from('another'), () => {})).toThrow('storage_quota');

  rmSync(quota);

  for (let index = 0; index < 1000; index += 1) writeFileSync(join(root, String(index)), 'x');

  expect(() => store.admit(Buffer.from('another'), () => {})).toThrow('storage_quota');
});

it('restores the private root mode without trusting filenames', () => {
  const root = temporaryRoot();

  chmodSync(root, 0o755);

  const store = createMediaStore(root);

  store.admit(Buffer.from('data'), () => {});

  expect(lstatSync(root).mode & 0o777).toBe(0o700);

  mkdirSync(join(root, 'unexpected'));

  expect(() => store.admit(Buffer.from('data'), () => {})).toThrow('unsafe_media_store');
});

import { randomBytes } from 'node:crypto';

import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';

import { dirname, join, resolve } from 'node:path';

import { MediaError, mediaLimits } from './mediaTypes.ts';

import type { MediaArtifact, MediaFiles } from './mediaTypes.ts';

function classify(data: Uint8Array): { mime: string; extension: string } {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);

  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { mime: 'image/png', extension: '.png' };
  }
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) {
    return { mime: 'image/jpeg', extension: '.jpg' };
  }
  if (bytes.subarray(0, 4).toString() === 'GIF8') {
    return { mime: 'image/gif', extension: '.gif' };
  }
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') {
    return { mime: 'image/webp', extension: '.webp' };
  }

  return { mime: 'application/octet-stream', extension: '.bin' };
}

function describe(id: string, data: Uint8Array): MediaArtifact {
  const { mime, extension } = classify(data);

  return { id, size: data.byteLength, content_type: mime, filename: id + extension };
}

function validId(id: string): void {
  if (!/^[A-Za-z0-9_-]{32}$/.test(id)) throw new MediaError('invalid_artifact');
}

function readBounded(file: number, expectedSize: number): Buffer {
  const buffer = Buffer.allocUnsafe(expectedSize + 1);
  let size = 0;

  for (;;) {
    const count = readSync(file, buffer, size, buffer.byteLength - size, null);

    if (!count) break;
    size += count;
    if (size > expectedSize) throw new MediaError('invalid_artifact');
  }

  return buffer.subarray(0, size);
}

function prepareRoot(root: string): void {
  let ancestor = root;

  while (!lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = dirname(ancestor);
  if (realpathSync(ancestor) !== ancestor) throw new MediaError('unsafe_media_root');
  mkdirSync(root, { recursive: true, mode: 0o700 });

  const stat = lstatSync(root);

  if (
    !stat.isDirectory() ||
    realpathSync(root) !== root ||
    (process.getuid && stat.uid !== process.getuid())
  ) {
    throw new MediaError('unsafe_media_root');
  }
  chmodSync(root, 0o700);
}

function checkQuota(root: string, size: number): void {
  let bytes = 0;
  let count = 0;

  for (const entry of readdirSync(root)) {
    const stat = lstatSync(join(root, entry));

    if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) {
      throw new MediaError('unsafe_media_store');
    }
    bytes += stat.size;
    count += 1;
  }

  if (bytes + size > mediaLimits.storeBytes || count >= mediaLimits.storeCount) {
    throw new MediaError('storage_quota');
  }
}

function remove(root: string, id: string): void {
  validId(id);
  prepareRoot(root);

  const path = join(root, id);

  // lstat sees dangling symlinks too; unlink never traverses them.
  if (!lstatSync(path, { throwIfNoEntry: false })) return;
  unlinkSync(path);
}

/**
 * Creates synchronous private artifact storage for one backend owner.
 * Bounded operations serialize quota checks and exclusive writes; do not share the root across owners.
 * @param directory - Backend-owned root without symlink ancestors.
 * @returns Validated artifact admission, read, path and deletion operations.
 */
export function createMediaStore(directory: string): MediaFiles {
  const root = resolve(directory);

  /**
   * Reads a bounded private artifact without following symlinks or accepting hardlinks.
   * @param id - Opaque artifact identity.
   * @returns Bytes and a descriptor classified from those bytes.
   * @throws {Error} If identity, root, ownership or file validation fails.
   */
  function read(id: string): { data: Buffer; artifact: MediaArtifact } {
    validId(id);
    prepareRoot(root);

    const file = openSync(
      join(root, id),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );

    try {
      const stat = fstatSync(file);

      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > mediaLimits.bytes ||
        (process.getuid && stat.uid !== process.getuid())
      ) {
        throw new MediaError('invalid_artifact');
      }

      const data = readBounded(file, stat.size);

      return { data, artifact: describe(id, data) };
    } finally {
      closeSync(file);
    }
  }

  return {
    /**
     * Writes one quota-checked private artifact after durable candidate registration.
     * @param data - Nonempty bytes within the attachment limit.
     * @param register - Persists the candidate ID before file creation.
     * @returns Sniffed descriptor with an opaque file identity.
     * @throws {Error} If validation, registration, quota checks or writing fails.
     */
    admit(data, register) {
      if (!data.byteLength) throw new MediaError('empty_artifact');
      if (data.byteLength > mediaLimits.bytes) throw new MediaError('media_too_large');
      prepareRoot(root);
      checkQuota(root, data.byteLength);

      const id = randomBytes(24).toString('base64url');
      const path = join(root, id);

      register(id);
      // Registration may reenter storage; recheck before the exclusive write.
      prepareRoot(root);
      checkQuota(root, data.byteLength);

      const file = openSync(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );

      try {
        writeFileSync(file, data);
      } catch {
        closeSync(file);
        remove(root, id);
        throw new MediaError('artifact_write_failed');
      }

      closeSync(file);

      return describe(id, data);
    },
    read,
    /**
     * Validates the artifact before exposing its private path.
     * @param id - Opaque artifact identity.
     * @returns Absolute artifact path.
     * @throws {Error} If the artifact cannot be safely read.
     */
    localPath(id) {
      read(id);

      return join(root, id);
    },
    /**
     * Removes an opaque artifact without following links; a missing file is allowed.
     * @param id - Opaque artifact identity.
     * @throws {Error} If identity, root safety or deletion fails.
     */
    delete: (id) => remove(root, id),
  };
}

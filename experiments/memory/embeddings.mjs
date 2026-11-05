import { mkdir, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

export const modelId = 'Xenova/all-MiniLM-L6-v2';
export const cacheDirectory = fileURLToPath(new URL('./.cache/', import.meta.url));

export async function directoryBytes(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  let bytes = 0;

  for (const entry of entries) {
    const path = join(directory, entry.name);
    bytes += entry.isDirectory() ? await directoryBytes(path) : (await stat(path)).size;
  }

  return bytes;
}

export async function loadEmbedder() {
  const start = performance.now();
  const { env, pipeline } = await import('@huggingface/transformers');
  await mkdir(cacheDirectory, { recursive: true });
  env.cacheDir = cacheDirectory;
  env.allowLocalModels = true;
  // Only initialization can download public model assets. Fixture text never goes over the network.
  env.allowRemoteModels = process.env.MEMORY_OFFLINE !== '1';
  const extractor = await pipeline('feature-extraction', modelId, {
    dtype: 'q8', device: 'cpu', local_files_only: process.env.MEMORY_OFFLINE === '1',
  });
  env.allowRemoteModels = false;

  async function embed(texts) {
    const output = await extractor(texts, { pooling: 'mean', normalize: true });
    return output.tolist();
  }

  return {
    embed,
    dispose: () => extractor.dispose(),
    initializationMs: performance.now() - start,
    model: modelId,
    dtype: 'q8',
    cacheBytes: await directoryBytes(cacheDirectory),
  };
}

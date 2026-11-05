import { createInterface } from 'node:readline';
import { loadEmbedder } from '../embeddings.mjs';

process.env.MEMORY_OFFLINE = '1';
const embedder = await loadEmbedder();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });

try {
  for await (const line of lines) {
    const { id, texts } = JSON.parse(line);
    try {
      const vectors = await embedder.embed(texts);
      process.stdout.write(`${JSON.stringify({ id, vectors })}\n`);
    } catch {
      process.stdout.write(`${JSON.stringify({ id, error: 'Local memory embedding failed' })}\n`);
    }
  }
} finally {
  await embedder.dispose();
}

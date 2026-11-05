import { createRequire } from 'node:module';
import { loadEmbedder } from '../embeddings.mjs';
import { nodeEmbedder } from './embedBridge.mjs';

const require = createRequire(import.meta.url);

// Installed standalone Pi uses Bun, which does not provide node:sqlite.
export const DatabaseSync = process.versions.bun ? require('bun:sqlite').Database : require('node:sqlite').DatabaseSync;

const stopWords = new Set('a an the is are was my i me for of to in on at do does should which what how it with and or'.split(' '));

function portableTerms(text) {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(term => !stopWords.has(term)))];
}

function portableCosine(left, right) {
  if (left.length !== right.length || left.length === 0) throw new Error('Invalid vector dimensions');
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] ** 2;
    rightNorm += right[index] ** 2;
  }
  return leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
}

// shortcut: retrieval.mjs imports node:sqlite eagerly; remove these exact fallback copies when standalone Pi supports it.
const math = process.versions.bun ? { terms: portableTerms, cosine: portableCosine } : require('../retrieval.mjs');
export const { terms, cosine } = math;

export async function loadRuntimeEmbedder() {
  return process.versions.bun ? nodeEmbedder() : loadEmbedder();
}

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { message, type McpContext } from './types.ts';

async function preview(text: string) {
  const bytes = Buffer.from(text);
  if (bytes.length <= 16_000) return text;

  const directory = await mkdtemp(join(tmpdir(), 'pi-channel-'));
  const path = join(directory, 'response.txt');
  await writeFile(path, bytes.subarray(0, 2_000_000), { mode: 0o600 });

  const notice = bytes.length > 2_000_000 ? ' File capped at 2000000 bytes.' : '';
  return `${bytes.toString('utf8', 0, 16_000)}\n[Truncated at 16000 bytes. Read redacted response: ${path}.${notice}]`;
}

export async function apiResult(ctx: McpContext, method: string, path: string, body?: object) {
  const response = await ctx.request(method, path, body);
  if (response.status === 204) return message('Deleted.');

  const text = ctx.redact(await response.text());
  if (!response.ok)
    return message(`HTTP ${response.status}: ${text.slice(0, 16_000)}. No retry was made.`, true);

  if (/^internal\/(channel-|message-)/.test(path)) return message(await preview(text));
  if (/^internal\/(agents|threads|bot-messages)/.test(path) && Buffer.byteLength(text) > 16_000)
    return message(
      `${Buffer.from(text).toString('utf8', 0, 16_000)}\n[Response truncated at 16000 bytes.]`,
    );

  return message(text);
}

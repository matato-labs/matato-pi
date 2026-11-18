import { chmod, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

import { createConnection } from '@playwright/mcp';
import type { BrowserContext, Page } from 'playwright';

import type { JsonValue } from '../domain/sessions/index.ts';
import { restrictedTools, validateCall } from './mcpPolicy.ts';
import { createMcpTransport, type McpConnection } from './mcpTransport.ts';

export type RestrictedMcp = {
  list(): Promise<JsonValue>;
  call(name: string, args?: JsonValue): Promise<JsonValue>;
  detach(): Promise<void>;
  close(): Promise<void>;
};

async function prepareOutput(outputDir: string): Promise<void> {
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const stat = await lstat(outputDir);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (await realpath(outputDir)) !== resolve(outputDir) ||
    (await readdir(outputDir)).length
  )
    throw new Error('Browser output must be an empty owned directory');
  await chmod(outputDir, 0o500);
}

function observeMcp(context: BrowserContext, fail: () => void): () => void {
  const pages = new Map<Page, () => void>();
  function observe(page: Page): void {
    const closed = () => {
      pages.delete(page);
    };
    pages.set(page, closed);
    // Modal races can retain MCP actions; never treat their response as a safe drain.
    page.on('dialog', fail);
    page.on('filechooser', fail);
    page.on('download', fail);
    page.on('crash', fail);
    page.once('close', closed);
  }
  context.pages().forEach(observe);
  context.on('page', observe);
  context.on('close', fail);
  return () => {
    context.off('page', observe);
    context.off('close', fail);
    for (const [page, closed] of pages) {
      page.off('dialog', fail);
      page.off('filechooser', fail);
      page.off('download', fail);
      page.off('crash', fail);
      page.off('close', closed);
    }
    pages.clear();
  };
}

// Trusted adapter only. Expose list/call to bots exclusively through BrowserAdmission.run,
// including discovery. No raw connection, transport, context or refresh capability escapes.
// MCP has no public no-log option. An empty read-only output directory denies its
// passive log writes. Automatic snapshots are disabled; explicit reads stay in memory.
export async function createRestrictedMcp(
  context: BrowserContext,
  outputDir: string,
): Promise<RestrictedMcp> {
  await prepareOutput(outputDir);
  let selectedPage = context.pages()[0];
  const connection: McpConnection = await createConnection(
    {
      webmcp: false,
      ignoreRoots: true,
      saveSession: false,
      codegen: 'none',
      snapshot: { mode: 'none' },
      outputDir,
      capabilities: ['core', 'core-navigation', 'core-input', 'core-tabs'],
      timeouts: { action: 3000, navigation: 7000, settle: 0, idle: 0 },
    },
    async () => context,
  );
  const rpc = createMcpTransport(connection);
  const unobserve = observeMcp(context, rpc.fail);

  async function detach(): Promise<void> {
    // This supported owner-only tool acknowledges backend.dispose(), unlike SDK close().
    // With a supplied context it removes MCP observers, not the owned browser context.
    const result = await rpc.request('tools/call', { name: 'browser_close', arguments: {} });
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.isError)
      throw new Error('Browser bot detach unconfirmed');
    await close(false);
  }

  async function close(acknowledge = true): Promise<void> {
    if (acknowledge) {
      try {
        await detach();
        return;
      } catch {
        // Cleanup still closes the transport; only detach() is a confirmed handoff boundary.
      }
    }
    rpc.fail();
    unobserve();
    await rpc.close();
  }

  try {
    await rpc.connect();
    await rpc.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'matato-restricted-browser', version: '1' },
    });
    rpc.initialized();
  } catch (error) {
    await close();
    throw error;
  }

  function confirmToolResult(result: JsonValue): void {
    if (
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      !Array.isArray(result.content) ||
      result.isError
    ) {
      rpc.fail();
      throw new Error('Uncertain browser tool failure; no replay');
    }
    rpc.assertReady();
  }

  return {
    async list() {
      rpc.assertReady();
      return restrictedTools();
    },
    async call(name, args = {}) {
      rpc.assertReady();
      const input = validateCall(name, args);
      if (name === 'browser_take_screenshot') {
        const page = selectedPage && !selectedPage.isClosed() ? selectedPage : context.pages()[0];
        if (!page) throw new Error('Browser target ended');
        const data = await page.screenshot({ type: 'jpeg', quality: 60, timeout: 3000 });
        rpc.assertReady();
        return {
          content: [{ type: 'image', data: data.toString('base64'), mimeType: 'image/jpeg' }],
        };
      }
      const result = await rpc.request('tools/call', { name, arguments: input });
      confirmToolResult(result);
      if (name === 'browser_tabs' && input.action === 'select')
        selectedPage = context.pages()[input.index as number];
      if (name === 'browser_navigate')
        return rpc.request('tools/call', { name: 'browser_snapshot', arguments: {} });
      return result;
    },
    detach,
    close,
  };
}

import { chmod, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

import { createConnection } from '@playwright/mcp';
import type { BrowserContext, Page } from 'playwright';

import type { JsonValue } from '../domain/sessions/index.ts';
import { restrictedTools, validateCall } from './mcpPolicy.ts';
import { createMcpTransport, type McpConnection } from './mcpTransport.ts';

export type RestrictedMcp = {
  selectedPage(): Page | undefined;
  list(): Promise<JsonValue>;
  call(name: string, args?: JsonValue): Promise<JsonValue>;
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

function observeMcp(
  context: BrowserContext,
  fail: () => void,
  failPending: () => void,
  selectFallback: (page: Page, fallback: Page | undefined) => void,
): () => void {
  const pages = new Map<Page, () => void>();
  function observe(page: Page): void {
    const closed = () => {
      const index = [...pages.keys()].indexOf(page);
      pages.delete(page);
      selectFallback(page, [...pages.keys()][Math.min(index, pages.size - 1)]);
    };
    pages.set(page, closed);
    // Modal races can retain MCP actions; never treat their response as a safe drain.
    page.on('dialog', failPending);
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
      page.off('dialog', failPending);
      page.off('filechooser', fail);
      page.off('download', fail);
      page.off('crash', fail);
      page.off('close', closed);
    }
    pages.clear();
  };
}

// Trusted adapter only. Expose restricted list/call, not the raw connection or context.
// MCP has no public no-log option. An empty read-only output directory denies its
// passive log writes. Automatic snapshots are disabled; explicit reads stay in memory.
export async function createRestrictedMcp(
  context: BrowserContext,
  outputDir: string,
): Promise<RestrictedMcp> {
  await prepareOutput(outputDir);
  let selectedPage: Page | undefined = context.pages()[0];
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
  const unobserve = observeMcp(context, rpc.fail, rpc.failPending, (page, fallback) => {
    if (page === selectedPage) selectedPage = fallback;
  });

  async function disposeMcp(): Promise<void> {
    // This supported owner-only tool acknowledges backend.dispose(), unlike SDK close().
    // With a supplied context it removes MCP observers, not the owned browser context.
    const result = await rpc.request('tools/call', { name: 'browser_close', arguments: {} });
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.isError)
      throw new Error('Browser tool disposal unconfirmed');
    await close(false);
  }

  async function close(acknowledge = true): Promise<void> {
    if (acknowledge) {
      try {
        await disposeMcp();
        return;
      } catch {
        // Close the transport even if the MCP disposal request fails.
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
    confirmToolResult(
      await rpc.request('tools/call', { name: 'browser_tabs', arguments: { action: 'list' } }),
    );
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

  function updateTabSelection(action: JsonValue | undefined, index: JsonValue | undefined) {
    if (action === 'select') selectedPage = context.pages()[index as number];
    if (action === 'new') selectedPage = context.pages().at(-1);
  }

  return {
    selectedPage: () => selectedPage ?? context.pages()[0],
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
      if (name === 'browser_tabs') updateTabSelection(input.action, input.index);
      selectedPage ??= context.pages()[0];
      if (name === 'browser_navigate')
        return rpc.request('tools/call', { name: 'browser_snapshot', arguments: {} });
      return result;
    },
    close,
  };
}

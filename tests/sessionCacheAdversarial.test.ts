import { existsSync } from 'node:fs';

import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  createSessionCacheWriter,
  readSessionCache,
  writeSessionCache,
} from '../src/ui/hooks/sessionCache.ts';

declare global {
  interface Window {
    adversarialCache: {
      readSessionCache: typeof readSessionCache;
      writeSessionCache: typeof writeSessionCache;
      createSessionCacheWriter: typeof createSessionCacheWriter;
    };
  }
}

const executablePath = [chromium.executablePath(), '/usr/bin/chromium'].find(existsSync);

let browser: Browser;
let context: BrowserContext;
let page: Page;
let bundle: string;

// Real IndexedDB is necessary for transaction ordering and equal-index-key eviction.
describe.skipIf(!executablePath)('session cache adversarial IndexedDB integration', () => {
  beforeAll(async () => {
    const built = await build({
      stdin: {
        contents: `import * as cache from './src/ui/hooks/sessionCache.ts'; window.adversarialCache = cache;`,
        resolveDir: process.cwd(),
      },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
    });
    bundle = built.outputFiles[0]!.text;
    browser = await chromium.launch({ executablePath, headless: true });
  });

  beforeEach(async () => {
    context = await browser.newContext();
    await context.route('http://cache.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Cache test</title>' }),
    );
    page = await context.newPage();
    await page.goto('http://cache.test/');
    await page.addScriptTag({ content: bundle });
  });

  afterEach(async () => context?.close());
  afterAll(async () => browser?.close());
  storageRegressions();
  writerRegressions();
});

function storageRegressions() {
  test('a sixth save remains cached when six saves share a timestamp', async () => {
    const restored = await page.evaluate(async () => {
      Date.now = () => 100;
      const cache = window.adversarialCache;
      for (const id of ['z', 'y', 'x', 'w', 'v', 'a']) {
        await cache.writeSessionCache(id, { status: 'stopped', messages: [] });
      }

      return cache.readSessionCache('a');
    });

    expect(restored).toEqual({ status: 'stopped', messages: [] });
  });

  test('a newly saved transcript survives a backward wall-clock adjustment', async () => {
    const restored = await page.evaluate(async () => {
      const cache = window.adversarialCache;
      Date.now = () => 200;
      for (const id of ['a', 'b', 'c', 'd', 'e']) {
        await cache.writeSessionCache(id, { status: 'stopped', messages: [] });
      }
      Date.now = () => 100;
      await cache.writeSessionCache('new', { status: 'stopped', messages: [] });

      return cache.readSessionCache('new');
    });

    expect(restored).not.toBeNull();
  });

  test('an aborted replacement preserves the committed transcript and settles', async () => {
    const restored = await page.evaluate(async () => {
      const cache = window.adversarialCache;
      await cache.writeSessionCache('chat', {
        status: 'stopped',
        messages: [{ role: 'assistant', content: 'Committed' }],
      });
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args: Parameters<typeof transaction>) {
        const result = transaction.apply(this, args);
        if (args[1] === 'readwrite') queueMicrotask(() => result.abort());

        return result;
      };
      await cache.writeSessionCache('chat', {
        status: 'stopped',
        messages: [{ role: 'assistant', content: 'Aborted' }],
      });
      IDBDatabase.prototype.transaction = transaction;

      return cache.readSessionCache('chat');
    });

    expect(restored?.messages[0]?.content).toBe('Committed');
  });

  test('a simulated quota exception preserves the previous committed transcript', async () => {
    const restored = await page.evaluate(async () => {
      const cache = window.adversarialCache;
      await cache.writeSessionCache('chat', {
        status: 'stopped',
        messages: [{ role: 'assistant', content: 'Committed' }],
      });
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function () {
        throw new DOMException('Storage quota exhausted', 'QuotaExceededError');
      };
      await cache.writeSessionCache('chat', {
        status: 'stopped',
        messages: [{ role: 'assistant', content: 'Replacement' }],
      });
      IDBObjectStore.prototype.put = put;

      return cache.readSessionCache('chat');
    });

    expect(restored?.messages[0]?.content).toBe('Committed');
  });

  test('an open queued behind blocked deletion times out and closes its late connection', async () => {
    const result = await page.evaluate(async () => {
      const cache = window.adversarialCache;
      await cache.writeSessionCache('chat', { status: 'stopped', messages: [] });
      const held = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open('pi-session-cache-v1', 1);
        request.onsuccess = () => resolve(request.result);
      });
      held.onversionchange = () => {};
      const deletion = indexedDB.deleteDatabase('pi-session-cache-v1');
      await new Promise<void>((resolve) => {
        deletion.onblocked = () => resolve();
      });
      let settled = false;
      const read = cache.readSessionCache('chat').then((value) => {
        settled = true;

        return value;
      });
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const pendingWhileBlocked = !settled;
      let closes = 0;
      const close = IDBDatabase.prototype.close;
      IDBDatabase.prototype.close = function () {
        closes++;
        close.call(this);
      };
      held.close();
      await new Promise<void>((resolve) => {
        deletion.onsuccess = () => resolve();
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      IDBDatabase.prototype.close = close;

      return { pendingWhileBlocked, restored: await read, closes };
    });

    expect(result).toEqual({ pendingWhileBlocked: false, restored: null, closes: 2 });
  });
}

function writerRegressions() {
  test('same-page clock ties preserve the later observation even when writes arrive out of order', async () => {
    const restored = await page.evaluate(async () => {
      const cache = window.adversarialCache;
      performance.now = () => 1;
      const writer = cache.createSessionCacheWriter('chat');
      writer.schedule({ status: 'stopped', messages: [{ role: 'assistant', content: 'Old' }] });
      writer.schedule({ status: 'stopped', messages: [{ role: 'assistant', content: 'New' }] });
      writer.flush();
      // An awaited write/read queues behind both writer transactions once their opens complete.
      await new Promise((resolve) => setTimeout(resolve, 50));
      const view = await cache.readSessionCache('chat');
      const observation = { observedAt: 100, observationSource: 'same-page', observationOrder: 2 };
      await cache.writeSessionCache(
        'reversed',
        { status: 'stopped', messages: [{ role: 'assistant', content: 'New' }] },
        observation,
      );
      await cache.writeSessionCache(
        'reversed',
        { status: 'stopped', messages: [{ role: 'assistant', content: 'Old' }] },
        { ...observation, observationOrder: 1 },
      );

      return [view, await cache.readSessionCache('reversed')];
    });
    expect(restored.map((view) => view?.messages[0]?.content)).toEqual(['New', 'New']);
  });

  test('a delayed older tab flush cannot replace a newer committed transcript', async () => {
    const other = await context.newPage();
    await other.goto('http://cache.test/');
    await other.addScriptTag({ content: bundle });
    await other.evaluate(() => {
      // Model a background tab with suspended timers, but a real observation clock.
      window.setTimeout = Object.assign(() => 0, window.setTimeout);
      const writer = window.adversarialCache.createSessionCacheWriter('chat');
      writer.schedule({ status: 'stopped', messages: [] });
      writer.schedule({
        status: 'stopped',
        messages: [{ role: 'assistant', content: 'Older history' }],
      });
      // Model a background tab whose debounce has not run yet.
      window.addEventListener('flush-cache', () => writer.flush(), { once: true });
    });
    await page.evaluate(() =>
      window.adversarialCache.writeSessionCache('chat', {
        status: 'stopped',
        messages: [{ role: 'assistant', content: 'Newer history' }],
      }),
    );
    await other.evaluate(() => window.dispatchEvent(new Event('flush-cache')));
    await expect
      .poll(async () =>
        page.evaluate(
          async () =>
            (await window.adversarialCache.readSessionCache('chat'))?.messages[0]?.content,
        ),
      )
      .toBe('Newer history');
    // Wait for the older write transaction too, not only the already committed newer row.
    await other.evaluate(() => window.adversarialCache.readSessionCache('chat'));
    expect(
      await page.evaluate(
        async () => (await window.adversarialCache.readSessionCache('chat'))?.messages[0]?.content,
      ),
    ).toBe('Newer history');
  });

  test('reload after the first asynchronous commit preserves the completed message', async () => {
    await page.evaluate(() => {
      window.adversarialCache.createSessionCacheWriter('chat').schedule({
        status: 'stopped',
        messages: [{ role: 'assistant', content: 'Completed before reload' }],
      });
    });
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await window.adversarialCache.readSessionCache('chat'))?.messages[0]?.content,
        ),
      )
      .toBe('Completed before reload');
    await page.reload();
    await page.addScriptTag({ content: bundle });
    const restored = await page.evaluate(() => window.adversarialCache.readSessionCache('chat'));

    expect(restored?.messages[0]?.content).toBe('Completed before reload');
  });

  test('continuous streaming persists changing completed history before updates stop', async () => {
    const duringStream = await page.evaluate(async () => {
      const cache = window.adversarialCache;
      const writer = cache.createSessionCacheWriter('chat');
      for (let index = 0; index < 8; index++) {
        writer.schedule({
          status: 'working',
          messages: [{ role: 'assistant', content: `Completed message ${index}` }],
          partial: { blocks: { 0: { type: 'text', content: `${index}` } } },
        });
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      return cache.readSessionCache('chat');
    });
    expect(duringStream?.messages[0]?.content).toMatch(/Completed message [4-7]/);
    await expect
      .poll(async () =>
        page.evaluate(
          async () =>
            (await window.adversarialCache.readSessionCache('chat'))?.messages[0]?.content,
        ),
      )
      .toBe('Completed message 7');
  });
}

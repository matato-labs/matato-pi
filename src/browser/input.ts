import type { Dialog, Page } from 'playwright';

import { isBrowserKey, type BrowserDialog, type BrowserInput } from '../shared/browser.ts';

async function boundedInput<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Uncertain browser input drain')), 5000).unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class BrowserInputs {
  private readonly pressed = new Map<Page, { keys: Set<string>; buttons: Set<'left' | 'right'> }>();
  private readonly dialogs = new Map<Page, Dialog>();
  private readonly pending = new Map<Page, Set<Promise<void>>>();
  private readonly failed = new Set<Page>();

  observe(page: Page): void {
    page.on('dialog', (dialog) => this.dialogs.set(page, dialog));
    page.on('close', () => {
      this.dialogs.delete(page);
      this.pressed.delete(page);
      this.pending.delete(page);
      this.failed.delete(page);
    });
  }

  dialog(page: Page): BrowserDialog | undefined {
    const dialog = this.dialogs.get(page);
    if (!dialog) return undefined;
    const type = dialog.type();
    if (!['alert', 'beforeunload', 'confirm', 'prompt'].includes(type)) return undefined;
    return {
      type: type as BrowserDialog['type'],
      message: dialog.message().slice(0, 1024),
      defaultValue: dialog.defaultValue().slice(0, 4096),
    };
  }

  async apply(page: Page, input: BrowserInput): Promise<void> {
    if (this.failed.has(page)) throw new Error('Uncertain browser input; no replay');
    if (input.kind === 'dialog') return boundedInput(this.perform(page, input));
    const dialogOpen = this.dialogs.has(page);
    const releasing = (input.kind === 'key' || input.kind === 'pointer') && input.action === 'up';
    if (dialogOpen && !releasing) throw new Error('Resolve the browser dialog first');
    if (!dialogOpen) await this.drain(page);
    if ((this.pending.get(page)?.size ?? 0) >= 16)
      throw new Error('Browser input capacity reached');
    let dialogShown = () => {};
    const modal = new Promise<void>((resolve) => {
      dialogShown = resolve;
    });
    page.once('dialog', dialogShown);
    const operation = this.perform(page, input);
    const pending = this.pending.get(page) ?? new Set<Promise<void>>();
    this.pending.set(page, pending);
    pending.add(operation);
    void operation.then(
      () => pending.delete(operation),
      () => {
        pending.delete(operation);
        this.failed.add(page);
      },
    );
    try {
      // Human input can open a blocking modal. Retain its completion until return/disconnect.
      await boundedInput(Promise.race([operation, dialogOpen ? Promise.resolve() : modal]));
    } finally {
      page.off('dialog', dialogShown);
    }
  }

  private async perform(page: Page, input: BrowserInput): Promise<void> {
    const held = this.pressed.get(page) ?? {
      keys: new Set<string>(),
      buttons: new Set<'left' | 'right'>(),
    };
    this.pressed.set(page, held);
    if (input.kind === 'key' && input.action === 'up' && !held.keys.has(input.key)) return;
    if (input.kind === 'pointer' && input.action === 'up' && !held.buttons.has(input.button))
      return;
    if (input.kind === 'dialog') {
      const dialog = this.dialogs.get(page);
      if (!dialog || (input.text?.length ?? 0) > 4096)
        throw new Error('Browser dialog unavailable');
      if (input.accept) await dialog.accept(input.text);
      else await dialog.dismiss();
      if (this.dialogs.get(page) === dialog) this.dialogs.delete(page);
      return;
    }
    const releasing = (input.kind === 'key' || input.kind === 'pointer') && input.action === 'up';
    if (this.dialogs.has(page) && !releasing) throw new Error('Resolve the browser dialog first');
    if (input.kind === 'pointer' || input.kind === 'scroll') {
      if (
        ![input.x, input.y].every(Number.isFinite) ||
        input.x < 0 ||
        input.x >= 1280 ||
        input.y < 0 ||
        input.y >= 720
      )
        throw new Error('Browser coordinates invalid');
      await page.mouse.move(input.x, input.y);
    }
    if (input.kind === 'pointer' && input.action !== 'move') {
      if (input.action === 'down') {
        held.buttons.add(input.button);
        await page.mouse.down({ button: input.button });
      } else {
        await page.mouse.up({ button: input.button });
        held.buttons.delete(input.button);
      }
    }
    if (input.kind === 'scroll') {
      if (
        ![input.deltaX, input.deltaY].every(
          (value) => Number.isFinite(value) && Math.abs(value) <= 1440,
        )
      )
        throw new Error('Browser scroll invalid');
      await page.mouse.wheel(input.deltaX, input.deltaY);
    }
    if (input.kind === 'key') await this.key(page, input, held.keys);
    if (input.kind === 'text') {
      if (input.text.length > 4096) throw new Error('Browser text too long');
      await page.keyboard.insertText(input.text);
    }
  }

  private async key(
    page: Page,
    input: Extract<BrowserInput, { kind: 'key' }>,
    held: Set<string>,
  ): Promise<void> {
    if (!isBrowserKey(input.key)) throw new Error('Browser key unsupported');
    if (input.action === 'down') {
      held.add(input.key);
      await page.keyboard.down(input.key);
    } else {
      await page.keyboard.up(input.key);
      held.delete(input.key);
    }
  }

  private async drain(page: Page): Promise<void> {
    await boundedInput(Promise.all(this.pending.get(page) ?? []));
    if (this.failed.has(page)) throw new Error('Uncertain browser input; no replay');
  }

  async release(page: Page): Promise<void> {
    try {
      await boundedInput(this.releasePage(page));
    } catch (error) {
      this.failed.add(page);
      throw error;
    }
  }

  private async releasePage(page: Page): Promise<void> {
    if (page.isClosed()) return;
    const dialog = this.dialogs.get(page);
    if (dialog) {
      await dialog.dismiss();
      if (this.dialogs.get(page) === dialog) this.dialogs.delete(page);
    }
    await this.drain(page);
    const held = this.pressed.get(page);
    if (!held) return;
    if (held.buttons.size) await page.mouse.move(-1, -1);
    for (const button of held.buttons) await page.mouse.up({ button });
    for (const key of held.keys) await page.keyboard.up(key);
    this.pressed.delete(page);
  }
}

import type { Dialog, Page } from 'playwright';

import {
  isBrowserKey,
  isBrowserRelease,
  type BrowserDialog,
  type BrowserInput,
} from '../shared/browser.ts';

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

type HeldInput = { keys: Set<string>; buttons: Set<'left' | 'right'> };

type PointerInput = Extract<BrowserInput, { kind: 'pointer' }>;
type ScrollInput = Extract<BrowserInput, { kind: 'scroll' }>;

function isUnheldRelease(input: BrowserInput, held: HeldInput): boolean {
  if (!isBrowserRelease(input)) return false;
  if (input.kind === 'key') return !held.keys.has(input.key);
  return input.kind === 'pointer' && !held.buttons.has(input.button);
}

function validateCoordinates({ x, y }: PointerInput | ScrollInput): void {
  if (![x, y].every(Number.isFinite) || x < 0 || x >= 720 || y < 0 || y >= 1280)
    throw new Error('Browser coordinates invalid');
}

export class BrowserInputs {
  private readonly pressed = new Map<Page, HeldInput>();
  private readonly dialogs = new Map<Page, { id: number; dialog: Dialog }>();
  private dialogSequence = 0;
  private readonly pending = new Map<Page, Set<Promise<void>>>();
  private readonly failed = new Set<Page>();

  observe(page: Page): void {
    page.on('dialog', (dialog) => this.dialogs.set(page, { id: ++this.dialogSequence, dialog }));
    page.on('close', () => {
      this.dialogs.delete(page);
      this.pressed.delete(page);
      this.pending.delete(page);
      this.failed.delete(page);
    });
  }

  dialog(page: Page): BrowserDialog | undefined {
    const entry = this.dialogs.get(page);
    if (!entry) return undefined;
    const { id, dialog } = entry;
    const type = dialog.type();
    if (!['alert', 'beforeunload', 'confirm', 'prompt'].includes(type)) return undefined;
    return {
      id,
      type: type as BrowserDialog['type'],
      message: dialog.message().slice(0, 1024),
      defaultValue: dialog.defaultValue().slice(0, 4096),
    };
  }

  async apply(page: Page, input: BrowserInput): Promise<void> {
    if (this.failed.has(page)) throw new Error('Uncertain browser input; no replay');
    if (input.kind === 'dialog') return boundedInput(this.perform(page, input));
    const dialogOpen = this.dialogs.has(page);
    if (dialogOpen && !isBrowserRelease(input)) throw new Error('Resolve the browser dialog first');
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
    if (isUnheldRelease(input, held)) return;
    if (input.kind === 'dialog') {
      await this.resolveDialog(page, input);
      return;
    }
    this.assertDialogAllowsInput(page, input);

    switch (input.kind) {
      case 'pointer':
        await this.pointer(page, input, held.buttons);
        break;
      case 'scroll':
        await this.scroll(page, input);
        break;
      case 'key':
        await this.key(page, input, held.keys);
        break;
      case 'text':
        if (input.text.length > 4096) throw new Error('Browser text too long');
        await page.keyboard.insertText(input.text);
        break;
    }
  }

  private assertDialogAllowsInput(page: Page, input: BrowserInput): void {
    if (this.dialogs.has(page) && !isBrowserRelease(input))
      throw new Error('Resolve the browser dialog first');
  }

  private async resolveDialog(
    page: Page,
    input: Extract<BrowserInput, { kind: 'dialog' }>,
  ): Promise<void> {
    const entry = this.dialogs.get(page);
    if (!entry || entry.id !== input.dialogId || (input.text?.length ?? 0) > 4096)
      throw new Error('Browser dialog unavailable');
    if (input.accept) await entry.dialog.accept(input.text);
    else await entry.dialog.dismiss();
    if (this.dialogs.get(page) === entry) this.dialogs.delete(page);
  }

  private async pointer(
    page: Page,
    input: PointerInput,
    held: HeldInput['buttons'],
  ): Promise<void> {
    validateCoordinates(input);
    if (input.action === 'cancel') await this.moveOutside(page);
    else await page.mouse.move(input.x, input.y);

    if (input.action === 'move') return;
    if (input.action === 'down') {
      held.add(input.button);
      await page.mouse.down({ button: input.button });
    } else {
      await page.mouse.up({
        button: input.button,
        clickCount: input.action === 'cancel' ? 0 : 1,
      });
      held.delete(input.button);
    }
  }

  private async scroll(page: Page, input: ScrollInput): Promise<void> {
    validateCoordinates(input);
    await page.mouse.move(input.x, input.y);
    if (
      ![input.deltaX, input.deltaY].every(
        (value) => Number.isFinite(value) && Math.abs(value) <= 1440,
      )
    )
      throw new Error('Browser scroll invalid');
    await page.mouse.wheel(input.deltaX, input.deltaY);
  }

  private async moveOutside(page: Page): Promise<void> {
    await page.mouse.move(-1, -1);
    // An unpressed move clears site pointer capture without clicking; Playwright still tracks the held button.
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: -1,
        y: -1,
        buttons: 0,
      });
    } finally {
      await session.detach();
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
      await dialog.dialog.dismiss();
      if (this.dialogs.get(page) === dialog) this.dialogs.delete(page);
    }
    await this.drain(page);
    const held = this.pressed.get(page);
    if (!held) return;
    if (held.buttons.size) await this.moveOutside(page);
    for (const button of held.buttons) await page.mouse.up({ button, clickCount: 0 });
    for (const key of held.keys) await page.keyboard.up(key);
    this.pressed.delete(page);
  }
}

import { EventEmitter } from 'node:events';

import { expect, it, vi } from 'vitest';

import { WorkspaceWindow } from '../../src/desktop/workspaceWindow.ts';

vi.mock('electron', () => ({
  session: {
    fromPartition: () =>
      Object.assign(new EventEmitter(), {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        webRequest: { onBeforeRequest() {} },
      }),
  },
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      session: {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
      },
      setWindowOpenHandler() {},
    });

    async loadURL() {}
    hide() {}
    show() {}
    focus() {}
    setTitle() {}
    isDestroyed() {
      return false;
    }
    isMinimized() {
      return false;
    }
  },
}));

it('recovers without renderer support only for a fresh exact Ctrl/Cmd+Shift+L', async () => {
  let recovered = false;
  const workspace = new WorkspaceWindow(
    '',
    () => {},
    () => {
      recovered = true;
    },
  );
  await workspace.load('https://maintenance.example', 'Maintenance', () => true);
  const input: Electron.Input = {
    type: 'keyDown',
    key: 'L',
    code: 'KeyL',
    isAutoRepeat: false,
    isComposing: false,
    location: 0,
    modifiers: ['control', 'shift'],
    shift: true,
    control: true,
    meta: false,
    alt: false,
  };

  for (const change of [
    { isAutoRepeat: true },
    { type: 'keyUp' },
    { shift: false },
    { alt: true },
    { control: false },
    { meta: true },
    { key: 'K' },
  ]) {
    const event = { preventDefault: vi.fn() };
    workspace.contents!.emit('before-input-event', event, { ...input, ...change });
    expect(recovered).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
  }

  for (const modifiers of [
    { control: true, meta: false, key: 'L' },
    { control: false, meta: true, key: 'l' },
  ]) {
    recovered = false;
    let prevented = false;
    workspace.contents!.emit(
      'before-input-event',
      {
        preventDefault() {
          prevented = true;
        },
      },
      {
        ...input,
        ...modifiers,
      },
    );
    expect(recovered).toBe(true);
    expect(prevented).toBe(true);
  }
});

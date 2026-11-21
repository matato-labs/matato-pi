import { useEffect, useState, type RefObject, type KeyboardEvent, type PointerEvent } from 'react';

import { isBrowserKey } from '../../shared/browser.ts';

import type { BrowserViewer } from './browserViewer.ts';

function point(rect: DOMRect, clientX: number, clientY: number) {
  return {
    x: Math.max(0, Math.min(719, ((clientX - rect.left) / rect.width) * 720)),
    y: Math.max(0, Math.min(1279, ((clientY - rect.top) / rect.height) * 1280)),
  };
}

function isCompositionKey(event: KeyboardEvent<HTMLImageElement>) {
  return (
    event.nativeEvent.isComposing ||
    event.key === 'Process' ||
    event.key.length > 20 ||
    /[^\x20-\x7e]/.test(event.key)
  );
}

function useBrowserWheel(
  viewer: BrowserViewer,
  image: RefObject<HTMLImageElement | null>,
  blocked: boolean,
) {
  useEffect(() => {
    const node = image.current;
    if (!node) return;
    const scroll = (event: WheelEvent) => {
      if (blocked || !viewer.canInput()) return;
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 1280 : 1;
      viewer.input(
        {
          kind: 'scroll',
          ...point(rect, event.clientX, event.clientY),
          deltaX: Math.max(-1440, Math.min(1440, event.deltaX * unit)),
          deltaY: Math.max(-1440, Math.min(1440, event.deltaY * unit)),
        },
        rect,
      );
    };
    node.addEventListener('wheel', scroll, { passive: false });
    return () => node.removeEventListener('wheel', scroll);
  }, [viewer, image, blocked]);
}

export function useBrowserInput(
  viewer: BrowserViewer,
  image: RefObject<HTMLImageElement | null>,
  blocked = false,
) {
  const [notice, setNotice] = useState('');
  const composition = () =>
    setNotice(
      'IME and composed keyboard input are not supported. Paste text into the page instead.',
    );
  const pointer = (event: PointerEvent<HTMLImageElement>, action: 'down' | 'up') => {
    if (!(action === 'up' ? viewer.canEdit() : viewer.canInput())) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const location = point(rect, event.clientX, event.clientY);
    if (action === 'up') {
      event.preventDefault();
      viewer.pointerUp(event.pointerId, rect, location);
      return;
    }
    if (event.button !== 0 && event.button !== 2) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    viewer.pointerDown(event.pointerId, event.button === 2 ? 'right' : 'left', location, rect);
  };
  const cancelPointer = (event: PointerEvent<HTMLImageElement>) =>
    viewer.pointerUp(event.pointerId, event.currentTarget.getBoundingClientRect());

  const keyDown = (event: KeyboardEvent<HTMLImageElement>, code: string, rect: DOMRect) => {
    if (isCompositionKey(event)) {
      event.preventDefault();
      composition();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') return;
    event.preventDefault();
    const key = event.key === ' ' ? 'Space' : event.key;
    if (isBrowserKey(key)) viewer.keyDown(code, key, rect);
  };

  const key = (event: KeyboardEvent<HTMLImageElement>, action: 'down' | 'up') => {
    if (!(action === 'up' ? viewer.canEdit() : viewer.canInput())) return;
    event.stopPropagation();
    const code = event.code || event.key;
    const rect = event.currentTarget.getBoundingClientRect();
    if (action === 'up') viewer.keyUp(code, rect);
    else keyDown(event, code, rect);
  };

  useBrowserWheel(viewer, image, blocked);

  return { pointer, cancelPointer, key, composition, notice };
}

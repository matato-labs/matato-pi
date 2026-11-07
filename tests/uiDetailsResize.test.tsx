// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DetailsResize } from '../src/ui/components/detailsResize.tsx';

beforeEach(() => {
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('PointerEvent', MouseEvent);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  function Panel() {
    const [width, setWidth] = useState(320);

    return <DetailsResize width={width} onResize={setWidth} />;
  }

  render(<Panel />);
  const separator = screen.getByRole('separator', { name: 'Resize bot details' });
  const capture = vi.fn();
  const release = vi.fn();
  separator.setPointerCapture = capture;
  separator.releasePointerCapture = release;

  return { separator, capture, release };
}

it('adjusts the right panel in the arrow direction and exposes its width and bounds', () => {
  const { separator } = mount();

  expect(separator.getAttribute('aria-orientation')).toBe('vertical');
  expect(separator.getAttribute('aria-controls')).toBe('context-sidebar');
  expect(separator.getAttribute('aria-valuemin')).toBe('280');
  expect(separator.getAttribute('aria-valuemax')).toBe('560');
  fireEvent.keyDown(separator, { key: 'ArrowLeft' });
  expect(separator.getAttribute('aria-valuenow')).toBe('336');
  expect(separator.getAttribute('aria-valuetext')).toBe('336 pixels');
  fireEvent.keyDown(separator, { key: 'ArrowRight' });
  expect(separator.getAttribute('aria-valuenow')).toBe('320');
  fireEvent.keyDown(separator, { key: 'Enter' });
  expect(separator.getAttribute('aria-valuenow')).toBe('320');
});

it('clamps keyboard resizing at both limits and supports Home and End', () => {
  const { separator } = mount();

  fireEvent.keyDown(separator, { key: 'Home' });
  fireEvent.keyDown(separator, { key: 'ArrowRight' });
  expect(separator.getAttribute('aria-valuenow')).toBe('280');
  fireEvent.keyDown(separator, { key: 'End' });
  fireEvent.keyDown(separator, { key: 'ArrowLeft' });
  expect(separator.getAttribute('aria-valuenow')).toBe('560');
});

it('ignores non-primary pointer input and clamps primary dragging in both directions', () => {
  const { separator, capture } = mount();

  fireEvent.pointerDown(separator, { button: 2, clientX: 800 });
  fireEvent.pointerMove(separator, { clientX: 700 });
  expect(capture).not.toHaveBeenCalled();
  expect(separator.getAttribute('aria-valuenow')).toBe('320');

  fireEvent.pointerDown(separator, { button: 0, clientX: 800 });
  expect(capture).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(separator);
  fireEvent.pointerMove(separator, { clientX: 700 });
  expect(separator.getAttribute('aria-valuenow')).toBe('420');
  fireEvent.pointerMove(separator, { clientX: 0 });
  expect(separator.getAttribute('aria-valuenow')).toBe('560');
  fireEvent.pointerMove(separator, { clientX: 1600 });
  expect(separator.getAttribute('aria-valuenow')).toBe('280');
});

it.each(['pointerUp', 'lostPointerCapture'] as const)(
  'stops dragging after %s without losing the current width',
  (end) => {
    const { separator, release } = mount();

    fireEvent.pointerDown(separator, { button: 0, clientX: 800 });
    fireEvent.pointerMove(separator, { clientX: 720 });
    if (end === 'pointerUp') fireEvent.pointerUp(separator);
    else {
      fireEvent.pointerCancel(separator);
      // Browsers release capture after pointercancel and emit lostpointercapture.
      fireEvent.lostPointerCapture(separator);
    }
    fireEvent.pointerMove(separator, { clientX: 600 });

    expect(separator.getAttribute('aria-valuenow')).toBe('400');
    expect(release).toHaveBeenCalledTimes(end === 'pointerUp' ? 1 : 0);
  },
);

it('constrains the width when the viewport narrows and removes its resize listener', () => {
  const { separator } = mount();
  const removeListener = vi.spyOn(window, 'removeEventListener');

  fireEvent.keyDown(separator, { key: 'End' });
  vi.stubGlobal('innerWidth', 1000);
  fireEvent(window, new Event('resize'));
  expect(separator.getAttribute('aria-valuenow')).toBe('408');
  expect(separator.getAttribute('aria-valuemax')).toBe('408');
  fireEvent.keyDown(separator, { key: 'ArrowLeft' });
  expect(separator.getAttribute('aria-valuenow')).toBe('408');
  vi.stubGlobal('innerWidth', 390);
  fireEvent(window, new Event('resize'));
  vi.stubGlobal('innerWidth', 1280);
  fireEvent(window, new Event('resize'));
  fireEvent.keyDown(separator, { key: 'ArrowRight' });
  expect(separator.getAttribute('aria-valuenow')).toBe('392');
  cleanup();
  expect(removeListener).toHaveBeenCalledWith('resize', expect.any(Function));
  removeListener.mockRestore();
});

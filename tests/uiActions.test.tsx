// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Pencil } from 'lucide-react';
import { createRef } from 'react';

import { Action, ActionLink, SidebarActionsContext } from '../src/ui/components/actions.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('preserves native button behavior, ref, handlers, and stable busy name', () => {
  const click = vi.fn();
  const ref = createRef<HTMLButtonElement>();
  const { rerender } = render(<Action label="Edit bot" icon={Pencil} onClick={click} ref={ref} />);
  const button = screen.getByRole('button', { name: 'Edit bot' });
  expect(ref.current).toBe(button);
  expect(button.getAttribute('type')).toBe('button');
  fireEvent.click(button);
  expect(click).toHaveBeenCalledTimes(1);
  rerender(<Action label="Edit bot" icon={Pencil} onClick={click} aria-busy />);
  expect(screen.getByRole('button', { name: 'Edit bot' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(button);
  rerender(<Action label="Edit bot" icon={Pencil} onClick={click} disabled />);
  fireEvent.click(button);
  expect(click).toHaveBeenCalledTimes(1);
});

it('keeps concise visible labels while preserving contextual native accessible names', () => {
  render(
    <>
      <Action label="Edit" aria-label="Edit automation Daily briefing" icon={Pencil} />
      <MemoryRouter>
        <ActionLink to="/next" label="Edit" aria-label="Edit bot Planner" icon={Pencil} />
      </MemoryRouter>
    </>,
  );
  expect(screen.getByRole('button', { name: 'Edit automation Daily briefing' }).textContent).toBe(
    'Edit',
  );
  expect(screen.getByRole('link', { name: 'Edit bot Planner' }).textContent).toBe('Edit');
});

it('keeps a tooltip open while the pointer crosses into it, then dismisses it after leaving', () => {
  vi.useFakeTimers();
  render(<Action label="Edit bot" icon={Pencil} iconOnly />);
  const button = screen.getByRole('button', { name: 'Edit bot' });
  fireEvent.mouseEnter(button);
  const tooltip = screen.getByRole('tooltip');
  fireEvent.mouseLeave(button);
  act(() => vi.advanceTimersByTime(100));
  fireEvent.mouseEnter(tooltip);
  act(() => vi.advanceTimersByTime(200));
  expect(screen.getByRole('tooltip')).toBe(tooltip);
  fireEvent.mouseLeave(tooltip);
  act(() => vi.advanceTimersByTime(151));
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('scopes compact buttons and links, retains heading opt-outs and keyboard/hover tooltips', () => {
  render(
    <MemoryRouter>
      <Action label="Outside" icon={Pencil} iconOnly />
      <SidebarActionsContext value={true}>
        <Action label="Save" icon={Pencil} />
        <ActionLink label="Settings" icon={Pencil} to="/settings" />
        <Action label="Work" icon={Pencil} iconOnly={false} />
      </SidebarActionsContext>
    </MemoryRouter>,
  );
  for (const control of [
    screen.getByRole('button', { name: 'Save' }),
    screen.getByRole('link', { name: 'Settings' }),
  ]) {
    expect(control.querySelector('span')?.className).toBe('hidden');
    expect(control.className).toContain('w-11 p-0 shrink-0');
    expect(control.className).not.toContain('pointer:coarse');
    fireEvent.focus(control);
    expect(screen.getByRole('tooltip').textContent).toBe(control.getAttribute('aria-label'));
    fireEvent.keyDown(control, { key: 'Escape' });
    fireEvent.blur(control);
    fireEvent.mouseEnter(control);
    expect(screen.getByRole('tooltip').textContent).toBe(control.getAttribute('aria-label'));
    fireEvent.keyDown(control, { key: 'Escape' });
  }
  expect(screen.getByRole('button', { name: 'Work' }).querySelector('span')?.className).toBe('');
  expect(
    screen.getByRole('button', { name: 'Outside' }).querySelector('span')?.className,
  ).toContain('pointer:coarse');
});

it('keeps sidebar actions icon-only without tooltips on touch devices', () => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
  render(
    <MemoryRouter>
      <SidebarActionsContext value={true}>
        <Action label="Save" icon={Pencil} />
        <ActionLink label="New bot" icon={Pencil} to="/agents/new" />
      </SidebarActionsContext>
    </MemoryRouter>,
  );
  for (const control of [
    screen.getByRole('button', { name: 'Save' }),
    screen.getByRole('link', { name: 'New bot' }),
  ]) {
    expect(control.querySelector('span')?.className).toBe('hidden');
    fireEvent.focus(control);
    fireEvent.mouseEnter(control);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.blur(control);
  }
  expect(window.matchMedia).toHaveBeenCalledWith('(hover: none)');
});

it('routes links and blocks navigation while busy', () => {
  const { rerender } = render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<ActionLink to="/next" label="Edit" icon={Pencil} aria-busy />} />
        <Route path="/next" element={<p>Destination</p>} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('link', { name: 'Edit' }));
  expect(screen.queryByText('Destination')).toBeNull();
  rerender(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<ActionLink to="/next" label="Edit" icon={Pencil} />} />
        <Route path="/next" element={<p>Destination</p>} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('link', { name: 'Edit' }));
  expect(screen.getByText('Destination')).toBeTruthy();
});

it('shows a themed, unclipped, clamped tooltip and dismisses Escape without reaching a drawer', () => {
  vi.useFakeTimers();
  const drawerKey = vi.fn();
  const enter = vi.fn();
  const focus = vi.fn();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.getAttribute('role') === 'tooltip'
      ? DOMRect.fromRect({ width: 100, height: 30 })
      : DOMRect.fromRect({ x: 0, y: 0, width: 44, height: 44 });
  });
  render(
    <div data-theme="dark" onKeyDown={drawerKey}>
      <div data-testid="clip" style={{ overflow: 'hidden' }}>
        <Action label="Edit bot" icon={Pencil} iconOnly onMouseEnter={enter} onFocus={focus} />
      </div>
    </div>,
  );
  const button = screen.getByRole('button', { name: 'Edit bot' });
  expect(button.querySelector('span')?.className).toContain('pointer:coarse');
  fireEvent.mouseEnter(button);
  const tooltip = screen.getByRole('tooltip');
  expect(enter).toHaveBeenCalledOnce();
  expect(tooltip.closest('[data-theme]')?.getAttribute('data-theme')).toBe('dark');
  expect(screen.getByTestId('clip').contains(tooltip)).toBe(false);
  expect(tooltip.style.left).toBe('4px');
  expect(tooltip.style.top).toBe('48px');
  fireEvent.keyDown(button, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(drawerKey).not.toHaveBeenCalled();
  fireEvent.mouseLeave(button);
  fireEvent.focus(button);
  expect(focus).toHaveBeenCalledOnce();
  expect(screen.getByRole('tooltip')).toBeTruthy();
  fireEvent.blur(button);
  act(() => vi.advanceTimersByTime(151));
  expect(screen.queryByRole('tooltip')).toBeNull();
});

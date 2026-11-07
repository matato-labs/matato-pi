// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { ThemePicker, ThemeProvider } from '../src/ui/components/theme.tsx';

const storageKey = 'matato-pi-theme';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

function mount() {
  return render(
    <ThemeProvider>
      <ThemePicker />
      <input aria-label="Draft" defaultValue="Keep this draft" />
    </ThemeProvider>,
  );
}

function expectTheme(theme: string) {
  const picker = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Theme' });

  expect(picker.value).toBe(theme);
  expect(picker.closest('[data-theme]')?.getAttribute('data-theme')).toBe(theme);
}

it('defaults to Light and offers exactly two named theme choices', () => {
  mount();

  const picker = screen.getByRole('combobox', { name: 'Theme' });

  expectTheme('light');
  expect(
    within(picker)
      .getAllByRole<HTMLOptionElement>('option')
      .map((option) => ({ name: option.textContent, value: option.value })),
  ).toEqual([
    { name: 'Light', value: 'light' },
    { name: 'Dark', value: 'dark' },
  ]);
});

it.each(['light', 'dark'])('restores the stored %s theme', (theme) => {
  localStorage.setItem(storageKey, theme);
  mount();

  expectTheme(theme);
});

it.each(['invalid', 'Light', '', 'constructor', 'orchard', 'tidal', 'studio'])(
  'ignores invalid stored theme %j',
  (theme) => {
    localStorage.setItem(storageKey, theme);
    mount();

    expectTheme('light');
  },
);

it('applies and persists each selection without resetting child state, then restores it on remount', () => {
  const view = mount();
  const draft = screen.getByRole<HTMLInputElement>('textbox', { name: 'Draft' });

  fireEvent.change(draft, { target: { value: 'Unsaved work' } });

  for (const theme of ['dark', 'light', 'dark']) {
    fireEvent.change(screen.getByRole('combobox', { name: 'Theme' }), {
      target: { value: theme },
    });

    expectTheme(theme);
    expect(localStorage.getItem(storageKey)).toBe(theme);
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft);
    expect(draft.value).toBe('Unsaved work');
  }

  view.unmount();
  mount();

  expectTheme('dark');
});

it('falls back to Light when reading storage fails and still allows selection', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('Storage denied', 'SecurityError');
  });
  mount();

  expectTheme('light');
  fireEvent.change(screen.getByRole('combobox', { name: 'Theme' }), {
    target: { value: 'dark' },
  });

  expectTheme('dark');
});

it('keeps theme selection working when writing storage fails', () => {
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage full', 'QuotaExceededError');
  });
  mount();

  for (const theme of ['dark', 'light']) {
    fireEvent.change(screen.getByRole('combobox', { name: 'Theme' }), {
      target: { value: theme },
    });

    expectTheme(theme);
    expect(write).toHaveBeenLastCalledWith(storageKey, theme);
  }
});

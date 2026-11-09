// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { api } from '../src/ui/api.ts';
import { SecretForm } from '../src/ui/screens/secretForm.tsx';

const reload = vi.fn();

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  reload.mockClear();
  vi.spyOn(api, 'putSecret').mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount(existing = false) {
  return render(
    <MemoryRouter>
      <SecretForm
        secrets={existing ? [{ key: 'Existing', updated_at: '2026-01-01' }] : []}
        reload={reload}
      />
    </MemoryRouter>,
  );
}

function fill(name = ' UPPER /?#% 🔐 ') {
  fireEvent.change(screen.getByLabelText('Secret name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Secret value'), { target: { value: 'synthetic-value' } });
}

it('saves exact names, masks and clears the value, and refreshes metadata', async () => {
  mount();
  fill();
  expect(screen.getByLabelText('Secret value').getAttribute('type')).toBe('password');
  expect(Object.values(localStorage).join('')).not.toContain('synthetic-value');
  expect(Object.values(sessionStorage).join('')).not.toContain('synthetic-value');
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  await screen.findByText('Secret saved');
  expect(api.putSecret).toHaveBeenCalledExactlyOnceWith(
    ' UPPER /?#% 🔐 ',
    'synthetic-value',
    false,
  );
  expect((screen.getByLabelText('Secret value') as HTMLInputElement).value).toBe('');
  expect(reload).toHaveBeenCalledOnce();
});

it('requires explicit replacement and supports cancellation and changed names', async () => {
  mount(true);
  fill('Existing');
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  expect(api.putSecret).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel replacement' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel replacement' }));
  expect(document.activeElement).toBe(screen.getByLabelText('Secret name'));
  expect(api.putSecret).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  fireEvent.change(screen.getByLabelText('Secret name'), { target: { value: 'New' } });
  expect(screen.queryByRole('button', { name: 'Replace secret' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Secret name'), { target: { value: 'Existing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  fireEvent.click(screen.getByRole('button', { name: 'Replace secret' }));
  await screen.findByText('Secret saved');
  expect(api.putSecret).toHaveBeenCalledExactlyOnceWith('Existing', 'synthetic-value', true);
});

it('hides reflected errors and keeps a failed value only in memory for retry', async () => {
  vi.mocked(api.putSecret).mockRejectedValueOnce(new Error('reflected synthetic-value'));
  const view = mount();
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  await screen.findByText('Could not save the secret. Refresh the list and try again.');
  expect(screen.queryByText(/reflected synthetic-value/)).toBeNull();
  expect((screen.getByLabelText('Secret value') as HTMLInputElement).value).toBe('synthetic-value');
  expect(Object.values(localStorage).join('')).not.toContain('synthetic-value');
  expect(Object.values(sessionStorage).join('')).not.toContain('synthetic-value');
  view.unmount();
  mount();
  expect((screen.getByLabelText('Secret value') as HTMLInputElement).value).toBe('');
});

it('disables fields and duplicate submission while saving', async () => {
  let finish!: () => void;
  vi.mocked(api.putSecret).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  mount();
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  expect(screen.getByLabelText('Secret name').hasAttribute('disabled')).toBe(true);
  expect(screen.getByLabelText('Secret value').hasAttribute('disabled')).toBe(true);
  fireEvent.submit(document.getElementById('secret-form')!);
  expect(api.putSecret).toHaveBeenCalledOnce();
  await act(async () => finish());
  await screen.findByText('Secret saved');
});

it.each(['', 'x'.repeat(256), '🔐'.repeat(256), 'e\u0301'.repeat(256)])(
  'rejects overlong grapheme names without a request',
  async (name) => {
    mount();
    fill(name);
    fireEvent.submit(document.getElementById('secret-form')!);
    await screen.findByText('Enter a name from 1 to 255 characters.');
    expect(api.putSecret).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText('Secret name'));
  },
);

it.each(['', '   ', 'a'.repeat(16_385)])(
  'rejects blank or overlong values without sending them',
  async (value) => {
    mount();
    fill('Valid');
    fireEvent.change(screen.getByLabelText('Secret value'), { target: { value } });
    fireEvent.submit(document.getElementById('secret-form')!);
    await screen.findByText('Enter a secret value from 1 to 16,384 characters.');
    expect(api.putSecret).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText('Secret value'));
  },
);

it.each(['🔐'.repeat(255), 'e\u0301'.repeat(255)])(
  'accepts exact Unicode boundaries',
  async (name) => {
    mount();
    fill(name);
    fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
    await screen.findByText('Secret saved');
    expect(api.putSecret).toHaveBeenCalledExactlyOnceWith(name, 'synthetic-value', false);
  },
);

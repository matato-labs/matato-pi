// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';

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

function paste(value: string) {
  const field = screen.getByLabelText('Secret value');
  const getData = vi.fn().mockReturnValue(value);
  fireEvent.paste(field, { clipboardData: { getData } });
  expect(getData).toHaveBeenCalledWith('text/plain');
}

it.each([
  '  第一行 🔐\ne\u0301 نهاية\n  ',
  '  第一行 🔐\r\ne\u0301 نهاية\r\n  ',
  'α\rβ\r\nγ\nδ',
  'a\n•b',
])('saves exact pasted multiline Unicode without drafts while masked', async (value) => {
  const view = mount();
  fireEvent.change(screen.getByLabelText('Secret name'), {
    target: { value: ' Exact 🔐 /?#% ' },
  });
  paste(value);
  expect(screen.getByLabelText('Secret value').getAttribute('type')).toBe('password');
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  await screen.findByText('Secret saved');
  expect(api.putSecret).toHaveBeenCalledExactlyOnceWith(' Exact 🔐 /?#% ', value, false);
  expect((screen.getByLabelText('Secret value') as HTMLInputElement).value).toBe('');
  view.unmount();
  mount();
  expect((screen.getByLabelText('Secret value') as HTMLInputElement).value).toBe('');
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});

it('replaces the whole value on multiline paste despite a partial single-line selection', async () => {
  mount();
  fill('Multiline');
  const field = screen.getByLabelText('Secret value') as HTMLInputElement;
  field.setSelectionRange(1, 2);
  paste('α\r\n•🔐');
  expect(field.readOnly).toBe(true);
  expect(field.value).toBe('α•••🔐');
  expect(screen.queryByText(/Multiline paste replaces the whole value/)).toBeNull();
  expect(screen.getByText(/Multiline secret loaded/)).toBeTruthy();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(document.querySelector('textarea')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  await screen.findByText('Secret saved');
  expect(api.putSecret).toHaveBeenCalledExactlyOnceWith('Multiline', 'α\r\n•🔐', false);
});

it.each(['a\n•b', 'a\r\n\nb'])(
  'prevents selection deletion and synthetic changes from corrupting a multiline value',
  async (value) => {
    const user = userEvent.setup();
    mount();
    fill('Protected');
    paste(value);
    const field = screen.getByLabelText('Secret value') as HTMLInputElement;
    expect(field.readOnly).toBe(true);
    field.focus();
    field.setSelectionRange(1, 2);
    await user.keyboard('{Backspace}');
    expect(field.value).toBe(value.replace(/[\r\n]/g, '•'));
    field.setSelectionRange(1, 2);
    await user.keyboard('{Delete}x');
    fireEvent.change(field, { target: { value: 'corrupted' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
    await screen.findByText('Secret saved');
    expect(api.putSecret).toHaveBeenCalledExactlyOnceWith('Protected', value, false);
  },
);

it('replaces multiline values by paste, clears with focus, and restores native editing', async () => {
  mount();
  fill('Replace');
  paste('first\r\n•');
  const field = screen.getByLabelText('Secret value') as HTMLInputElement;
  field.setSelectionRange(1, 2);
  paste('single•🔐');
  expect(field.readOnly).toBe(false);
  expect(field.value).toBe('single•🔐');
  paste('second\nline');
  fireEvent.click(screen.getByRole('button', { name: 'Clear secret value' }));
  expect(field.value).toBe('');
  expect(field.readOnly).toBe(false);
  expect(document.activeElement).toBe(field);
  expect(screen.queryByText(/Multiline secret loaded/)).toBeNull();
  fireEvent.change(field, { target: { value: 'native-edit' } });
  expect(field.value).toBe('native-edit');
  paste('final\r\n•🔐\n ');
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  await screen.findByText('Secret saved');
  expect(api.putSecret).toHaveBeenCalledExactlyOnceWith('Replace', 'final\r\n•🔐\n ', false);
});

it('leaves single-line paste to the native password input', () => {
  mount();
  fill();
  const field = screen.getByLabelText('Secret value') as HTMLInputElement;
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => 'single•🔐' } });
  fireEvent(field, event);
  expect(event.defaultPrevented).toBe(false);
  expect(field.readOnly).toBe(false);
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
  await screen.findByText(
    'Could not save the secret. Unlock the server’s native OS credential service, refresh the list, and try again.',
  );
  expect(screen.queryByText(/reflected synthetic-value/)).toBeNull();
  expect((screen.getByLabelText('Secret value') as HTMLInputElement).value).toBe('synthetic-value');
  expect(Object.values(localStorage).join('')).not.toContain('synthetic-value');
  expect(Object.values(sessionStorage).join('')).not.toContain('synthetic-value');
  view.unmount();
  mount();
  expect((screen.getByLabelText('Secret value') as HTMLInputElement).value).toBe('');
});

it('preserves exact multiline raw value on failed save and retries without drafts', async () => {
  const value = ' failed\r\n•🔐\n終 ';
  vi.mocked(api.putSecret).mockRejectedValueOnce(new Error(value));
  const view = mount();
  fill('Retry');
  paste(value);
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  await screen.findByText(
    'Could not save the secret. Unlock the server’s native OS credential service, refresh the list, and try again.',
  );
  const field = screen.getByLabelText('Secret value') as HTMLInputElement;
  expect(field.readOnly).toBe(true);
  expect(field.disabled).toBe(false);
  expect(screen.queryByText(value)).toBeNull();
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  await screen.findByText('Secret saved');
  expect(api.putSecret).toHaveBeenNthCalledWith(1, 'Retry', value, false);
  expect(api.putSecret).toHaveBeenNthCalledWith(2, 'Retry', value, false);
  expect(field.value).toBe('');
  paste(value);
  view.unmount();
  mount();
  expect((screen.getByLabelText('Secret value') as HTMLInputElement).value).toBe('');
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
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
  paste('pending\r\n•🔐');
  fireEvent.click(screen.getByRole('button', { name: 'Save secret' }));
  expect(screen.getByRole('button', { name: 'Clear secret value' }).hasAttribute('disabled')).toBe(
    true,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Clear secret value' }));
  paste('attempted\nreplacement');
  fireEvent.change(screen.getByLabelText('Secret value'), { target: { value: 'attempted edit' } });
  expect(screen.getByLabelText('Secret name').hasAttribute('disabled')).toBe(true);
  expect(screen.getByLabelText('Secret value').hasAttribute('disabled')).toBe(true);
  fireEvent.submit(document.getElementById('secret-form')!);
  expect(api.putSecret).toHaveBeenCalledOnce();
  await act(async () => finish());
  await screen.findByText('Secret saved');
  expect(api.putSecret).toHaveBeenCalledExactlyOnceWith(' UPPER /?#% 🔐 ', 'pending\r\n•🔐', false);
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

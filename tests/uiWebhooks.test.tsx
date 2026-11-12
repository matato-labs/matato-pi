// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { api } from '../src/ui/api.ts';
import { ApiError } from '../src/ui/apiRequest.ts';
import type { Webhook, WebhookSecret } from '../src/shared/apiTypes.ts';
import { Webhooks } from '../src/ui/components/webhooks.tsx';

const webhook: Webhook = {
  id: 'hook-1',
  agent_id: 1,
  session_id: 'standing',
  name: 'Deployments',
  instructions: 'Summarize events',
  enabled: true,
  inserted_at: '',
  updated_at: '',
};

beforeEach(() => {
  vi.spyOn(api, 'webhooks').mockResolvedValue({
    webhooks: [webhook, { ...webhook, id: 'other', agent_id: 2, name: 'Other bot hook' }],
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function mount(archived = false) {
  render(<Webhooks agentId={1} archived={archived} />);
  const summary = screen.getByText('Webhooks');
  const details = summary.closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  await screen.findByText('Deployments');
  return details;
}

test('loads on demand, scopes to the selected bot and explains private reachability', async () => {
  render(<Webhooks agentId={1} archived={false} />);
  expect(api.webhooks).not.toHaveBeenCalled();
  const details = screen.getByText('Webhooks').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  await screen.findByText('Deployments');
  expect(screen.queryByText('Other bot hook')).toBeNull();
  expect(screen.getByText(/no management login/)).toBeTruthy();
  expect(screen.getByText(/Keep the whole application private/)).toBeTruthy();
  expect(
    screen.getByText(/Exposing the entire backend publicly also exposes management/),
  ).toBeTruthy();
  expect(screen.getByText(/only the exact POST \/api\/webhooks\/<id>\/events path/)).toBeTruthy();
  expect(screen.getByText(/keep every other route private/)).toBeTruthy();
  expect(screen.getByText(/No tunnel is created/)).toBeTruthy();
});

test('creates a webhook and requires dismissal before another secret action', async () => {
  const create = vi
    .spyOn(api, 'createWebhook')
    .mockResolvedValue({ webhook, token: 'one-time-secret' });
  const rotate = vi.spyOn(api, 'rotateWebhook');
  const details = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'New webhook' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Deployments' } });
  fireEvent.change(screen.getByLabelText('Instructions'), {
    target: { value: 'Summarize events' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save webhook' }));
  await screen.findByText('Bearer one-time-secret');
  expect(api.createWebhook).toHaveBeenCalledExactlyOnceWith({
    agent_id: 1,
    name: 'Deployments',
    instructions: 'Summarize events',
    enabled: true,
  });
  expect(screen.getByRole('button', { name: 'Copy webhook secret' })).toBeTruthy();
  expect(screen.getByText(/never in the URL/)).toBeTruthy();
  const newButton = screen.getByRole('button', { name: 'New webhook' }) as HTMLButtonElement;
  const rotateButton = screen.getByRole('button', {
    name: 'Rotate secret for Deployments',
  }) as HTMLButtonElement;
  expect(newButton.disabled).toBe(true);
  expect(rotateButton.disabled).toBe(true);
  fireEvent.click(newButton);
  fireEvent.click(rotateButton);
  expect(create).toHaveBeenCalledTimes(1);
  expect(rotate).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Name')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Confirm rotate secret' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss secret' }));
  expect(newButton.disabled).toBe(false);
  expect(rotateButton.disabled).toBe(false);
  expect(screen.queryByText('Bearer one-time-secret')).toBeNull();
  details.open = false;
  fireEvent(details, new Event('toggle'));
  expect(newButton.isConnected).toBe(true);
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(screen.getByRole('button', { name: 'New webhook' })).toBe(newButton);
  expect(screen.queryByText('Bearer one-time-secret')).toBeNull();
});

test.each(['create', 'rotate'] as const)(
  'preserves a delayed %s secret across collapse and reopening',
  async (kind) => {
    let resolve!: (value: WebhookSecret) => void;
    const pending = new Promise<WebhookSecret>((done) => {
      resolve = done;
    });
    const request = vi
      .spyOn(api, kind === 'create' ? 'createWebhook' : 'rotateWebhook')
      .mockReturnValue(pending);
    const details = await mount();
    if (kind === 'create') {
      fireEvent.click(screen.getByRole('button', { name: 'New webhook' }));
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New hook' } });
      fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Summarize' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save webhook' }));
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Rotate secret for Deployments' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm rotate secret' }));
    }
    expect(request).toHaveBeenCalledTimes(1);
    details.open = false;
    fireEvent(details, new Event('toggle'));
    await act(async () => {
      resolve({ webhook, token: `${kind}-delayed-secret` });
    });
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await screen.findByText(`Bearer ${kind}-delayed-secret`);
    expect(screen.getByRole('button', { name: 'Copy webhook secret' })).toBeTruthy();
    expect(api.webhooks).toHaveBeenCalledTimes(2);
    details.open = false;
    fireEvent(details, new Event('toggle'));
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(screen.getByText(`Bearer ${kind}-delayed-secret`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss secret' }));
    expect(screen.queryByText(`Bearer ${kind}-delayed-secret`)).toBeNull();
  },
);

test('blocks other rows and open confirmations during creation, rotation and secret disclosure', async () => {
  const second = { ...webhook, id: 'hook-2', name: 'Releases' };
  vi.mocked(api.webhooks).mockResolvedValue({ webhooks: [webhook, second] });
  let resolve!: (value: WebhookSecret) => void;
  const pending = new Promise<WebhookSecret>((done) => {
    resolve = done;
  });
  const rotate = vi
    .spyOn(api, 'rotateWebhook')
    .mockReturnValueOnce(pending)
    .mockResolvedValue({ webhook: second, token: 'second-secret' });
  await mount();
  const firstRow = within(screen.getByRole('article', { name: 'Deployments' }));
  const secondRow = within(screen.getByRole('article', { name: 'Releases' }));
  fireEvent.click(secondRow.getByRole('button', { name: 'Rotate secret for Releases' }));
  const secondConfirm = secondRow.getByRole('button', {
    name: 'Confirm rotate secret',
  }) as HTMLButtonElement;
  fireEvent.click(screen.getByRole('button', { name: 'New webhook' }));
  expect(secondConfirm.disabled).toBe(true);
  expect(
    (
      firstRow.getByRole('button', {
        name: 'Rotate secret for Deployments',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(secondConfirm);
  expect(rotate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(secondConfirm.disabled).toBe(false);
  fireEvent.click(firstRow.getByRole('button', { name: 'Rotate secret for Deployments' }));
  fireEvent.click(firstRow.getByRole('button', { name: 'Confirm rotate secret' }));
  const newButton = screen.getByRole('button', { name: 'New webhook' }) as HTMLButtonElement;
  expect(newButton.disabled).toBe(true);
  expect(secondConfirm.disabled).toBe(true);
  fireEvent.click(secondConfirm);
  expect(rotate).toHaveBeenCalledExactlyOnceWith(webhook.id);
  await act(async () => {
    resolve({ webhook, token: 'first-secret' });
  });
  await screen.findByText('Bearer first-secret');
  expect(newButton.disabled).toBe(true);
  expect(secondConfirm.disabled).toBe(true);
  fireEvent.click(secondConfirm);
  fireEvent.click(newButton);
  expect(rotate).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText('Name')).toBeNull();
  expect(screen.getByText('Bearer first-secret')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss secret' }));
  expect(newButton.disabled).toBe(false);
  expect(secondConfirm.disabled).toBe(false);
  fireEvent.click(secondConfirm);
  await screen.findByText('Bearer second-secret');
  expect(rotate).toHaveBeenLastCalledWith(second.id);
});

test('releases the secret action lock and reports a failed rotation', async () => {
  vi.spyOn(api, 'rotateWebhook').mockRejectedValue(new Error('Rotation unavailable'));
  await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Rotate secret for Deployments' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm rotate secret' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Rotation unavailable');
  expect((screen.getByRole('button', { name: 'New webhook' }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  expect(
    (screen.getByRole('button', { name: 'Confirm rotate secret' }) as HTMLButtonElement).disabled,
  ).toBe(false);
});

test('edits mutable fields, toggles enabled and confirms rotation and deletion', async () => {
  const update = vi.spyOn(api, 'updateWebhook').mockResolvedValue({ webhook });
  const rotate = vi
    .spyOn(api, 'rotateWebhook')
    .mockResolvedValue({ webhook, token: 'rotated-secret' });
  const remove = vi.spyOn(api, 'deleteWebhook').mockResolvedValue();
  await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Deployments' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Release notes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save webhook' }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(webhook.id, {
      name: 'Release notes',
      instructions: webhook.instructions,
      enabled: true,
    }),
  );
  await screen.findByRole('button', { name: 'Edit Deployments' });
  fireEvent.click(screen.getByLabelText('Enabled'));
  await waitFor(() => expect(update).toHaveBeenCalledWith(webhook.id, { enabled: false }));
  await waitFor(() =>
    expect(
      (screen.getByRole('button', { name: 'Rotate secret for Deployments' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Rotate secret for Deployments' }));
  expect(rotate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm rotate secret' }));
  await screen.findByText('Bearer rotated-secret');
  fireEvent.click(screen.getByRole('button', { name: 'Delete Deployments' }));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm delete webhook' }));
  await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith(webhook.id));
});

test('shows API validation errors without discarding the form', async () => {
  vi.spyOn(api, 'createWebhook').mockRejectedValue(
    new ApiError('Instructions are too long', 422, {
      instructions: ['must contain 1–8,000 bytes'],
    }),
  );
  await mount();
  fireEvent.click(screen.getByRole('button', { name: 'New webhook' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Keep my draft' } });
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'My instructions' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save webhook' }));
  await screen.findByRole('alert');
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Keep my draft');
  expect(screen.getByText('must contain 1–8,000 bytes')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText('Instructions'));
});

test('archived bots keep management visible but cannot enable webhooks or create one', async () => {
  await mount(true);
  expect(screen.queryByRole('button', { name: 'New webhook' })).toBeNull();
  expect((screen.getByLabelText('Enabled') as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByText(/events rejected/)).toBeTruthy();
  expect(
    within(screen.getByRole('article')).getByRole('button', { name: 'Delete Deployments' }),
  ).toBeTruthy();
});

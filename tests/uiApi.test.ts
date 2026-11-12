import { afterEach, expect, it, vi } from 'vitest';

import { api, eventsUrl } from '../src/ui/api.ts';

afterEach(() => vi.unstubAllGlobals());

it('requests bounded latest and older history and uses the same limit for live snapshots', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('window', { location: { href: 'https://example.test/sessions/chat' } });
  const signal = new AbortController().signal;

  await api.snapshot('a/b', signal);
  expect(fetcher).toHaveBeenLastCalledWith(
    '/api/ui/sessions/a%2Fb/snapshot?history_limit=50',
    expect.objectContaining({ signal }),
  );
  await api.snapshot('a/b', signal, 100);
  expect(fetcher).toHaveBeenLastCalledWith(
    '/api/ui/sessions/a%2Fb/snapshot?history_limit=50&before=100',
    expect.objectContaining({ signal }),
  );
  expect(eventsUrl('a/b')).toBe(
    'wss://example.test/api/ui/events?session_id=a%2Fb&history_limit=50',
  );
  expect(eventsUrl()).toBe('wss://example.test/api/ui/events');
});

it('encodes filters and session/secret paths rather than interpolating unsafe characters', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));

  vi.stubGlobal('fetch', fetcher);
  await api.sessions({ agentId: 2, search: 'a & b', archived: true, page: 3 });

  expect(fetcher.mock.calls[0]?.[0]).toBe(
    '/api/ui/sessions?agent_id=2&search=a+%26+b&archived=true&page=3',
  );

  fetcher.mockResolvedValue(new Response(null, { status: 204 }));
  await api.deleteSecret('a/b');

  expect(fetcher.mock.calls[1]?.[0]).toBe('/api/ui/secrets/a%2Fb');
  const key = ' UPPER /?#%🔐 ';
  await api.putSecret(key, 'synthetic');
  expect(fetcher).toHaveBeenLastCalledWith(
    '/api/ui/secrets/' + encodeURIComponent(key),
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ value: 'synthetic' }),
      headers: expect.objectContaining({ 'If-None-Match': '*' }),
    }),
  );
  await api.putSecret('.', 'synthetic', true);
  expect(fetcher).toHaveBeenLastCalledWith(
    '/api/ui/secrets/_?key=.',
    expect.objectContaining({
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    }),
  );
});

it('sends the bot ID to resolve its canonical session and saves only integration credentials and senders', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('{}'));

  vi.stubGlobal('fetch', fetcher);
  await api.createSession(2);

  expect(fetcher).toHaveBeenCalledWith(
    '/api/ui/sessions',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ agent_id: 2 }) }),
  );

  const input = {
    provider: 'discord' as const,
    allowed_sender_ids: ['123'],
  };

  await api.saveConnection(input);

  expect(fetcher).toHaveBeenLastCalledWith(
    '/api/ui/connections',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(input) }),
  );

  await api.saveConnection(input, 3);

  expect(fetcher).toHaveBeenLastCalledWith(
    '/api/ui/connections/3',
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify(input) }),
  );
});

it('preserves automation payload/envelopes and uses existing REST paths', async () => {
  const input = {
    job_name: 'Daily',
    agent_id: 2,
    enabled: false,
    schedule: '0 9 * * *',
    user_prompt: 'Review',
    can_overlap: false,
  };
  const automation = { ...input, id: 4, session_id: 'persistent' };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify({ automation })));

  vi.stubGlobal('fetch', fetcher);

  expect(await api.saveAutomation(input)).toEqual({ automation });
  expect(fetcher).toHaveBeenCalledWith(
    '/api/automations',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(input) }),
  );
});

it('PATCHes an existing bot without changing its conversation or including stored metadata', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
  const input = {
    name: 'Updated bot',
    instructions: 'Help carefully',
    avatar_ref: 'UP',
    model: 'test/model',
    thinking_level: 'high' as const,
  };

  vi.stubGlobal('fetch', fetcher);
  await api.saveAgent(input, 1);

  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    '/api/ui/agents/1',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  );
});

it('deletes a bot without a request body and accepts empty 204 without retrying failures', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetcher);
  expect(await api.deleteAgent(42)).toBeUndefined();
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    '/api/ui/agents/42',
    expect.objectContaining({ method: 'DELETE', credentials: 'same-origin' }),
  );
  expect(fetcher.mock.calls[0]?.[1]?.body).toBeUndefined();
  fetcher.mockResolvedValue(new Response('Unavailable', { status: 503 }));
  await expect(api.deleteAgent(42)).rejects.toMatchObject({ status: 503 });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('surfaces field validation and non-JSON server failures without discarding drafts', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response(JSON.stringify({ errors: { name: ['already exists'] } }), { status: 422 }),
    );

  vi.stubGlobal('fetch', fetcher);

  await expect(
    api.saveSettings({ model: null, thinking_level: 'off', timezone: 'Europe/Berlin' }),
  ).rejects.toMatchObject({
    message: 'name: already exists',
    status: 422,
    fields: { name: ['already exists'] },
  });

  fetcher.mockResolvedValue(new Response('Bad gateway', { status: 502 }));

  await expect(api.openSession('chat')).rejects.toThrow('Request failed (502). Please try again.');
});

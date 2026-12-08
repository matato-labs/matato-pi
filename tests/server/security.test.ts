import { createConversation, test } from '../support/fixtures.ts';
import { httpRequest, webSocketUpgrade } from '../support/security/transport.ts';
import { createTestBed } from '../support/testBed.ts';

const securityHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' blob:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

test.concurrent('loopback Hosts require the listening port and receive browser security headers', async ({
  bed,
  expect,
}) => {
  // Given a real backend reached through its loopback socket.
  const address = `${bed.url}/api/ui/agents`;
  const { port } = new URL(bed.url);

  // When each supported loopback Host uses the actual listening port.
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
    const response = await httpRequest(address, {
      Host: host,
      Origin: `http://${host}`,
      'Sec-Fetch-Site': 'same-origin',
    });

    // Then the public API responds and applies its complete browser policy.
    expect(response.status).toBe(200);
    expect(response.headers).toMatchObject(securityHeaders);
    expect(response.headers['content-type']).toContain('application/json');
  }

  // When a Host omits the port, uses another port, or tries DNS rebinding.
  for (const host of [
    '127.0.0.1',
    'localhost',
    '[::1]',
    '127.0.0.1:1',
    'localhost:1',
    '[::1]:1',
    `localhost.attacker.example:${port}`,
    `127.0.0.1.attacker.example:${port}`,
    'workspace.example:8443',
  ]) {
    const response = await httpRequest(address, {
      Host: host,
      'X-Forwarded-Host': new URL(bed.url).host,
      'X-Forwarded-Proto': 'http',
    });

    // Then forwarded headers cannot bypass Host validation.
    expect(response.status).toBe(403);
    expect(JSON.parse(response.body)).toEqual({ error: 'Invalid Host' });
  }
});

test.concurrent('HTTP and WebSocket ingress reject foreign Origins and cross-site requests', async ({
  bed,
  expect,
}) => {
  // Given an existing conversation so an upgrade can otherwise succeed.
  const { session } = await createConversation(bed);
  const httpAddress = `${bed.url}/api/ui/agents`;
  const socketAddress = `${bed.url}/api/ui/events?session_id=${session.id}`;
  const accepted: Array<Record<string, string>> = [
    {},
    { Origin: bed.url, 'Sec-Fetch-Site': 'same-origin' },
    { Origin: bed.url, 'Sec-Fetch-Site': 'same-site' },
    { 'Sec-Fetch-Site': 'none' },
  ];

  // When requests have no browser Origin or an exact same Origin.
  for (const headers of accepted) {
    expect((await httpRequest(httpAddress, headers)).status).toBe(200);
    expect((await webSocketUpgrade(socketAddress, headers)).status).toBe(101);
  }

  const rejected: Array<{ headers: Record<string, string>; error: string }> = [
    { headers: { Host: 'attacker.example' }, error: 'Invalid Host' },
    { headers: { Origin: 'https://attacker.example' }, error: 'Invalid Origin' },
    { headers: { Origin: 'https://workspace.example:8443' }, error: 'Invalid Origin' },
    { headers: { Origin: 'null' }, error: 'Invalid Origin' },
    { headers: { Origin: `${bed.url}/` }, error: 'Invalid Origin' },
    { headers: { Origin: 'http://127.0.0.1:1' }, error: 'Invalid Origin' },
    { headers: { 'Sec-Fetch-Site': 'cross-site' }, error: 'Cross-site request blocked' },
    {
      headers: { Origin: bed.url, 'Sec-Fetch-Site': 'cross-site' },
      error: 'Cross-site request blocked',
    },
  ];

  // When the same attacks target HTTP and a real WebSocket handshake.
  for (const { headers, error } of rejected) {
    const response = await httpRequest(httpAddress, headers);

    // Then rejection happens before the route or WebSocket upgrade.
    expect(response.status).toBe(403);
    expect(JSON.parse(response.body)).toEqual({ error });
    const handshake = await webSocketUpgrade(socketAddress, headers);
    expect(handshake.status).toBe(403);
    expect(JSON.parse(handshake.body)).toEqual({ error });
  }
});

test('browser deep links load the shell, while missing API and asset URLs stay errors', async ({
  bed,
  expect,
}) => {
  const headers = { accept: 'text/html' };
  const page = await bed.request('/settings/channels', { headers });
  expect(page.status).toBe(200);
  expect(page.headers.get('content-security-policy')).toBe(
    securityHeaders['content-security-policy'],
  );
  const shell = await page.text();
  expect(shell).toContain('<!doctype html>');
  const voice = await bed.request('/settings/voice', { headers });
  expect(voice.status).toBe(200);
  expect(await voice.text()).toBe(shell);

  const missing = await bed.request('/missing-page', { headers });
  expect(missing.status).toBe(404);
  expect(missing.headers.get('cache-control')).toBe('no-store');
  expect(missing.headers.get('vary')).toBe('Accept');
  expect(await missing.text()).toBe(shell);
  for (const path of ['/api/missing', '/assets/missing.js']) {
    const response = await bed.request(path, { headers });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ message: `Route GET:${path} not found` });
  }

  const asset = '/fonts/nunitoSans.ttf';
  const head = await bed.request(asset, { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe('');
  expect(Number(head.headers.get('content-length'))).toBeGreaterThan(8);
  const cached = await httpRequest(`${bed.url}${asset}`, {
    'If-None-Match': head.headers.get('etag')!,
  });
  expect(cached.status).toBe(304);
  const partial = await bed.request(asset, { headers: { range: 'bytes=0-7' } });
  expect(partial.status).toBe(206);
  expect(partial.headers.get('content-range')).toBe(
    `bytes 0-7/${head.headers.get('content-length')}`,
  );
  expect((await partial.arrayBuffer()).byteLength).toBe(8);
});

test.concurrent('configured external ingress allows only the exact proxy Host and HTTPS Origin', async ({
  expect,
  onTestFinished,
}) => {
  // Given an external origin configured through the public backend environment.
  const origin = 'https://workspace.example:8443';
  const host = 'workspace.example:8443';
  const bed = await createTestBed({}, { environment: { MATATO_PI_EXTERNAL_ORIGIN: origin } });
  onTestFinished(bed.close);
  const { session } = await createConversation(bed);
  const httpAddress = `${bed.url}/api/ui/agents`;
  const socketAddress = `${bed.url}/api/ui/events?session_id=${session.id}`;
  const accepted: Array<Record<string, string>> = [
    { Host: host },
    { Host: host, Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    { Origin: origin },
    { Origin: bed.url },
  ];

  // When the proxy preserves its Host or rewrites it to the loopback Host.
  for (const headers of accepted) {
    const response = await httpRequest(httpAddress, headers);

    expect(response.status).toBe(200);
    expect(response.headers).toMatchObject(securityHeaders);
    expect((await webSocketUpgrade(socketAddress, headers)).status).toBe(101);
  }

  const rejected: Array<Record<string, string>> = [
    { Host: 'workspace.example', Origin: origin },
    { Host: 'workspace.example:8444', Origin: origin },
    { Host: 'workspace.example.attacker:8443', Origin: origin },
    { Host: 'attacker.example', Origin: origin, 'X-Forwarded-Host': host },
    { Host: host, Origin: 'http://workspace.example:8443' },
    { Host: host, Origin: 'https://workspace.example' },
    { Host: host, Origin: 'https://workspace.example:8444' },
    { Host: host, Origin: `${origin}/` },
    { Host: host, Origin: bed.url },
    { Host: host, Origin: origin, 'Sec-Fetch-Site': 'cross-site' },
  ];

  // When a near-match or forwarded Host tries the external path.
  for (const headers of rejected) {
    // Then neither HTTP nor WebSocket ingress trusts it.
    expect((await httpRequest(httpAddress, headers)).status).toBe(403);
    expect((await webSocketUpgrade(socketAddress, headers)).status).toBe(403);
  }
});

import { createConversation, test } from '../support/fixtures.ts';
import { httpRequest, webSocketUpgrade } from '../support/security/transport.ts';
import { createTestBed } from '../support/testBed.ts';

const securityHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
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
    expect(await webSocketUpgrade(socketAddress, headers)).toBe(101);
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
    expect(await webSocketUpgrade(socketAddress, headers)).toBe(403);
  }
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
    expect(await webSocketUpgrade(socketAddress, headers)).toBe(101);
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
    expect(await webSocketUpgrade(socketAddress, headers)).toBe(403);
  }
});

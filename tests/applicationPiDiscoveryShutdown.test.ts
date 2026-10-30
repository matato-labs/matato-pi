import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { startApplication } from '../src/server/bootstrap.js';
import { discoveryApplication } from './piDiscoveryFixture.js';

it.skipIf(process.platform === 'win32').each([
  ['success', 'SIGTERM'],
  ['error', 'SIGTERM'],
  ['silent', 'SIGTERM'],
  ['malformed', 'SIGKILL'],
  ['success', 'SIGKILL'],
] as const)(
  'discovery %s with rejected %s remains owned through HTTP failure and explicit shutdown retries',
  async (mode, signal) => {
    const fixture = await discoveryApplication(mode, signal);
    const response = await fetch(`${fixture.app.url}/api/ui/models`);
    expect(response.status).toBe(500);
    await response.text();
    const original = fixture.state();
    expect(original.args).toContain('--no-session');
    expect(original.args).not.toContain('--session');
    expect(fixture.alive()).toBe(true);
    expect(fixture.requests()).toHaveLength(1);
    await expect(fixture.pi.discoverModels()).rejects.toThrow('Previous Pi discovery termination is unconfirmed');
    expect(fixture.state().pid).toBe(original.pid);
    expect(fixture.requests()).toHaveLength(1);
    for (const attempt of [1, 2]) {
      await expect(fixture.app.close()).rejects.toThrow('background worker did not stop');
      expect(fixture.control.attempts).toBe(attempt + 1);
      expect(fixture.alive()).toBe(true);
      expect(fixture.app.services.database.sqlite.open).toBe(true);
      expect(existsSync(fixture.marker)).toBe(true);
      await expect(startApplication(fixture.options)).rejects.toThrow('Lock file is already being held');
    }
    fixture.control.denied = false;
    await fixture.app.close();
    expect(() => fixture.alive()).toThrow();
    expect(fixture.app.services.database.sqlite.open).toBe(false);
    expect(existsSync(fixture.marker)).toBe(false);
    expect((await fixture.nextOwner()).services.database.sqlite.open).toBe(true);
  },
);

it.skipIf(process.platform === 'win32')(
  'pending HTTP discovery shares one child and cleanup cancels RPC wait without waiting for its deadline',
  async () => {
    const fixture = await discoveryApplication('silent', 'SIGTERM', 60_000);
    const discover = vi.spyOn(fixture.pi, 'discoverModels');
    const first = expect(fetch(`${fixture.app.url}/api/ui/models`)).rejects.toThrow();
    const second = expect(fetch(`${fixture.app.url}/api/ui/models`)).rejects.toThrow();
    await expect.poll(() => discover.mock.calls.length).toBe(2);
    expect(discover.mock.results[0]?.value).toBe(discover.mock.results[1]?.value);
    await expect.poll(() => fixture.requests().length).toBe(1);
    const closing = fixture.app.close();
    expect(fixture.app.close()).toBe(closing);
    await expect(closing).rejects.toThrow('background worker did not stop');
    await Promise.all([first, second]);
    expect(fixture.control.attempts).toBe(1);
    expect(fixture.alive()).toBe(true);
    expect(fixture.app.services.database.sqlite.open).toBe(true);
    expect(existsSync(fixture.marker)).toBe(true);
    await expect(fixture.pi.discoverModels()).rejects.toThrow('discovery is closed');
    fixture.control.denied = false;
    await fixture.app.close();
    expect(() => fixture.alive()).toThrow();
    expect(existsSync(fixture.marker)).toBe(false);
  },
);

it.skipIf(process.platform === 'win32')(
  'pending discovery also permits confirmed shutdown without waiting for its RPC deadline',
  async () => {
    const fixture = await discoveryApplication('silent', 'SIGTERM', 60_000);
    fixture.control.denied = false;
    const request = expect(fetch(`${fixture.app.url}/api/ui/models`)).rejects.toThrow();
    await expect.poll(() => fixture.requests().length).toBe(1);
    await fixture.app.close();
    await request;
    expect(() => fixture.alive()).toThrow();
    expect(existsSync(fixture.marker)).toBe(false);
    expect((await fixture.nextOwner()).services.database.sqlite.open).toBe(true);
  },
);

it.skipIf(process.platform === 'win32').each(['success', 'error', 'silent', 'malformed'] as const)(
  'confirmed discovery cleanup on %s permits another bounded attempt without a retained child',
  async (mode) => {
    const fixture = await discoveryApplication(mode);
    fixture.control.denied = false;
    for (const attempt of [1, 2]) {
      const response = await fetch(`${fixture.app.url}/api/ui/models`);
      expect(response.status).toBe({ success: 200, error: 500, silent: 422, malformed: 500 }[mode]);
      await response.text();
      expect(() => fixture.alive()).toThrow();
      expect(fixture.requests()).toHaveLength(attempt);
    }
    await fixture.app.close();
    expect(existsSync(fixture.marker)).toBe(false);
  },
);

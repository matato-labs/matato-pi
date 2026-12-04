import { net } from 'electron';

async function readyPayload(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 4096) return false;
    chunks.push(value);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return parsed?.product === 'matato-pi' && parsed.protocol === 1 && parsed.ready === true;
}

/** Probe through Chromium, with the same proxy, certificate trust, and cookies as the window. */
export async function probeServer(origin: string): Promise<'ready' | 'offline' | 'incompatible'> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4_000);
  try {
    const response = await net.fetch(new URL('/api/ready', origin).href, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      credentials: 'include',
      bypassCustomProtocolHandlers: true,
      signal: controller.signal,
    });
    if (response.status !== 200 || !response.body) return 'incompatible';
    return (await readyPayload(response.body)) ? 'ready' : 'incompatible';
  } catch (error) {
    // Timeouts, broken certificates, and bad responses never authorize a managed start.
    return error instanceof Error && error.message === 'net::ERR_CONNECTION_REFUSED'
      ? 'offline'
      : 'incompatible';
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
}

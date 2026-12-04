import { unlink } from 'node:fs/promises';
import { connect, createServer, type Socket } from 'node:net';
import { proxyPublicWeb } from './publicProxy.ts';

// The browser has no network interface except loopback. Only its trusted worker opens this
// Unix socket. The backend accepts its reverse connections only from this gateway's address.
function forwardWorker(client: Socket): void {
  const backend = connect({ host: 'browser-control-server', port: 47631, family: 4 });
  client.on('error', () => client.destroy());
  backend.on('error', () => backend.destroy());
  client.once('close', () => backend.destroy());
  backend.once('close', () => client.destroy());
  client.pipe(backend).pipe(client);
}

const previewSocket =
  process.env.MATATO_BROWSER_HOST_PREVIEW === '1' ? '/run/matato-host-preview.sock' : undefined;

process.umask(0o077);
for (const [name, handler, maximum] of [
  ['worker', forwardWorker, 2],
  ['web', (client: Socket) => proxyPublicWeb(client, previewSocket), 256],
] as const) {
  const path = '/run/matato-browser/' + name + '.sock';
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  const listener = createServer(handler);
  listener.maxConnections = maximum;
  listener.listen(path);
}

import { unlink } from 'node:fs/promises';
import { connect, createServer, type Socket } from 'node:net';

// Forward worker control only. Browser web traffic does not pass through this gateway.
function forwardWorker(client: Socket): void {
  const backend = connect({ host: 'browser-control-server', port: 47631, family: 4 });
  client.on('error', () => client.destroy());
  backend.on('error', () => backend.destroy());
  client.once('close', () => backend.destroy());
  backend.once('close', () => client.destroy());
  client.pipe(backend).pipe(client);
}

process.umask(0o077);
const path = '/run/matato-browser/worker.sock';
await unlink(path).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
});
const listener = createServer(forwardWorker);
listener.maxConnections = 2;
listener.listen(path);

import type { IpcNetConnectOpts } from 'node:net';

export function hostPreviewTarget(
  host: string,
  port: number,
  socketPath: string | undefined,
): IpcNetConnectOpts | undefined {
  if (host.toLowerCase() !== 'preview.matato.invalid') return;
  if (!socketPath || port !== 80) throw new Error('Host preview not granted');
  return { path: socketPath };
}

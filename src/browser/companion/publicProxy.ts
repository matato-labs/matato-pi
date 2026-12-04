import { lookup } from 'node:dns/promises';
import { BlockList, connect, isIPv4, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';

import { hostPreviewTarget } from './hostPreview.ts';

// IANA non-public, special-use, documentation, multicast and reserved IPv4 ranges.
// Do not forward IPv6, UDP, BIND, arbitrary ports or a hostname to the outbound socket.
const privateAddresses = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  privateAddresses.addSubnet(address, bits);

// A deployment can assign a globally numbered CIDR to a Docker bridge.
for (const nic of Object.values(networkInterfaces()).flat()) {
  if (nic?.family === 'IPv4' && nic.cidr)
    privateAddresses.addSubnet(nic.address, Number(nic.cidr.split('/')[1]));
}

async function publicTarget(host: string, port: number) {
  const addresses = await lookup(host, { family: 4, all: true });
  const first = addresses[0];
  if (
    !first ||
    addresses.some(({ address }) => !isIPv4(address) || privateAddresses.check(address))
  )
    throw new Error('Public address required');
  return { host: first.address, port, family: 4 };
}

async function connectWeb(client: Socket, host: string, port: number, previewSocket?: string) {
  const target = hostPreviewTarget(host, port, previewSocket) ?? (await publicTarget(host, port));
  if (client.destroyed) return;
  const peer = connect(target);
  client.once('close', () => peer.destroy());
  peer.once('error', () => client.destroy());
  peer.once('close', () => client.destroy());
  peer.once('connect', () => {
    client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
    client.setTimeout(60_000);
    client.pipe(peer).pipe(client);
  });
}

function destination(packet: Buffer): { host: string; port: number } | undefined {
  if (packet.length < 5) return;
  if (!packet.subarray(0, 3).equals(Buffer.from([5, 1, 0]))) throw new Error('CONNECT required');
  const ipv4 = packet[3] === 1;
  if (![1, 3].includes(packet[3]!)) throw new Error('IPv4 or DNS required');
  const [offset, size] = ipv4 ? ([4, 4] as const) : ([5, packet[4]!] as const);
  if (packet.length < offset + size + 2) return;
  if (packet.length !== offset + size + 2) throw new Error('Invalid CONNECT');
  const bytes = packet.subarray(offset, offset + size);
  return webDestination(
    ipv4 ? [...bytes].join('.') : bytes.toString('latin1'),
    packet.readUInt16BE(offset + size),
  );
}

function webDestination(host: string, port: number): { host: string; port: number } {
  if (
    !/^(?=.{1,253}$)[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+\.?$/.test(host) ||
    ![80, 443].includes(port)
  )
    throw new Error('Public web destination required');
  return { host, port };
}

function greetingLength(packet: Buffer): number {
  if (packet.length < 2) return 0;
  const size = packet[1]! + 2;
  if (packet.length < size) return 0;
  if (packet[0] !== 5 || !packet.subarray(2, size).includes(0))
    throw new Error('Invalid SOCKS greeting');
  return size;
}

/** A SOCKS5 CONNECT subset. Pin the validated numeric address, including after redirection. */
export function proxyPublicWeb(client: Socket, previewSocket?: string): void {
  let packet = Buffer.alloc(0);
  let greeted = false;
  client.on('error', () => client.destroy());
  client.setTimeout(8000, () => client.destroy());
  const receive = (chunk: Buffer) => {
    try {
      if (packet.length + chunk.length > 512) throw new Error('Invalid handshake');
      packet = Buffer.concat([packet, chunk]);
      if (!greeted) {
        const size = greetingLength(packet);
        if (!size) return;
        greeted = true;
        client.write(Buffer.from([5, 0]));
        packet = packet.subarray(size);
      }
      const target = destination(packet);
      if (!target) return;
      client.pause();
      client.off('data', receive);
      void connectWeb(client, target.host, target.port, previewSocket).catch(() =>
        client.destroy(),
      );
    } catch {
      client.destroy();
    }
  };
  client.on('data', receive);
}

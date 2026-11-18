import { isIP } from 'node:net';
import type { IncomingMessage, OutgoingHttpHeaders } from 'node:http';

export interface EgressTarget {
  hostname: string;
  authority: string;
  port: 80 | 443;
  path: string;
}

const ipv4Denied = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['168.63.129.16', 32], // Azure platform services.
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.80.8.124', 32], // Equinix Metal metadata.
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const;

function ipv4Number(address: string): bigint {
  return address.split('.').reduce((value, octet) => (value << 8n) | BigInt(octet), 0n);
}

function ipv6Number(address: string): bigint {
  const [left, right] = address.split('::');
  const start = left ? left.split(':') : [];
  const end = right ? right.split(':') : [];
  const parts =
    right === undefined
      ? start
      : [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end];
  return parts.reduce((value, part) => (value << 16n) | BigInt(`0x${part}`), 0n);
}

function inPrefix(value: bigint, base: bigint, bits: number, width: number): boolean {
  return value >> BigInt(width - bits) === base >> BigInt(width - bits);
}

export function addressKey(address: string): string {
  const family = isIP(address);
  if (family === 4) return `4:${ipv4Number(address)}`;
  if (family === 6 && !address.includes('.') && !address.includes('%'))
    return `6:${ipv6Number(address)}`;
  throw new Error('Invalid address');
}

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const value = ipv4Number(address);
    return !ipv4Denied.some(([base, bits]) => inPrefix(value, ipv4Number(base), bits, 32));
  }
  if (isIP(address) !== 6 || address.includes('.') || address.includes('%')) return false;
  return isPublicIpv6(ipv6Number(address));
}

function isPublicIpv6(value: bigint): boolean {
  // Only ordinary global unicast is supported; translation, mapped and transition ranges fail closed.
  return (
    inPrefix(value, ipv6Number('2000::'), 3, 128) &&
    !inPrefix(value, ipv6Number('2001::'), 23, 128) &&
    !inPrefix(value, ipv6Number('2001:db8::'), 32, 128) &&
    !inPrefix(value, ipv6Number('2002::'), 16, 128) &&
    !inPrefix(value, ipv6Number('3ffe::'), 16, 128) &&
    !inPrefix(value, ipv6Number('3fff::'), 20, 128)
  );
}

export function canonicalHost(input: string): string {
  if (!input || input.length > 253 || /[^a-zA-Z0-9.:[\]-]/.test(input))
    throw new Error('Invalid host');
  if (input.startsWith('[') && input.endsWith(']') && isIP(input.slice(1, -1)) === 6) {
    return new URL(`http://${input}`).hostname.slice(1, -1);
  }
  if (isIP(input) === 4) return input;
  return canonicalDnsHost(input);
}

function canonicalDnsHost(input: string): string {
  const host = input.toLowerCase();
  const labels = host.split('.');
  if (labels.length < 2 || /^[0-9.]+$/.test(host) || !/^[a-z]/i.test(labels.at(-1) ?? ''))
    throw new Error('Invalid DNS host');
  if (labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    throw new Error('Invalid DNS host');
  return host;
}

function authority(input: string, port: 80 | 443, explicitPort: boolean): EgressTarget {
  const match = /^(\[[a-fA-F0-9:.]+\]|[a-zA-Z0-9.-]+)(?::([0-9]+))?$/.exec(input);
  if (!match || (explicitPort && !match[2]) || (match[2] && match[2] !== String(port)))
    throw new Error('Invalid authority');
  const hostname = canonicalHost(match[1]);
  const host = isIP(hostname) === 6 ? `[${hostname}]` : hostname;
  return { hostname, authority: `${host}${port === 443 ? ':443' : ''}`, port, path: '/' };
}

export function parseTarget(request: IncomingMessage, tunnel: boolean): EgressTarget {
  const url = request.url ?? '';
  if (request.httpVersion !== '1.1' || /[^\x21-\x7e]|[\\#]/.test(url))
    throw new Error('Invalid request target');
  const target = tunnel ? authority(url, 443, true) : parseHttpTarget(url, request.method);
  validateHeaders(request);
  validateTargetHeaders(request, target, tunnel);
  return target;
}

function parseHttpTarget(url: string, method: string | undefined): EgressTarget {
  const match = /^http:\/\/([^/?]+)([/?].*)?$/.exec(url);
  if (!match || !/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method ?? ''))
    throw new Error('Unsupported request');
  const target = authority(match[1], 80, false);
  const path = match[2] ?? '/';
  target.path = path.startsWith('?') ? `/${path}` : path;
  return target;
}

function validateTargetHeaders(
  request: IncomingMessage,
  target: EgressTarget,
  tunnel: boolean,
): void {
  const host = request.headers.host;
  if (!host || authority(host, target.port, tunnel).hostname !== target.hostname)
    throw new Error('Host mismatch');
  if (tunnel && (request.headers['content-length'] || request.headers['transfer-encoding']))
    throw new Error('CONNECT body');
}

function validateHeaderNames(rawHeaders: Array<string>): void {
  if (rawHeaders.length > 200) throw new Error('Too many headers');
  const names = new Set<string>();
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index].toLowerCase();
    if (names.has(name)) throw new Error('Duplicate header');
    names.add(name);
  }
}

function validateHeaders(request: IncomingMessage): void {
  validateHeaderNames(request.rawHeaders);
  if (request.headers.expect || request.headers.upgrade || request.headers.trailer)
    throw new Error('Unsupported header');
  if (request.headers['transfer-encoding'] && request.headers['transfer-encoding'] !== 'chunked')
    throw new Error('Invalid transfer encoding');
  const connection = (request.headers.connection ?? '')
    .toLowerCase()
    .split(',')
    .map((name) => name.trim());
  if (connection.some((name) => ['host', 'content-length', 'transfer-encoding'].includes(name)))
    throw new Error('Ambiguous framing');
}

function shouldBlockHeader(name: string, blocked: Set<string>, request: boolean): boolean {
  return (
    blocked.has(name) ||
    name.startsWith('proxy-') ||
    name.startsWith('x-forwarded-') ||
    (request && name === 'authorization')
  );
}

export function forwardHeaders(message: IncomingMessage, request: boolean): OutgoingHttpHeaders {
  const blocked = new Set([
    'connection',
    'keep-alive',
    'transfer-encoding',
    'te',
    'trailer',
    'upgrade',
    'proxy-connection',
    'via',
    'forwarded',
  ]);
  for (const name of (message.headers.connection ?? '').toLowerCase().split(','))
    blocked.add(name.trim());
  const result: OutgoingHttpHeaders = Object.create(null);
  for (let index = 0; index < message.rawHeaders.length; index += 2) {
    const name = message.rawHeaders[index].toLowerCase();
    if (shouldBlockHeader(name, blocked, request)) continue;
    const value = message.rawHeaders[index + 1];
    const previous = result[name];
    result[name] =
      previous === undefined
        ? value
        : [...(Array.isArray(previous) ? previous : [String(previous)]), value];
  }
  result.connection = 'close';
  return result;
}

import { Resolver } from 'node:dns/promises';
import { connect, isIP, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';

import { addressKey, isPublicAddress } from './egressPolicy.ts';

export interface EgressAddress {
  address: string;
  family: 4 | 6;
}

// Internal network boundary. The production entrypoint never accepts a replacement transport or policy.
export interface EgressNetwork {
  resolve(hostname: string, signal: AbortSignal): Promise<Array<EgressAddress>>;
  connect(address: EgressAddress, port: 80 | 443): Socket;
  interfaceAddresses(): Array<string>;
}

async function resolve(hostname: string, signal: AbortSignal): Promise<Array<EgressAddress>> {
  signal.throwIfAborted();
  const family = isIP(hostname);
  if (family === 4 || family === 6) return [{ address: hostname, family }];
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const [v4, v6] = await Promise.all([
      resolver.resolve4(hostname).catch(noRecords),
      resolver.resolve6(hostname).catch(noRecords),
    ]);
    signal.throwIfAborted();
    return [
      ...v4.map((address): EgressAddress => ({ address, family: 4 })),
      ...v6.map((address): EgressAddress => ({ address, family: 6 })),
    ];
  } finally {
    resolver.cancel();
    signal.removeEventListener('abort', cancel);
  }
}

function noRecords(error: NodeJS.ErrnoException): Array<string> {
  if (error.code === 'ENODATA' || error.code === 'ENOTFOUND') return [];
  throw error;
}

export const productionNetwork: EgressNetwork = {
  resolve,
  connect: ({ address, family }, port) => connect({ host: address, family, port }),
  interfaceAddresses: () =>
    Object.values(networkInterfaces()).flatMap((entries) =>
      (entries ?? []).map((entry) => entry.address),
    ),
};

function checkedAnswers(answers: Array<EgressAddress>): Array<EgressAddress> {
  if (
    !answers.length ||
    answers.length > 64 ||
    answers.some(({ address, family }) => isIP(address) !== family)
  )
    throw new Error('Invalid DNS answer set');
  return answers;
}

export async function ingressAddresses(
  hosts: Array<string>,
  network: EgressNetwork,
  signal: AbortSignal,
): Promise<Set<string>> {
  const answers = await Promise.all(hosts.map((host) => network.resolve(host, signal)));
  signal.throwIfAborted();
  return new Set(
    answers.flatMap((set) => checkedAnswers(set).map(({ address }) => addressKey(address))),
  );
}

export interface TargetResolutionContext {
  deniedHosts: Array<string>;
  knownIngress: Set<string>;
  network: EgressNetwork;
}

export async function resolveTarget(
  hostname: string,
  { deniedHosts, knownIngress, network }: TargetResolutionContext,
  signal: AbortSignal,
): Promise<EgressAddress> {
  if (deniedHosts.includes(hostname)) throw new Error('Denied ingress host');
  if (knownIngress.size > 256) throw new Error('Ingress address capacity reached');
  const [answers, ingress] = await Promise.all([
    network.resolve(hostname, signal),
    ingressAddresses(deniedHosts, network, signal),
  ]);
  signal.throwIfAborted();
  // Keep observed ingress IPs denied after later DNS rotations, without an unbounded history.
  for (const address of ingress) {
    knownIngress.add(address);
    if (knownIngress.size > 256) throw new Error('Ingress address capacity reached');
  }
  const local = new Set(network.interfaceAddresses().map(addressKey));
  const checked = checkedAnswers(answers);
  if (
    checked.some(
      ({ address }) =>
        !isPublicAddress(address) ||
        local.has(addressKey(address)) ||
        knownIngress.has(addressKey(address)),
    )
  )
    throw new Error('Denied address set');
  return checked[0];
}

export async function withDeadline<T>(
  milliseconds: number,
  parent: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const timer = setTimeout(() => controller.abort(), milliseconds);
  let abort = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new Error('Egress operation cancelled'));
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([run(signal), cancelled]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    controller.abort();
  }
}

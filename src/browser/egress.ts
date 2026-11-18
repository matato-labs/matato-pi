import { productionNetwork } from './egressNetwork.ts';
import { startGateway } from './egressServer.ts';

export interface EgressLimits {
  maxClients: number;
  dnsTimeoutMs: number;
  connectTimeoutMs: number;
  headerTimeoutMs: number;
  idleTimeoutMs: number;
  lifetimeMs: number;
}

export interface EgressGatewayOptions {
  /** Absolute socket path in an existing, real, caller-owned mode-700 directory. */
  socketPath: string;
  /** Required, nonempty complete Matato ingress hosts, without scheme or port; bracket IPv6 literals. */
  deniedHosts: Array<string>;
  /** Optional smaller bounds. Values cannot exceed the production defaults. */
  limits?: Partial<EgressLimits>;
}

export interface EgressGateway {
  close(): Promise<void>;
}

/** Host-side gateway only. A separate fail-closed network namespace must prevent direct browser egress. */
export function startEgressGateway(options: EgressGatewayOptions): Promise<EgressGateway> {
  return startGateway(options, productionNetwork);
}

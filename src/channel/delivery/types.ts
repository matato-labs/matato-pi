import type { ChannelsRepository, Delivery, DeliveryPart, ProviderResult } from '../types.js';

export type DeliveryOutcome = ProviderResult;

export type DeliveryRepository = Pick<
  ChannelsRepository,
  | 'transaction'
  | 'listDeliveries'
  | 'getDelivery'
  | 'updateDelivery'
  | 'getConnection'
  | 'updateConnection'
  | 'getBinding'
  | 'listBindings'
>;

export interface DeliveryWorkerDependencies {
  repository: DeliveryRepository;
  // Synchronous preflight; the transport must recheck fresh pinned credentials.
  authorize(delivery: Delivery): 'authorized' | 'deferred' | 'revoked';
  // One request, pinned credentials, no retries. Abort must cancel the transport.
  send(delivery: Delivery, part: DeliveryPart, signal: AbortSignal): Promise<DeliveryOutcome>;
  now?: () => Date;
  onError?: (error: Error) => void;
}

export interface DeliveryWorker {
  start(): Promise<void>;
  stop(): Promise<void>;
  tick(): Promise<void>;
  recover(): void;
}

import type { ChannelsRepository } from '../types.ts';

import type { Delivery, DeliveryPart } from './records.ts';

import type { ProviderResult } from '../providerTypes.ts';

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

  /**
   * Checks cached pinned authority synchronously before transport dispatch.
   * @param delivery - Delivery whose route and credentials must remain current.
   * @returns Authorized, deferred until preflight, or permanently revoked state.
   */
  authorize(delivery: Delivery): 'authorized' | 'deferred' | 'revoked';

  /**
   * Sends one part with fresh pinned credentials and no internal retries.
   * @param delivery - Persisted delivery and destination snapshot.
   * @param part - Durably claimed part and attempt.
   * @param signal - Cancellation signal that the transport must honor.
   * @returns Provider receipt or safe failure outcome.
   */
  send(delivery: Delivery, part: DeliveryPart, signal: AbortSignal): Promise<DeliveryOutcome>;

  /**
   * Supplies timestamps and cooldown comparisons.
   * @returns Current time.
   */
  now?: () => Date;

  /**
   * Reports a worker fault without persistence or provider exception details.
   * @param error - Sanitized delivery_worker_failed error.
   */
  onError?: (error: Error) => void;
}

export interface DeliveryWorker {
  /**
   * Aborts selected sends and drains their workers and transports.
   * @param ids - Already-cancelled delivery IDs.
   * @returns Resolves after all selected work settles.
   * @throws {Error} If outcome persistence fails.
   */
  cancel(ids: Array<number>): Promise<void>;

  /**
   * Scans immediately and starts timed scans without waiting for transport.
   * @returns Resolves after the first scan is scheduled.
   * @throws {Error} If the worker is faulted or persistence fails.
   */
  start(): Promise<void>;

  /**
   * Aborts active sends and waits for durable uncertainty recording.
   * @returns Resolves after owned send tasks settle.
   * @throws {Error} If persistence fails during shutdown.
   */
  stop(): Promise<void>;

  /**
   * Scans eligible deliveries and waits for current bounded sends.
   * @returns Resolves after active send tasks finish.
   * @throws {Error} If the worker is faulted or persistence fails.
   */
  tick(): Promise<void>;

  /**
   * Marks interrupted non-conversation sends uncertain without replaying them.
   * @throws {Error} If sends are active or persistence fails.
   */
  recover(): void;
}

import type { ScheduledAutomation as Automation, AutomationConfig } from './types.js';

export type WatcherOptions = {
  /**
   * Install a changed automation configuration.
   * @param automations - The complete replacement job list.
   */
  replace: (automations: Array<Automation>) => void;

  /**
   * Notify consumers after a changed configuration is installed.
   */
  onReload: () => void;

  /**
   * Report a reload failure without discarding installed schedules.
   * @param message - The failure description.
   */
  onError: (message: string) => void;

  configPath?: string;

  /**
   * Load the latest automation configuration.
   * @returns The configuration to compare with the previous successful load.
   */
  load: () => Promise<AutomationConfig>;

  pollMs?: number;
};

/**
 * Create a serialized polling watcher that retains the last successful configuration.
 * @param options - The configuration loader, replacement callback, and polling settings.
 * @returns The watcher control API.
 */
export function createWatcher(options: WatcherOptions): {
  /**
   * Start the polling timer and await the first load.
   */
  start: () => Promise<void>;

  /**
   * Load and install changed configuration, reporting each distinct failure.
   */
  poll: () => Promise<void>;

  /**
   * Stop polling and ignore pending reload results.
   */
  stop: () => void;
} {
  const path = options.configPath ?? 'database:automations';
  const load = options.load;
  let content: string | undefined;
  let lastError: string | undefined;
  let polling = false;
  let stopped = false;
  let interval: ReturnType<typeof setInterval> | undefined;
  const poll = async (): Promise<void> => {
    if (stopped || polling) return;

    polling = true;

    try {
      const config = await load();

      if (stopped) return;

      const nextContent = JSON.stringify(config);

      if (nextContent === content) {
        lastError = undefined;

        return;
      }

      options.replace(config.automations);
      content = nextContent;
      lastError = undefined;
      options.onReload();
    } catch (error) {
      if (stopped) return;

      const message = `Could not reload ${path}: ${String(error)}`;

      if (message !== lastError) options.onError(message);

      lastError = message;
    } finally {
      polling = false;
    }
  };

  return {
    /**
     * Start the polling timer and await the first load.
     */
    async start() {
      if (stopped || interval) return;
      // Keep this referenced: an empty/missing config must not exit the worker.

      interval = setInterval(() => void poll(), options.pollMs ?? 5_000);
      await poll();
    },

    /**
     * Load and install changed configuration, reporting each distinct failure.
     */
    poll,

    /**
     * Stop polling and ignore pending reload results.
     */
    stop() {
      stopped = true;
      if (interval) clearInterval(interval);

      interval = undefined;
    },
  };
}

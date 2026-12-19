import type { BrowserService } from '../../domain/browser/index.ts';
import type { WebhooksService } from '../../domain/webhooks/index.ts';
import type { AgentsService } from '../../domain/agents/index.ts';
import type { AutomationsService } from '../../domain/automations/index.ts';
import type { BotMessages } from '../../domain/botMessages/index.ts';
import type { Sessions } from '../../domain/sessions/index.ts';
import type { SettingsService } from '../../domain/settings/index.ts';
import type { Channels } from '../../channel/index.ts';
import type { Bridge } from '../security.ts';
import type { DecisionService } from '../../domain/decisions/index.ts';
import type { SpeechService } from '../../domain/speech/index.ts';

export interface Diagnostics {
  status: string;
  uptime_seconds: number;
  version?: string;
  memory?: { rss: number; heap_used: number; heap_total: number };
  sessions: { active: number; total: number };
  workers: Array<{ name: string; state: string; pending?: number; last_error?: string | null }>;
  logs: Array<{ timestamp: string; level: string; message: string }>;
  metrics?: Array<{ name: string; value: number; unit?: string }>;
  database?: { status: string; size_bytes?: number };
  telemetry?: { enabled: boolean; status?: string };
}

export interface ApiServices {
  paths: ReturnType<typeof import('../paths.ts').applicationPaths>;
  subscribeCompletions(notify: (turnId: string) => void): () => void;
  agents: AgentsService;
  /** Mark a bot deleted after shutdown, retaining its records and files. */
  deleteAgent(id: number): Promise<void>;
  automations: AutomationsService;
  webhooks: WebhooksService;
  settings: SettingsService;
  sessions: Sessions;
  botMessages: BotMessages;
  channels: Channels;
  browser: BrowserService;
  decisions: DecisionService;
  speech: SpeechService;
  browserOrigin?: string;
  bridge: Bridge;
  diagnostics: {
    /**
     * Collect the current application diagnostics for the API response.
     * @returns Diagnostics immediately or through a promise.
     */
    snapshot(): Diagnostics | Promise<Diagnostics>;

    /**
     * Report an API failure through application diagnostics.
     * @param error - Failure to record; not sent directly to clients.
     * @returns Nothing; records the failure through the configured reporter.
     */
    reportError(error: Error): void;
  };
}

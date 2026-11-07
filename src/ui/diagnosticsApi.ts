import { request } from './apiRequest.ts';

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

export const diagnosticsApi = {
  /** Read runtime health, workers, metrics, and recent logs. */
  diagnostics: () => request<Diagnostics>('/api/ui/diagnostics'),
};

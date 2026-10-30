import type { Agent } from '../agents/index.js';

export type Automation = {
  id: number;
  agent_id: number;
  session_id: string;
  job_name: string;
  enabled: boolean;
  schedule: string;
  user_prompt: string;
  can_overlap: boolean;
  inserted_at: string;
  updated_at: string;
};
export type AutomationInput = {
  agent_id?: number | null;
  session_id?: string | null;
  job_name?: string | null;
  enabled?: boolean | null;
  schedule?: string | null;
  user_prompt?: string | null;
  can_overlap?: boolean | null;
};
export type AutomationAttributes = Pick<
  Automation,
  'agent_id' | 'job_name' | 'enabled' | 'schedule' | 'user_prompt' | 'can_overlap'
>;
export type AutomationsRepository = {
  list(): Array<Automation>;
  get(id: number): Automation | null;
  createWithSession(attributes: AutomationAttributes): Automation;
  update(id: number, attributes: AutomationAttributes): Automation;
  delete(id: number): Automation | null;
};
export type AutomationSessionsPort = {
  runAutomation(agentId: number, sessionId: string, prompt: string): Promise<void>;
};
export type AutomationAgentsPort = { get(id: number): Agent | null };
export type AutomationsOptions = {
  repository: AutomationsRepository;
  agents: AutomationAgentsPort;
  sessions: AutomationSessionsPort;
  onChanged?: () => void;
};

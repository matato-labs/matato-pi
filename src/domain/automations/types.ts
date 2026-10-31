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
  /**
   * List stored automation jobs.
   * @returns The automation records.
   */
  list(): Array<Automation>;

  /**
   * Find an automation by ID.
   * @param id - The automation ID.
   * @returns The automation, or null when absent.
   */
  get(id: number): Automation | null;

  /**
   * Create an automation and its owned session atomically.
   * @param attributes - The validated job attributes.
   * @returns The automation with its session ID.
   */
  createWithSession(attributes: AutomationAttributes): Automation;

  /**
   * Update editable job attributes without changing session ownership.
   * @param id - The automation ID.
   * @param attributes - The validated replacement attributes.
   * @returns The updated automation.
   */
  update(id: number, attributes: AutomationAttributes): Automation;

  /**
   * Remove an automation by ID.
   * @param id - The automation ID.
   * @returns The removed automation, or null when absent.
   */
  delete(id: number): Automation | null;
};

export type AutomationSessionsPort = {
  /**
   * Run a job prompt in its owned session and wait for completion.
   * @param agentId - The owning agent ID.
   * @param sessionId - The automation session ID.
   * @param prompt - The prompt to execute.
   * @throws An error if ownership is invalid or execution does not complete.
   */
  runAutomation(agentId: number, sessionId: string, prompt: string): Promise<void>;
};

export type AutomationAgentsPort = {
  /**
   * Find an agent for automation ownership validation.
   * @param id - The agent ID.
   * @returns The agent, or null when absent.
   */
  get(id: number): Agent | null;
};

export type AutomationsOptions = {
  repository: AutomationsRepository;
  agents: AutomationAgentsPort;
  sessions: AutomationSessionsPort;

  /**
   * Notify consumers after a job mutation.
   */
  onChanged?: () => void;
};

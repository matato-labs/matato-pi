import { DomainError, ValidationError, type ValidationErrors } from '../settings/index.js';
import { validSchedule } from './runtime.js';
import type {
  Automation,
  AutomationInput,
  AutomationAttributes,
  AutomationAgentsPort,
  AutomationsOptions,
} from './types.js';
export type {
  Automation,
  AutomationInput,
  AutomationAttributes,
  AutomationsRepository,
  AutomationSessionsPort,
  AutomationAgentsPort,
  AutomationsOptions,
} from './types.js';

const field = <T>(value: T | undefined, fallback: T): T => (value === undefined ? fallback : value);
function normalizedAttributes(input: AutomationInput, current?: Automation) {
  return {
    agent_id: field(input.agent_id, current?.agent_id ?? null),
    job_name: field(input.job_name, current?.job_name ?? '') ?? '',
    schedule: field(input.schedule, current?.schedule ?? '') ?? '',
    user_prompt: field(input.user_prompt, current?.user_prompt ?? '') ?? '',
    enabled: field(input.enabled, current?.enabled ?? true),
    can_overlap: field(input.can_overlap, current?.can_overlap ?? false),
  };
}
function validateAgent(
  agentId: number | null,
  agents: AutomationAgentsPort,
  errors: ValidationErrors,
  current?: Automation,
): void {
  if (agentId === null) errors.agent_id = ["can't be blank"];
  else if (!agents.get(agentId)) errors.agent_id = ['does not exist'];
  if (current && agentId !== current.agent_id)
    errors.agent_id = ['cannot be changed', ...(errors.agent_id ?? [])];
}
function validateRequired(
  next: ReturnType<typeof normalizedAttributes>,
  errors: ValidationErrors,
): void {
  for (const key of ['job_name', 'schedule', 'user_prompt'] as const)
    if (!next[key].trim()) errors[key] = ["can't be blank"];
  if (next.enabled === null) errors.enabled = ["can't be blank"];
  if (next.can_overlap === null) errors.can_overlap = ["can't be blank"];
  if (next.schedule.trim() && !validSchedule(next.schedule)) errors.schedule = ['is invalid'];
}
function attributes(
  input: AutomationInput,
  agents: AutomationAgentsPort,
  current?: Automation,
): AutomationAttributes {
  const next = normalizedAttributes(input, current);
  const errors: ValidationErrors = {};
  validateAgent(next.agent_id, agents, errors, current);
  validateRequired(next, errors);
  if (
    Object.keys(errors).length ||
    next.agent_id === null ||
    next.enabled === null ||
    next.can_overlap === null
  )
    throw new ValidationError(errors);
  // session_id is intentionally not cast: ownership is immutable, including attempts to spoof it.
  return { ...next, agent_id: next.agent_id, enabled: next.enabled, can_overlap: next.can_overlap };
}

export function createAutomationsService({
  repository,
  agents,
  sessions,
  onChanged = () => {},
}: AutomationsOptions) {
  const changed = (automation: Automation): Automation => {
    onChanged();
    return automation;
  };
  const getRequired = (id: number): Automation => {
    const automation = repository.get(id);
    if (!automation) throw new DomainError('not_found', 'Automation not found');
    return automation;
  };
  return {
    list: () => repository.list(),
    get: (id: number) => repository.get(id),
    create: (input: AutomationInput): Automation =>
      changed(repository.createWithSession(attributes(input, agents))),
    update: (id: number, input: AutomationInput): Automation =>
      changed(repository.update(id, attributes(input, agents, getRequired(id)))),
    delete(id: number): Automation {
      const automation = repository.delete(id);
      if (!automation) throw new DomainError('not_found', 'Automation not found');
      return changed(automation);
    },
    async run(input: Automation | number): Promise<void> {
      const automation = typeof input === 'number' ? getRequired(input) : input;
      const agent = agents.get(automation.agent_id);
      if (!agent || agent.archived_at)
        throw new DomainError('archived', 'Agent is archived or missing');
      await sessions.runAutomation(
        automation.agent_id,
        automation.session_id,
        automation.user_prompt,
      );
    },
  };
}
export type AutomationsService = ReturnType<typeof createAutomationsService>;
export { createAutomationRuntime, validSchedule } from './runtime.js';
export type { AutomationRuntimeOptions } from './runtime.js';
export type { Schedule, ScheduleFactory } from './matato/scheduler.js';

import { isValidAvatarReference } from '../../shared/avatars.ts';

import {
  DomainError,
  textLength,
  validateOverrides,
  ValidationError,
  type ValidationErrors,
  type ThinkingLevel,
} from '../settings/index.ts';

export type BotGroup = { id: number; name: string };

export type Agent = {
  id: number;
  name: string;
  role: string | null;
  avatar_ref: string | null;
  instructions: string;
  bot_group_id: number | null;
  is_main: boolean;
  model: string | null;
  thinking_level: ThinkingLevel | null;
  archived_at: string | null;
  deleted_at: string | null;
  inserted_at: string;
  updated_at: string;
};

export type AgentInput = {
  name?: string | null;
  role?: string | null;
  avatar_ref?: string | null;
  instructions?: string | null;
  bot_group_id?: number | null;
  is_main?: boolean;
  model?: string | null;
  thinking_level?: string | null;
};

export type AgentAttributes = Pick<
  Agent,
  | 'name'
  | 'role'
  | 'avatar_ref'
  | 'instructions'
  | 'model'
  | 'thinking_level'
  | 'bot_group_id'
  | 'is_main'
>;

export type AgentsRepository = {
  listGroups(): Array<BotGroup>;
  getGroup(id: number): BotGroup | null;
  createGroup(name: string): BotGroup;

  /**
   * List agents, optionally including archived agents.
   * @param includeArchived - Whether to include archived agents.
   * @returns The matching agents.
   */
  list(includeArchived: boolean): Array<Agent>;

  /**
   * Find an agent by its database ID.
   * @param id - The agent ID.
   * @returns The agent, or null when absent.
   */
  get(id: number): Agent | null;

  /**
   * Persist a new agent with validated attributes.
   * @param attributes - The validated agent attributes.
   * @returns The created agent.
   */
  create(attributes: AgentAttributes): Agent;

  /**
   * Replace editable attributes of an existing agent.
   * @param id - The agent ID.
   * @param attributes - The validated replacement attributes.
   * @returns The updated agent.
   */
  update(id: number, attributes: AgentAttributes): Agent;

  /**
   * Archive an agent without deleting its history.
   * @param id - The agent ID.
   * @returns The archived agent.
   */
  archive(id: number): Agent;
};

const normalizeText = (value: string | null | undefined, fallback: string | null): string | null =>
  value === undefined ? fallback : value?.trim() || null;

const normalizeThinking = (
  value: string | null | undefined,
  fallback: string | null,
): string | null => (value === undefined ? fallback : value?.trim() ? value : null);

function normalizedAttributes(input: AgentInput, current?: Agent) {
  return {
    name: normalizeText(input.name, current?.name ?? '') ?? '',
    role: normalizeText(input.role, current?.role ?? null),
    avatar_ref: normalizeText(input.avatar_ref, current?.avatar_ref ?? null),
    instructions:
      input.instructions === undefined ? (current?.instructions ?? '') : (input.instructions ?? ''),
    model: normalizeText(input.model, current?.model ?? null),
    thinking_level: normalizeThinking(input.thinking_level, current?.thinking_level ?? null),
    bot_group_id:
      input.bot_group_id === undefined ? (current?.bot_group_id ?? null) : input.bot_group_id,
    is_main: input.is_main === undefined ? (current?.is_main ?? false) : input.is_main,
  };
}

function validateOrganization(
  repository: AgentsRepository,
  agent: Pick<AgentAttributes, 'bot_group_id' | 'is_main'>,
  errors: ValidationErrors,
) {
  if (
    agent.bot_group_id !== null &&
    (!Number.isSafeInteger(agent.bot_group_id) ||
      agent.bot_group_id < 1 ||
      !repository.getGroup(agent.bot_group_id))
  )
    errors.bot_group_id = ['is invalid'];

  if (typeof agent.is_main !== 'boolean') errors.is_main = ['is invalid'];
}

function attributes(
  repository: AgentsRepository,
  input: AgentInput,
  current?: Agent,
): AgentAttributes {
  const normalized = normalizedAttributes(input, current);
  const errors: ValidationErrors = {};

  if (!normalized.name) errors.name = ["can't be blank"];

  if (textLength(normalized.name) > 120) errors.name = ['should be at most %{count} character(s)'];

  if (normalized.role && textLength(normalized.role) > 80)
    errors.role = ['must be at most 80 characters'];

  if (!isValidAvatarReference(normalized.avatar_ref)) errors.avatar_ref = ['choose a valid avatar'];

  if (new TextEncoder().encode(normalized.instructions).byteLength > 65_536)
    errors.instructions = ['should be at most %{count} byte(s)'];

  validateOrganization(repository, normalized, errors);

  validateOverrides(normalized, errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);

  return { ...normalized, thinking_level: normalized.thinking_level as ThinkingLevel | null };
}

function groupName(repository: AgentsRepository, name: string): string {
  const normalized = name.trim();
  const key = normalized.toLowerCase();

  if (!normalized || textLength(normalized) > 80 || ['main bots', 'ungrouped'].includes(key))
    throw new ValidationError({ name: ['is invalid'] });

  if (repository.listGroups().some((group) => group.name.toLowerCase() === key))
    throw new ValidationError({ name: ['has already been taken'] });

  return normalized;
}

/**
 * Create the agent validation and persistence API.
 * @param options - The repository and optional change notification callback.
 * @returns The agent service.
 */
export function createAgentsService({
  repository,
  onChanged = () => {},
}: {
  repository: AgentsRepository;

  /**
   * Notify consumers after a successful change.
   */
  onChanged?: () => void;
}) {
  const requireAgent = (id: number): Agent => {
    const agent = repository.get(id);

    if (!agent) throw new DomainError('not_found', 'Agent not found');

    return agent;
  };
  const changed = (agent: Agent): Agent => {
    onChanged();

    return agent;
  };

  return {
    listGroups: (): Array<BotGroup> => repository.listGroups(),

    createGroup(name: string): BotGroup {
      const group = repository.createGroup(groupName(repository, name));

      onChanged();

      return group;
    },

    /**
     * List active agents unless archived agents are requested.
     * @param options - The optional archived-agent filter.
     * @returns The matching agents.
     */
    list: ({ includeArchived = false }: { includeArchived?: boolean } = {}): Array<Agent> =>
      repository.list(includeArchived),

    /**
     * Look up an agent when an ID is available.
     * @param id - The agent ID, or null to skip lookup.
     * @returns The agent, or null when absent.
     */
    get: (id: number | null): Agent | null => (id === null ? null : repository.get(id)),

    /**
     * Validate and save a new agent, then notify listeners.
     * @param input - The proposed agent attributes.
     * @returns The created agent.
     * @throws ValidationError if the attributes are invalid.
     */
    create: (input: AgentInput): Agent => changed(repository.create(attributes(repository, input))),

    /**
     * Validate and update an agent, then notify listeners.
     * @param id - The agent ID.
     * @param input - The attributes to change.
     * @returns The updated agent.
     * @throws DomainError if absent; ValidationError if attributes are invalid.
     */
    update: (id: number, input: AgentInput): Agent =>
      changed(repository.update(id, attributes(repository, input, requireAgent(id)))),

    /**
     * Archive an existing agent and notify listeners.
     * @param id - The agent ID.
     * @returns The archived agent.
     * @throws DomainError if the agent does not exist.
     */
    archive(id: number): Agent {
      requireAgent(id);

      return changed(repository.archive(id));
    },

    /**
     * Require an existing, nonarchived agent.
     * @param id - The agent ID.
     * @returns The active agent.
     * @throws DomainError if the agent is missing or archived.
     */
    requireActive(id: number): Agent {
      const agent = repository.get(id);

      if (!agent || agent.archived_at)
        throw new DomainError('archived', 'Agent is archived or missing');

      return agent;
    },
  };
}

export type AgentsService = ReturnType<typeof createAgentsService>;

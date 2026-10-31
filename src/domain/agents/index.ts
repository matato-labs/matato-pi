import {
  DomainError,
  textLength,
  validateOverrides,
  ValidationError,
  type ValidationErrors,
  type ThinkingLevel,
} from '../settings/index.js';

export type Agent = {
  id: number;
  name: string;
  avatar_ref: string | null;
  instructions: string;
  model: string | null;
  thinking_level: ThinkingLevel | null;
  archived_at: string | null;
  inserted_at: string;
  updated_at: string;
};
export type AgentInput = {
  name?: string | null;
  avatar_ref?: string | null;
  instructions?: string | null;
  model?: string | null;
  thinking_level?: string | null;
};
export type AgentAttributes = Pick<
  Agent,
  'name' | 'avatar_ref' | 'instructions' | 'model' | 'thinking_level'
>;
export type AgentsRepository = {
  list(includeArchived: boolean): Array<Agent>;
  get(id: number): Agent | null;
  create(attributes: AgentAttributes): Agent;
  update(id: number, attributes: AgentAttributes): Agent;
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
    avatar_ref: normalizeText(input.avatar_ref, current?.avatar_ref ?? null),
    instructions:
      input.instructions === undefined ? (current?.instructions ?? '') : (input.instructions ?? ''),
    model: normalizeText(input.model, current?.model ?? null),
    thinking_level: normalizeThinking(input.thinking_level, current?.thinking_level ?? null),
  };
}
function attributes(input: AgentInput, current?: Agent): AgentAttributes {
  const normalized = normalizedAttributes(input, current);
  const errors: ValidationErrors = {};
  if (!normalized.name) errors.name = ["can't be blank"];
  if (textLength(normalized.name) > 120) errors.name = ['should be at most %{count} character(s)'];
  if (
    normalized.avatar_ref &&
    (textLength(normalized.avatar_ref) > 3 || !/^[\p{L}\p{N}]+$/u.test(normalized.avatar_ref))
  )
    errors.avatar_ref = ['use up to three letters or numbers for avatar initials'];
  if (new TextEncoder().encode(normalized.instructions).byteLength > 65_536)
    errors.instructions = ['should be at most %{count} byte(s)'];
  validateOverrides(normalized, errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { ...normalized, thinking_level: normalized.thinking_level as ThinkingLevel | null };
}

export function createAgentsService({
  repository,
  onChanged = () => {},
}: {
  repository: AgentsRepository;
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
    list: ({ includeArchived = false }: { includeArchived?: boolean } = {}): Array<Agent> =>
      repository.list(includeArchived),
    get: (id: number | null): Agent | null => (id === null ? null : repository.get(id)),
    create: (input: AgentInput): Agent => changed(repository.create(attributes(input))),
    update: (id: number, input: AgentInput): Agent =>
      changed(repository.update(id, attributes(input, requireAgent(id)))),
    archive(id: number): Agent {
      requireAgent(id);
      return changed(repository.archive(id));
    },
    requireActive(id: number): Agent {
      const agent = repository.get(id);
      if (!agent || agent.archived_at)
        throw new DomainError('archived', 'Agent is archived or missing');
      return agent;
    },
  };
}
export type AgentsService = ReturnType<typeof createAgentsService>;

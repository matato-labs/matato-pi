export const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingLevel = (typeof thinkingLevels)[number];
export type ValidationErrors = Record<string, Array<string>>;
export class ValidationError extends Error {
  constructor(readonly errors: ValidationErrors) {
    super('Validation failed');
    this.name = 'ValidationError';
  }
}
export class DomainError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid_secret' | 'not_configured' | 'unavailable' | 'archived',
    message: string = code,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
export type Settings = {
  id: number;
  model: string | null;
  thinking_level: ThinkingLevel;
  timezone: string;
  inserted_at: string;
  updated_at: string;
};
export type AgentOverridesInput = { model?: string | null; thinking_level?: string | null };
export type SettingsInput = AgentOverridesInput & { timezone?: string | null };
export type ResolvedSettings = { model: string | null; thinking_level: ThinkingLevel };
export type SecretMetadata = { key: string; updated_at: string };
export type SettingsRepository = {
  get(): Settings;
  update(attributes: ResolvedSettings & { timezone: string }): Settings;
  listSecrets(): Array<SecretMetadata>;
  putSecret(key: string, ciphertext: Uint8Array): void;
  fetchSecret(key: string): Uint8Array | null;
  deleteSecret(key: string): void;
};
export type EncryptionPort = {
  configured(): boolean;
  encrypt(name: string, value: string): Uint8Array;
  decrypt(name: string, ciphertext: Uint8Array): string;
};

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
export const textLength = (text: string): number => [...segmenter.segment(text)].length;
export function validateOverrides(attributes: AgentOverridesInput, errors: ValidationErrors): void {
  if (attributes.model && textLength(attributes.model) > 240)
    errors.model = ['should be at most %{count} character(s)'];
  if (
    attributes.thinking_level != null &&
    !thinkingLevels.some((level) => level === attributes.thinking_level)
  )
    errors.thinking_level = ['is invalid'];
}

function validateTimezone(
  value: string | null | undefined,
  current: string,
  errors: ValidationErrors,
): string {
  const timezone = value === undefined ? current : (value?.trim() ?? '');
  try {
    if (!timezone || /^[+-]/.test(timezone)) throw new RangeError('Invalid timezone');
    new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
  } catch {
    errors.timezone = ['must be a valid IANA timezone'];
  }
  return timezone;
}

export function createSettingsService({
  repository,
  encryption,
}: {
  repository: SettingsRepository;
  encryption: EncryptionPort;
}) {
  return {
    get: () => repository.get(),
    update(attributes: SettingsInput): Settings {
      const current = repository.get();
      const next = {
        model: attributes.model === undefined ? current.model : attributes.model?.trim() || null,
        thinking_level:
          attributes.thinking_level === undefined
            ? current.thinking_level
            : attributes.thinking_level,
      };
      const errors: ValidationErrors = {};
      const timezone = validateTimezone(attributes.timezone, current.timezone, errors);
      validateOverrides(next, errors);
      if (!next.thinking_level?.trim()) errors.thinking_level = ["can't be blank"];
      if (Object.keys(errors).length || next.thinking_level == null)
        throw new ValidationError(errors);
      return repository.update({
        ...next,
        thinking_level: next.thinking_level as ThinkingLevel,
        timezone,
      });
    },
    resolve(
      overrides: { model?: string | null; thinking_level?: ThinkingLevel | null } = {},
    ): ResolvedSettings {
      const defaults = repository.get();
      return {
        model: overrides.model ?? defaults.model,
        thinking_level: overrides.thinking_level ?? defaults.thinking_level,
      };
    },
    secretsConfigured: () => encryption.configured(),
    listSecrets: () => repository.listSecrets(),
    putSecret({ key, value }: { key: string; value: string }): void {
      if (
        !/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*(?![\s\S])/.test(key) ||
        textLength(key) > 160 ||
        !value.trim() ||
        textLength(value) > 16_384
      )
        throw new DomainError('invalid_secret');
      repository.putSecret(key, encryption.encrypt(key, value));
    },
    // Backend-only: never expose decrypted values through HTTP, UI, or Pi tools.
    fetchSecret(key: string): string {
      const ciphertext = repository.fetchSecret(key);
      if (ciphertext === null) throw new DomainError('not_found');
      return encryption.decrypt(key, ciphertext);
    },
    deleteSecret: (key: string): void => repository.deleteSecret(key),
  };
}
export type SettingsService = ReturnType<typeof createSettingsService>;

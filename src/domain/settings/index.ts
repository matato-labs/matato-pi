import type { VoiceSettings } from '../../shared/speech.ts';

export const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export type ThinkingLevel = (typeof thinkingLevels)[number];

export type ValidationErrors = Record<string, Array<string>>;

export class ValidationError extends Error {
  /**
   * Create an error containing field-level validation failures.
   * @param errors - The messages grouped by field.
   */
  constructor(readonly errors: ValidationErrors) {
    super('Validation failed');
    this.name = 'ValidationError';
  }
}

export class DomainError extends Error {
  /**
   * Create a domain failure with a stable error code.
   * @param code - The failure category.
   * @param message - The display message; defaults to the code.
   */
  constructor(
    readonly code: 'not_found' | 'invalid_secret' | 'not_configured' | 'unavailable' | 'archived',
    message: string = code,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export type Settings = VoiceSettings & {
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
  /**
   * Read the singleton application settings.
   * @returns The stored settings.
   */
  get(): Settings;

  /**
   * Persist validated application defaults.
   * @param attributes - The validated model defaults or voice settings.
   * @returns The updated settings.
   */
  update(attributes: (ResolvedSettings & { timezone: string }) | VoiceSettings): Settings;

  /**
   * List secret metadata without secret values.
   * @returns The stored secret names and update times.
   */
  listSecrets(): Array<SecretMetadata>;

  /** Update metadata after the native store accepts a secret. */
  upsertSecret(key: string): void;

  /**
   * Remove a stored secret.
   * @param key - The secret name.
   */
  deleteSecret(key: string): void;
};

export type SecretStorePort = {
  configured(): boolean;
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
};

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

/**
 * Count user-perceived characters rather than UTF-16 code units.
 * @param text - The text to measure.
 * @returns The grapheme count.
 */
export const textLength = (text: string): number => [...segmenter.segment(text)].length;

/**
 * Add model and thinking-level errors to the supplied error collection.
 * @param attributes - The proposed model and thinking-level overrides.
 * @param errors - The mutable field-error collection.
 */
export function validateOverrides(attributes: AgentOverridesInput, errors: ValidationErrors): void {
  if (attributes.model && textLength(attributes.model) > 240)
    errors.model = ['should be at most %{count} character(s)'];

  if (
    attributes.thinking_level != null &&
    !thinkingLevels.some((level) => level === attributes.thinking_level)
  )
    errors.thinking_level = ['is invalid'];
}

function voiceSettings({ sttProvider, ttsProvider }: VoiceSettings): VoiceSettings {
  return { sttProvider, ttsProvider };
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

/**
 * Create settings validation, resolution, and controlled plaintext secret access.
 * @param options - The settings repository and native secret store.
 * @returns The settings service.
 */
export function createSettingsService({
  repository,
  secretStore,
}: {
  repository: SettingsRepository;
  secretStore: SecretStorePort;
}) {
  return {
    /**
     * Read the current application defaults.
     * @returns The stored settings.
     */
    get: () => repository.get(),

    getVoice: () => voiceSettings(repository.get()),

    updateVoice: (settings: VoiceSettings) => voiceSettings(repository.update(settings)),

    /**
     * Validate and persist changed application defaults.
     * @param attributes - The settings to change; omitted fields retain their values.
     * @returns The updated settings.
     * @throws ValidationError if a model, thinking level, or timezone is invalid.
     */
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

    /**
     * Resolve nullable agent overrides against application defaults.
     * @param overrides - The optional per-agent model and thinking level.
     * @returns The effective model and thinking level.
     */
    resolve(
      overrides: { model?: string | null; thinking_level?: ThinkingLevel | null } = {},
    ): ResolvedSettings {
      const defaults = repository.get();

      return {
        model: overrides.model ?? defaults.model,
        thinking_level: overrides.thinking_level ?? defaults.thinking_level,
      };
    },

    ...secretApi(repository, secretStore),
  };
}

function secretApi(repository: SettingsRepository, secretStore: SecretStorePort) {
  return {
    /**
     * Check whether the native secret store is available.
     * @returns Whether the secret store is accessible.
     */
    secretsConfigured: () => secretStore.configured(),

    /**
     * List stored secret metadata without reading values.
     * @returns The secret names and update times.
     */
    listSecrets: () => repository.listSecrets(),

    /**
     * Validate and store a secret in the native store before updating metadata.
     * @param secret - The secret key and plaintext value.
     * @throws DomainError for an invalid key or value; native store errors propagate.
     */
    putSecret({ key, value }: { key: string; value: string }): void {
      if (
        typeof key !== 'string' ||
        !key ||
        textLength(key) > 255 ||
        !value.trim() ||
        textLength(value) > 16_384
      )
        throw new DomainError('invalid_secret');

      secretStore.set(key, value);
      repository.upsertSecret(key);
    },

    /**
     * Read a secret for backend use or authenticated active bots; UI reads expose metadata only.
     * @param key - The secret name.
     * @returns The plaintext secret.
     * @throws DomainError if absent; native store errors propagate.
     */
    fetchSecret(key: string): string {
      const value = secretStore.get(key);

      if (value === null) throw new DomainError('not_found');

      return value;
    },

    /**
     * Remove a secret without reading its value.
     * @param key - The secret name.
     */
    deleteSecret(key: string): void {
      secretStore.delete(key);
      repository.deleteSecret(key);
    },
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;

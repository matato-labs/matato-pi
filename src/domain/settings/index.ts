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
  /**
   * Read the singleton application settings.
   * @returns The stored settings.
   */
  get(): Settings;

  /**
   * Persist validated application defaults.
   * @param attributes - The resolved model, thinking level, and timezone.
   * @returns The updated settings.
   */
  update(attributes: ResolvedSettings & { timezone: string }): Settings;

  /**
   * List secret metadata without secret values.
   * @returns The stored secret names and update times.
   */
  listSecrets(): Array<SecretMetadata>;

  /**
   * Store or replace an encrypted secret.
   * @param key - The secret name.
   * @param ciphertext - The encrypted secret bytes.
   */
  putSecret(key: string, ciphertext: Uint8Array): void;

  /**
   * Read an encrypted secret.
   * @param key - The secret name.
   * @returns The encrypted bytes, or null when absent.
   */
  fetchSecret(key: string): Uint8Array | null;

  /**
   * Remove a stored secret.
   * @param key - The secret name.
   */
  deleteSecret(key: string): void;
};

export type EncryptionPort = {
  /**
   * Check whether secret encryption is available.
   * @returns Whether encryption is configured.
   */
  configured(): boolean;

  /**
   * Encrypt a secret bound to its name.
   * @param name - The secret name used as encryption context.
   * @param value - The plaintext secret.
   * @returns The encrypted bytes.
   * @throws An error if encryption is unavailable or fails.
   */
  encrypt(name: string, value: string): Uint8Array;

  /**
   * Decrypt a secret using its name as context.
   * @param name - The secret name used during encryption.
   * @param ciphertext - The encrypted bytes.
   * @returns The plaintext secret.
   * @throws An error if decryption or authentication fails.
   */
  decrypt(name: string, ciphertext: Uint8Array): string;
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
 * @param options - The settings repository and encryption provider.
 * @returns The settings service.
 */
export function createSettingsService({
  repository,
  encryption,
}: {
  repository: SettingsRepository;
  encryption: EncryptionPort;
}) {
  return {
    /**
     * Read the current application defaults.
     * @returns The stored settings.
     */
    get: () => repository.get(),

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

    ...secretApi(repository, encryption),
  };
}

function secretApi(repository: SettingsRepository, encryption: EncryptionPort) {
  return {
    /**
     * Check whether backend secret encryption is available.
     * @returns Whether encryption is configured.
     */
    secretsConfigured: () => encryption.configured(),

    /**
     * List stored secret metadata without decrypting values.
     * @returns The secret names and update times.
     */
    listSecrets: () => repository.listSecrets(),

    /**
     * Validate, encrypt, and store a secret.
     * @param secret - The secret key and plaintext value.
     * @throws DomainError for an invalid key or value; encryption errors propagate.
     */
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

    /**
     * Decrypt a secret for backend use or authenticated active bots; UI reads expose metadata only.
     * @param key - The secret name.
     * @returns The plaintext secret.
     * @throws DomainError if absent; decryption errors propagate.
     */
    fetchSecret(key: string): string {
      const ciphertext = repository.fetchSecret(key);

      if (ciphertext === null) throw new DomainError('not_found');

      return encryption.decrypt(key, ciphertext);
    },

    /**
     * Remove a secret without reading its value.
     * @param key - The secret name.
     */
    deleteSecret: (key: string): void => repository.deleteSecret(key),
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;

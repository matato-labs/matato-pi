export type ChildEnvironment = Record<string, string | undefined>;

const forbidden = new Set([
  'MIX_ENV',
  'SECRET_KEY_BASE',
  'MATATO_PI_SECRETS_KEY',
  'MATATO_PI_SECRETS_KEY_FILE',
  'TELEGRAM_BOT_TOKEN',
  'DISCORD_BOT_TOKEN',
  'API_TOKEN',
  'WEB_APP_API_TOKEN',
  'MATATO_PI_AGENT_ID',
  'MATATO_PI_SESSION_ID',
  'MATATO_PI_BRIDGE_TOKEN',
  'MATATO_PI_GENERATION',
  'MATATO_PI_MEMORY_DIR',
  'WEB_APP_URL',
  'PORT',
  'ELECTRON_RUN_AS_NODE',
]);

/**
 * Remove application credentials and restore only explicitly supplied bridge variables.
 * @param parent - Environment inherited by the application.
 * @param bridge - Allowed bridge variables for this child.
 * @returns A new environment without application-only credentials.
 */
export function safeChildEnvironment(
  parent: ChildEnvironment,
  bridge: ChildEnvironment = {},
): ChildEnvironment {
  const env = Object.fromEntries(
    Object.entries(parent).filter(
      ([key]) =>
        !forbidden.has(key) &&
        !key.startsWith('MATATO_PI_SECRETS_') &&
        !key.startsWith('MATATO_PI_BROWSER_') &&
        !key.startsWith('PLAYWRIGHT_MCP_'),
    ),
  );
  for (const key of [
    'WEB_APP_URL',
    'PORT',
    'API_TOKEN',
    'MATATO_PI_BRIDGE_TOKEN',
    'MATATO_PI_AGENT_ID',
    'MATATO_PI_SESSION_ID',
    'MATATO_PI_GENERATION',
    'MATATO_PI_MEMORY_DIR',
  ])
    if (bridge[key] !== undefined) env[key] = bridge[key];
  return env;
}

type Redaction = { start: number; end: number };

/**
 * Mask environment secrets and bearer tokens without exposing overlapping suffixes.
 * @param text - Untrusted diagnostic text.
 * @param environment - Environment containing known secret values.
 * @returns Diagnostic text with detected credentials replaced by redaction markers.
 */
export function redactDiagnostics(text: string, environment: ChildEnvironment): string {
  const values = Object.entries(environment)
    .filter(([key, value]) => value && /TOKEN|SECRET|PASSWORD|API_KEY/i.test(key))
    .flatMap(([, value]) => value!.split(/[\r\n]+/))
    .filter((value) => value.length > 0 && value.length <= text.length)
    .sort((left, right) => right.length - left.length);
  const ranges = secretRanges(text, values);
  for (const match of text.matchAll(/(?=(Bearer\s+)(\S+))/gi))
    ranges.push({
      start: match.index + match[1]!.length,
      end: match.index + match[1]!.length + match[2]!.length,
    });
  return maskRanges(text, ranges);
}

function secretRanges(text: string, values: Array<string>): Array<Redaction> {
  if (!values.length) return [];
  const escaped = values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(?=(${escaped.join('|')}))`, 'g');
  return [...text.matchAll(pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[1]!.length,
  }));
}

function maskRanges(text: string, ranges: Array<Redaction>): string {
  let result = '';
  let end = 0;
  // Match the original text so overlapping credentials cannot expose each other's suffixes.
  for (const range of ranges.sort((left, right) => left.start - right.start)) {
    if (range.start >= end) result += text.slice(end, range.start) + '[redacted]';
    end = Math.max(end, range.end);
  }
  return result + text.slice(end);
}

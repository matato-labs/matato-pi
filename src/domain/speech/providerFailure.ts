type ProviderName = 'OpenAI' | 'Groq';

/** Only status-derived messages can cross the gateway. Never include a provider response body. */
export class SpeechProviderFailure extends Error {
  constructor(provider: ProviderName, status: number) {
    const reasons: Record<number, string> = {
      400: 'rejected the speech request. Check that the input is supported.',
      401: 'rejected the saved token. Replace it in Settings → Voice.',
      403: 'denied access. Check that the token has permission to use this speech model.',
      413: 'rejected the input because it was too large. Try a shorter request.',
      429: 'reached a usage or rate limit. Check your account limits and try again later.',
    };
    super(
      `${provider} ${reasons[status] ?? `could not complete the speech request (HTTP ${status}).`}`,
    );
  }
}

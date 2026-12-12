interface ErrorBody {
  error?: string;
  errors?: Record<string, Array<string>>;
}

export class ApiError extends Error {
  /**
   * Preserve the HTTP status and field errors for form feedback.
   * @param message - User-facing request failure.
   * @param status - HTTP response status.
   * @param fields - Validation messages keyed by input field.
   * @returns An error with response details.
   */
  constructor(
    message: string,
    public readonly status: number,
    public readonly fields: Record<string, Array<string>> = {},
  ) {
    super(message);
  }
}

/**
 * Get a nonempty request failure message.
 * @param error - Request failure to display.
 * @returns The error message or a retry instruction.
 */
export function errorMessage(error: Error): string {
  return error.message || 'Request failed. Please try again.';
}

export function responseError(text: string, status: number): ApiError {
  let detail: ErrorBody = {};

  try {
    detail = JSON.parse(text) as ErrorBody;
  } catch {
    /* Proxy errors need not be JSON. */
  }

  const fields = detail.errors ?? {};
  const message = Object.entries(fields)
    .map(([field, messages]) => `${field}: ${messages.join(', ')}`)
    .join('; ');

  return new ApiError(
    detail.error || message || `Request failed (${status}). Please try again.`,
    status,
    fields,
  );
}

export async function request<T>(
  path: string,
  method = 'GET',
  body?: object,
  options: {
    signal?: AbortSignal;
    headers?: Record<string, string>;
    redirect?: RequestRedirect;
  } = {},
): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      ...options.headers,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.redirect ? { redirect: options.redirect } : {}),
  });
  const text = await response.text();

  if (!response.ok) throw responseError(text, response.status);

  return (text ? JSON.parse(text) : undefined) as T;
}

import type { ImageInput, JsonValue, Message, Model, SessionView, TokenUsage } from './types.ts';

const count = (value: JsonValue | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/** Track reported consumption separately from the estimated active context. */
export function addTokenUsage(usage: TokenUsage, message: Message): TokenUsage {
  const reported = message.role === 'assistant' ? message.usage : undefined;
  const tokens = reported
    ? count(reported.input) +
      count(reported.output) +
      count(reported.cacheRead) +
      count(reported.cacheWrite)
    : 0;
  const total = tokens || count(reported?.totalTokens);
  const context = total || new TextEncoder().encode(JSON.stringify(message.content ?? '')).length;

  return {
    ...usage,
    total_tokens: usage.total_tokens + total,
    // Byte counts conservatively estimate messages not yet measured by the provider.
    context_tokens: total ? total : usage.context_tokens + context,
  };
}

/** Derive usage from saved history without treating cumulative billing as context size. */
export function tokenUsage(messages: Array<Message>, model: Model | null): TokenUsage {
  const window = count(model?.contextWindow);

  return messages.reduce(addTokenUsage, {
    total_tokens: 0,
    context_tokens: 0,
    context_limit: window || null,
    rotation_limit: window ? Math.floor(window * 0.8) : null,
  });
}

/** Rotate exhausted histories, including sessions already rejected by the provider. */
export function needsSessionRotation(
  view: SessionView,
  prompt: string,
  images: Array<ImageInput> = [],
): boolean {
  const last = view.messages.findLast((message) => message.role === 'assistant');

  if (
    last?.errorMessage &&
    /context[_ ](?:length[_ ]exceeded|window)|maximum context length|too many tokens|prompt is too long|input.*exceeds.*(?:context|token)/i.test(
      last.errorMessage,
    )
  )
    return true;

  const usage = view.token_usage ?? tokenUsage(view.messages, view.model);
  const limit = tokenUsage([], view.model).rotation_limit;

  return (
    usage.context_tokens > 0 &&
    limit !== null &&
    usage.context_tokens +
      new TextEncoder().encode(prompt).length +
      images.reduce((sum, image) => sum + image.data.length, 0) >=
      limit
  );
}

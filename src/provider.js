import { config } from './config.js';

export class ProviderError extends Error {
  constructor(provider, status, body) {
    super(`${provider} returned ${status}`);
    this.provider = provider;
    this.status = status;
    this.body = body;
  }
}

// One non-streaming OpenAI-style chat completion against one provider.
async function callOnce(provider, body) {
  const res = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${provider.apiKey}` },
    body: JSON.stringify({ ...body, model: provider.model, stream: false }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new ProviderError(provider.name, res.status, text.slice(0, 500));
  return JSON.parse(text);
}

// Retry only on things a retry can fix: timeouts, network errors, 5xx, 429.
const retryable = (e) => !(e instanceof ProviderError) || e.status >= 500 || e.status === 429;

// Policy: primary -> retry primary once -> fallback once -> give up.
// 4xx from the provider (bad request, auth) is not retried; it won't get better.
export async function chat(body) {
  const attempts = [config.primary, config.primary, config.fallback].filter(Boolean);
  const errors = [];
  for (const provider of attempts) {
    try {
      const data = await callOnce(provider, body);
      return { provider: provider.name, model: provider.model, data };
    } catch (e) {
      errors.push(`${provider.name}: ${e.message}`);
      if (!retryable(e)) break;
    }
  }
  const err = new Error('All providers failed');
  err.attempts = errors;
  throw err;
}

import { config } from './config.js';

// USD per 1M tokens [input, output]. Unknown models fall back to DEFAULT so
// every request is still charged something rather than silently free.
const PRICES = {
  'gpt-4o-mini': [0.15, 0.6],
  'gpt-4o': [2.5, 10],
  'gpt-4.1-mini': [0.4, 1.6],
  'gemini-3.5-flash-lite': [0.1, 0.4],
  'gemini-2.5-flash': [0.3, 2.5],
  'gemini-2.5-flash-lite': [0.1, 0.4],
  'google/gemma-4-26b-a4b-it': [0.1, 0.3],
  'nvidia/nemotron-3.5-lightning': [0.03, 0.15],
  'meta-llama/llama-3.3-70b-instruct': [0.1, 0.3],
};
const DEFAULT = [1, 3];

// OpenRouter ":free" variants are billed at the paid model's list price so a
// budget still means something on a free tier (the ₹ is what it *would* cost).
export function estimateCostInr(model, tokensIn, tokensOut) {
  const [pin, pout] = PRICES[model] || PRICES[model.replace(/:free$/, '')] || DEFAULT;
  const usd = (tokensIn * pin + tokensOut * pout) / 1_000_000;
  return usd * config.usdInr;
}

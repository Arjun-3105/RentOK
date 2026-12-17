import express from 'express';
import crypto from 'node:crypto';
import { config } from './config.js';
import { createKey, getKey, spentInr, logUsage, usageSummary } from './db.js';
import { estimateCostInr } from './pricing.js';
import { chat } from './provider.js';

const app = express();
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) => res.json({ ok: true }));

// ---- Admin -----------------------------------------------------------------
function requireAdmin(req, res, next) {
  if (req.get('authorization') !== `Bearer ${config.adminToken}`) {
    return res.status(401).json({ error: 'admin token required' });
  }
  next();
}

app.post('/admin/keys', requireAdmin, (req, res) => {
  const { name, budget_inr } = req.body || {};
  if (!name || !(budget_inr > 0)) {
    return res.status(400).json({ error: 'name (string) and budget_inr (positive number) required' });
  }
  const key = 'gw_' + crypto.randomBytes(24).toString('hex');
  createKey(key, name, budget_inr);
  res.status(201).json({ key, name, budget_inr });
});

app.get('/admin/usage', requireAdmin, (req, res) => {
  const row = getKey(req.query.key);
  if (!row) return res.status(404).json({ error: 'unknown key' });
  const s = usageSummary(row.key);
  res.json({ key: row.key, name: row.name, budget_inr: row.budget_inr, remaining_inr: row.budget_inr - s.spent_inr, ...s });
});

// ---- Proxy -----------------------------------------------------------------
const inflight = new Map(); // key -> estimated INR of requests currently awaiting a provider

app.post('/v1/chat/completions', async (req, res) => {
  // 1. Authenticate with a gateway key (never the provider key).
  const auth = req.get('authorization') || '';
  const key = auth.startsWith('Bearer ') ? getKey(auth.slice(7)) : null;
  if (!key) return res.status(401).json({ error: 'invalid gateway key' });

  const { messages, temperature, max_tokens } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages (non-empty array) required' });
  }

  // 2. Budget check: reject before spending a single provider token.
  // Logged spend + cost reserved by requests still in flight on this key, so N
  // concurrent requests can't all slip past a nearly-empty budget. Node is
  // single-threaded and this block has no await, so check + reserve is atomic.
  const spent = spentInr(key.key);
  const reserved = inflight.get(key.key) || 0;
  if (spent + reserved >= key.budget_inr) {
    return res.status(402).json({ error: 'budget exhausted', budget_inr: key.budget_inr, spent_inr: spent, reserved_inr: reserved });
  }
  const estimate = estimateCostInr(config.primary.model, JSON.stringify(messages).length / 4, max_tokens || 1024);
  inflight.set(key.key, reserved + estimate);

  // 3. Call the provider (with retry/fallback inside).
  const t0 = Date.now();
  let result;
  try {
    result = await chat({ messages, temperature, max_tokens });
  } catch (e) {
    return res.status(502).json({ error: 'upstream failure', attempts: e.attempts });
  } finally {
    inflight.set(key.key, Math.max(0, (inflight.get(key.key) || 0) - estimate));
  }

  // 4. Log usage synchronously (SQLite insert is ~µs; the write is durable before we respond).
  const usage = result.data.usage || {};
  const tokensIn = usage.prompt_tokens || 0;
  const tokensOut = usage.completion_tokens || 0;
  const costInr = estimateCostInr(result.model, tokensIn, tokensOut);
  logUsage({ key: key.key, provider: result.provider, model: result.model, tokensIn, tokensOut, costInr, latencyMs: Date.now() - t0 });

  // 5. Return the provider's response, plus what it cost through the gateway.
  res.json({ ...result.data, gateway: { provider: result.provider, cost_inr: costInr, spent_inr: spent + costInr, budget_inr: key.budget_inr } });
});

app.listen(config.port, () => console.log(`gateway listening on :${config.port}`));

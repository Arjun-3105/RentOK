import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const db = new DatabaseSync(config.dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS keys (
    key        TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    budget_inr REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE IF NOT EXISTS usage (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    key           TEXT NOT NULL,
    provider      TEXT NOT NULL,
    model         TEXT NOT NULL,
    tokens_in     INTEGER NOT NULL,
    tokens_out    INTEGER NOT NULL,
    cost_inr      REAL NOT NULL,
    latency_ms    INTEGER NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX IF NOT EXISTS usage_key ON usage(key);
`);

const stmts = {
  insertKey: db.prepare('INSERT INTO keys (key, name, budget_inr) VALUES (?, ?, ?)'),
  getKey: db.prepare('SELECT key, name, budget_inr FROM keys WHERE key = ?'),
  spent: db.prepare('SELECT COALESCE(SUM(cost_inr), 0) AS spent FROM usage WHERE key = ?'),
  insertUsage: db.prepare(
    'INSERT INTO usage (key, provider, model, tokens_in, tokens_out, cost_inr, latency_ms) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ),
  summary: db.prepare(`
    SELECT COUNT(*) AS requests, COALESCE(SUM(tokens_in),0) AS tokens_in,
           COALESCE(SUM(tokens_out),0) AS tokens_out, COALESCE(SUM(cost_inr),0) AS spent_inr
    FROM usage WHERE key = ?`),
  recent: db.prepare(
    'SELECT provider, model, tokens_in, tokens_out, cost_inr, latency_ms, created_at FROM usage WHERE key = ? ORDER BY id DESC LIMIT 20'
  ),
};

export const createKey = (key, name, budgetInr) => stmts.insertKey.run(key, name, budgetInr);
export const getKey = (key) => stmts.getKey.get(key);
export const spentInr = (key) => stmts.spent.get(key).spent;
export const logUsage = (row) =>
  stmts.insertUsage.run(row.key, row.provider, row.model, row.tokensIn, row.tokensOut, row.costInr, row.latencyMs);
export const usageSummary = (key) => ({ ...stmts.summary.get(key), recent: stmts.recent.all(key) });

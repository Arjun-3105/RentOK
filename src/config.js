import fs from 'node:fs';

// Minimal .env loader (no dependency). Real hosts inject env vars directly.
if (fs.existsSync('.env')) {
  for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);

export const config = {
  port: Number(env('PORT', 3000)),
  adminToken: env('ADMIN_TOKEN'),
  dbPath: env('DB_PATH', './data/gateway.db'),
  timeoutMs: Number(env('PROVIDER_TIMEOUT_MS', 30000)),
  usdInr: Number(env('USD_INR', 84)),
  primary: {
    name: 'primary',
    baseUrl: env('PRIMARY_BASE_URL'),
    apiKey: env('PRIMARY_API_KEY'),
    model: env('PRIMARY_MODEL'),
  },
  fallback: env('FALLBACK_BASE_URL')
    ? {
        name: 'fallback',
        baseUrl: env('FALLBACK_BASE_URL'),
        apiKey: env('FALLBACK_API_KEY'),
        model: env('FALLBACK_MODEL'),
      }
    : null,
};

if (!config.adminToken) throw new Error('ADMIN_TOKEN is required');
if (!config.primary.baseUrl || !config.primary.apiKey || !config.primary.model) {
  throw new Error('PRIMARY_BASE_URL, PRIMARY_API_KEY and PRIMARY_MODEL are required');
}

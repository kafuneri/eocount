/**
 * EdgeOne Makers PostgreSQL Adapter via HTTPS Data API (@edgeone/makers-pg).
 */

import { createClient } from '@edgeone/makers-pg';

const clientCache = new Map();

const NON_RETRYABLE_PG_CODES = new Set([
  'API_KEY_INVALID',
  'DATABASE_PERMISSION_DENIED',
  'RESOURCE_NOT_EXPOSED',
  'FILTER_REQUIRED',
  '42501',
  '42P01',
]);

export function resolvePgConfig(env) {
  const url = (env?.EOCOUNT_PG_URL || env?.MY_PG_URL || '').trim();
  const secretKey = (env?.EOCOUNT_PG_SECRET_KEY || env?.MY_PG_SECRET_KEY || '').trim();

  let host = null;
  if (url) {
    try {
      host = new URL(url).host;
    } catch {
      host = null;
    }
  }
  const dbName = host ? host.split('.')[0] : 'postgresql';

  return { url, secretKey, host, dbName };
}

export function getDb(env) {
  const { url, secretKey } = resolvePgConfig(env);
  if (!url || !secretKey) {
    throw new Error(
      'Missing EOCOUNT_PG_URL / EOCOUNT_PG_SECRET_KEY (or MY_PG_*) environment variables'
    );
  }

  const cacheKey = `${url}|${secretKey}`;
  if (clientCache.has(cacheKey)) {
    return clientCache.get(cacheKey);
  }

  const db = createClient(url, secretKey);
  if (clientCache.size >= 16) {
    clientCache.clear();
  }
  clientCache.set(cacheKey, db);
  return db;
}

export function isRetryablePgError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  if (NON_RETRYABLE_PG_CODES.has(code)) return false;
  if (
    code.startsWith('PGRST') ||
    code.startsWith('22') ||
    code.startsWith('23') ||
    code.startsWith('42')
  ) {
    return false;
  }
  if (code === 'DATABASE_UNAVAILABLE' || code === 'RATE_LIMIT_EXCEEDED') {
    return true;
  }
  if (typeof err.statusCode === 'number') {
    return err.statusCode === 429 || err.statusCode >= 500;
  }
  return false;
}

export async function withRetry(fn, retries = 1) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetryablePgError(err) || attempt === retries) throw err;
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
}

function buildPgError(apiError, fallback = 'Database error') {
  const err = new Error(apiError?.message || fallback);
  if (apiError?.code) err.code = apiError.code;
  return err;
}

export async function callRpc(db, fnName, args = {}, retries = 1) {
  return withRetry(async () => {
    const res = await db.rpc(fnName, args);
    if (res.error) throw buildPgError(res.error, `RPC ${fnName} failed`);
    return Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
  }, retries);
}

export async function execQuery(queryFactory, retries = 1) {
  return withRetry(async () => {
    const res = await queryFactory();
    if (res.error) throw buildPgError(res.error, 'PostgreSQL query failed');
    return res.data;
  }, retries);
}

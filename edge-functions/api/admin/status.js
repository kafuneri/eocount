import { requireAdmin } from '../../_shared/auth.js';
import { corsPreflightResponse, jsonResponse } from '../../_shared/cors.js';
import { callRpc, getDb, resolvePgConfig } from '../../_shared/pg-adapter.js';

export function onRequestOptions() {
  return corsPreflightResponse();
}

export async function onRequestGet({ request, env }) {
  const auth = await requireAdmin(request, env);
  if (!auth.ok) {
    return jsonResponse({ status: 'error', message: auth.error }, auth.status);
  }

  const pgCfg = resolvePgConfig(env);
  let dbConnected = false;
  let totalSites = 0;
  let totalPages = 0;
  let totalSitePv = 0;
  let totalSiteUv = 0;
  let totalVisitors = 0;
  let pagesByHost = {};
  let dbError = null;

  try {
    const db = getDb(env);
    const summary = await callRpc(db, 'eocount_admin_status', {}, 1);
    dbConnected = true;
    totalSites = Number(summary?.totalSites || 0);
    totalPages = Number(summary?.totalPages || 0);
    totalSitePv = Number(summary?.totalSitePv || 0);
    totalSiteUv = Number(summary?.totalSiteUv || 0);
    totalVisitors = Number(summary?.totalVisitors || 0);
    pagesByHost =
      summary?.pagesByHost && typeof summary.pagesByHost === 'object'
        ? summary.pagesByHost
        : {};
  } catch (err) {
    dbError = err.message;
  }

  return jsonResponse({
    status: 'success',
    data: {
      storageBackend: 'postgresql',
      dbName: pgCfg.dbName,
      dbHost: pgCfg.host,
      consistency: 'strong',
      dbConnected,
      dbError,
      // Backward-compatible aliases for frontend / external consumers
      blobStoreName: pgCfg.dbName,
      blobConnected: dbConnected,
      blobError: dbError,
      allowedDomains: env?.ALLOWED_DOMAINS || '',
      filterBots: env?.FILTER_BOTS !== 'false',
      autoMigrateBusuanzi: env?.AUTO_MIGRATE_BUSUANZI === 'true',
      summary: {
        totalSites,
        totalPages,
        totalSitePv,
        totalSiteUv,
        totalVisitors,
        pagesByHost,
        nextCursor: null,
        truncated: false,
        siteStatsTruncated: false,
      },
    },
  });
}

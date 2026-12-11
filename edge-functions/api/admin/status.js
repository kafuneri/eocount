import { requireAdmin } from '../../_shared/auth.js';
import { corsPreflightResponse, jsonResponse } from '../../_shared/cors.js';
import { resolveBusuanziEndpoint } from '../../_shared/counter-service.js';
import { getTodayDateKey } from '../../_shared/hash.js';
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
  let dbError = null;
  let overview = {
    totals: {
      totalSites: 0,
      visibleSites: 0,
      hiddenSites: 0,
      totalSitePv: 0,
      totalSiteUv: 0,
      todayPv: 0,
      todayUv: 0,
      totalPages: 0,
      totalVisitors: 0,
    },
    sites: [],
    daily: [],
    topPages: [],
  };

  const url = new URL(request.url);
  const days = Math.min(365, Math.max(1, parseInt(url.searchParams.get('days') || '30', 10) || 30));

  try {
    const db = getDb(env);
    const data = await callRpc(
      db,
      'eocount_admin_overview',
      { p_today: getTodayDateKey(), p_days: days, p_top_limit: 5 },
      1
    );
    dbConnected = true;
    if (data && typeof data === 'object') {
      overview = {
        totals: data.totals || overview.totals,
        sites: Array.isArray(data.sites) ? data.sites : [],
        daily: Array.isArray(data.daily) ? data.daily : [],
        topPages: Array.isArray(data.topPages) ? data.topPages : [],
      };
    }
  } catch (err) {
    dbError = err.message;
  }

  return jsonResponse({
    status: 'success',
    data: {
      storage: 'postgresql',
      dbName: pgCfg.dbName,
      dbHost: pgCfg.host,
      dbConnected,
      dbError,
      allowedDomains: env?.ALLOWED_DOMAINS || '',
      filterBots: env?.FILTER_BOTS !== 'false',
      autoMigrateBusuanzi: env?.AUTO_MIGRATE_BUSUANZI === 'true',
      busuanziHost: resolveBusuanziEndpoint(env).host,
      trendDays: days,
      ...overview,
    },
  });
}

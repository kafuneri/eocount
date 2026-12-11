/**
 * Core PV/UV counter business logic backed by EdgeOne Makers PostgreSQL.
 */

import { getPathHash16, getTodayDateKey, getVisitorHash16 } from './hash.js';
import { callRpc } from './pg-adapter.js';

const DEFAULT_BUSUANZI_HOST = 'busuanzi.ibruce.info';

export function resolveBusuanziEndpoint(env) {
  const raw = (env?.BUSUANZI_HOST || '').trim();
  const candidate = !raw
    ? `https://${DEFAULT_BUSUANZI_HOST}`
    : /^https?:\/\//i.test(raw)
      ? raw
      : /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /^javascript:/i.test(raw)
        ? raw
        : `https://${raw}`;

  let parsed;
  try {
    parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      parsed = new URL(`https://${DEFAULT_BUSUANZI_HOST}`);
    }
  } catch {
    parsed = new URL(`https://${DEFAULT_BUSUANZI_HOST}`);
  }

  if (!parsed.pathname || parsed.pathname === '/') {
    parsed.pathname = '/busuanzi';
  }
  if (!parsed.searchParams.has('jsonpCallback')) {
    parsed.searchParams.set('jsonpCallback', 'BusuanziCallback_0');
  }

  return { host: parsed.host, url: parsed.toString() };
}

async function fetchBusuanziBaseline(host, path, env) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    const { url } = resolveBusuanziEndpoint(env);
    const targetUrl = `https://${host}${path}`;
    const res = await fetch(url, {
      headers: {
        Referer: targetUrl,
        'User-Agent': 'Mozilla/5.0 (compatible; Eocount/1.0)',
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const text = await res.text();
    const trimmed = text.trim();
    const match = trimmed.match(/BusuanziCallback_0\(([\s\S]*)\)/);
    const raw = JSON.parse(match ? match[1] : trimmed);
    const data = raw?.data && typeof raw.data === 'object' ? raw.data : raw;
    return {
      site_pv: Number(data?.site_pv || 0),
      site_uv: Number(data?.site_uv || 0),
      page_pv: Number(data?.page_pv || 0),
    };
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

export async function getCounts(db, host, path) {
  const pathHash16 = await getPathHash16(path);
  const res = await callRpc(
    db,
    'eocount_get_counts',
    { p_host: host, p_path_hash: pathHash16 },
    1
  );

  return {
    site_uv: Number(res?.site_uv || 0),
    site_pv: Number(res?.site_pv || 0),
    page_pv: Number(res?.page_pv || 0),
  };
}

export async function recordVisit(db, host, path, ip, ua, env) {
  const [pathHash16, visitorHash16] = await Promise.all([
    getPathHash16(path),
    getVisitorHash16(host, ip, ua),
  ]);

  let bszBaseline = null;
  if (env?.AUTO_MIGRATE_BUSUANZI === 'true') {
    const existing = await callRpc(
      db,
      'eocount_get_counts',
      { p_host: host, p_path_hash: pathHash16 },
      1
    );
    if (!existing?.site_exists || !existing?.page_exists) {
      bszBaseline = await fetchBusuanziBaseline(host, path, env);
    }
  }

  const todayKey = getTodayDateKey(Date.now());
  const res = await callRpc(
    db,
    'eocount_record_visit',
    {
      p_host: host,
      p_path_hash: pathHash16,
      p_path: path,
      p_visitor_hash: visitorHash16,
      p_today: todayKey,
      p_bsz_site_pv: Number(bszBaseline?.site_pv || 0),
      p_bsz_site_uv: Number(bszBaseline?.site_uv || 0),
      p_bsz_page_pv: Number(bszBaseline?.page_pv || 0),
    },
    1
  );

  return {
    site_uv: Number(res?.site_uv || 0),
    site_pv: Number(res?.site_pv || 0),
    page_pv: Number(res?.page_pv || 0),
  };
}

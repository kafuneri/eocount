/**
 * Core PV/UV counter business logic backed by EdgeOne Blob.
 */

import { getJson, putJson } from './blob-adapter.js';
import {
  buildPageKey,
  buildSiteKey,
  buildUvKey,
  getBucketHex,
  getPathHash16,
  getVisitorHash16,
} from './hash.js';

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

export async function getCounts(kv, host, path, consistency = 'strong') {
  const pathHash16 = await getPathHash16(path);

  const sKey = buildSiteKey(host);
  const pKey = buildPageKey(host, pathHash16);

  const [siteData, pageData] = await Promise.all([
    getJson(kv, sKey, consistency),
    getJson(kv, pKey, consistency),
  ]);

  return {
    site_uv: Number(siteData?.site_uv || 0),
    site_pv: Number(siteData?.site_pv || 0),
    page_pv: Number(pageData?.page_pv || 0),
  };
}

function getTodayDateKey(nowMs) {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10);
}

function updateDailyStats(existingDaily, todayKey, delta = 1) {
  const next =
    existingDaily && typeof existingDaily === 'object' && !Array.isArray(existingDaily)
      ? { ...existingDaily }
      : {};
  if (delta > 0) {
    next[todayKey] = Number(next[todayKey] || 0) + delta;
  }

  const keys = Object.keys(next).sort();
  if (keys.length > 365) {
    const pruneCount = keys.length - 365;
    for (let i = 0; i < pruneCount; i++) {
      delete next[keys[i]];
    }
  }
  return next;
}

export async function recordVisit(kv, host, path, ip, ua, env, waitUntil = null) {
  const [pathHash16, visitorHash16] = await Promise.all([
    getPathHash16(path),
    getVisitorHash16(host, ip, ua),
  ]);

  const bucketHex = getBucketHex(visitorHash16);
  const sKey = buildSiteKey(host);
  const pKey = buildPageKey(host, pathHash16);
  const uKey = buildUvKey(host, bucketHex);

  const [existingSite, existingPage, existingUv] = await Promise.all([
    getJson(kv, sKey, 'strong'),
    getJson(kv, pKey, 'strong'),
    getJson(kv, uKey, 'strong'),
  ]);

  let bszBaseline = null;
  if (
    env?.AUTO_MIGRATE_BUSUANZI === 'true' &&
    (!existingSite || !existingPage)
  ) {
    bszBaseline = await fetchBusuanziBaseline(host, path, env);
  }

  const now = Date.now();
  const uvHashes = Array.isArray(existingUv?.hashes) ? existingUv.hashes : [];
  const isNewVisitor = !uvHashes.includes(visitorHash16);

  const baseSitePv = existingSite
    ? Number(existingSite.site_pv || 0)
    : Number(bszBaseline?.site_pv || 0);
  const baseSiteUv = existingSite
    ? Number(existingSite.site_uv || 0)
    : Number(bszBaseline?.site_uv || 0);
  const basePagePv = existingPage
    ? Number(existingPage.page_pv || 0)
    : Number(bszBaseline?.page_pv || 0);

  const nextSitePv = baseSitePv + 1;
  const nextSiteUv = baseSiteUv + (isNewVisitor ? 1 : 0);
  const nextPagePv = basePagePv + 1;

  const todayKey = getTodayDateKey(now);
  const daily = updateDailyStats(existingSite?.daily, todayKey, 1);
  const dailyUv = updateDailyStats(existingSite?.dailyUv, todayKey, isNewVisitor ? 1 : 0);

  const writes = [
    putJson(kv, sKey, {
      host,
      site_pv: nextSitePv,
      site_uv: nextSiteUv,
      daily,
      ...(Object.keys(dailyUv).length > 0 ? { dailyUv } : {}),
      updatedAt: now,
    }),
    putJson(kv, pKey, {
      host,
      path,
      page_pv: nextPagePv,
      updatedAt: now,
    }),
  ];

  if (isNewVisitor) {
    writes.push(
      putJson(kv, uKey, {
        host,
        bucket: bucketHex,
        hashes: [...uvHashes, visitorHash16],
        updatedAt: now,
      })
    );
  }

  const writePromise = Promise.all(writes);
  if (typeof waitUntil === 'function') {
    waitUntil(writePromise.catch(() => {}));
  } else {
    await writePromise;
  }

  return {
    site_uv: nextSiteUv,
    site_pv: nextSitePv,
    page_pv: nextPagePv,
  };
}

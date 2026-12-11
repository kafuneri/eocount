import { requireAdmin } from '../../_shared/auth.js';
import { corsPreflightResponse, jsonResponse } from '../../_shared/cors.js';
import { getPathHash16, normalizeUrl } from '../../_shared/hash.js';
import { callRpc, execQuery, getDb } from '../../_shared/pg-adapter.js';

const TABLES = ['sites', 'pages', 'daily', 'visitors'];

function parseCursor(raw) {
  if (!raw || typeof raw !== 'string') return { table: 'sites', offset: 0 };
  const m = raw.match(/^(sites|pages|daily|visitors):(\d+)$/);
  if (m) return { table: m[1], offset: Math.max(0, parseInt(m[2], 10) || 0) };
  return { table: 'sites', offset: 0 };
}

function nextTableCursor(table, includeVisitors) {
  const idx = TABLES.indexOf(table);
  if (idx < 0 || idx >= TABLES.length - 1) return null;
  const next = TABLES[idx + 1];
  if (next === 'visitors' && !includeVisitors) return null;
  return `${next}:0`;
}

export function onRequestOptions() {
  return corsPreflightResponse();
}

export async function onRequestGet({ request, env }) {
  const auth = await requireAdmin(request, env);
  if (!auth.ok) {
    return jsonResponse({ status: 'error', message: auth.error }, auth.status);
  }

  try {
    const db = getDb(env);
    const url = new URL(request.url);
    const includeVisitors = url.searchParams.get('includeVisitors') === 'true';
    const { table, offset } = parseCursor(url.searchParams.get('cursor'));
    const limit = Math.min(
      1000,
      Math.max(1, parseInt(url.searchParams.get('limit') || (table === 'visitors' ? '1000' : '500'), 10) || 500)
    );

    let rows = [];
    if (table === 'sites') {
      rows = await execQuery(
        () =>
          db
            .from('eocount_sites')
            .select('host,site_pv,site_uv,is_pinned,is_hidden')
            .order('host', { ascending: true })
            .range(offset, offset + limit),
        1
      );
    } else if (table === 'pages') {
      rows = await execQuery(
        () =>
          db
            .from('eocount_pages')
            .select('host,path_hash,path,page_pv')
            .order('host', { ascending: true })
            .order('path_hash', { ascending: true })
            .range(offset, offset + limit),
        1
      );
    } else if (table === 'daily') {
      rows = await execQuery(
        () =>
          db
            .from('eocount_daily')
            .select('host,stat_date,pv,uv')
            .order('host', { ascending: true })
            .order('stat_date', { ascending: true })
            .range(offset, offset + limit),
        1
      );
    } else if (table === 'visitors' && includeVisitors) {
      rows = await execQuery(
        () =>
          db
            .from('eocount_visitors')
            .select('host,visitor_hash')
            .order('host', { ascending: true })
            .order('visitor_hash', { ascending: true })
            .range(offset, offset + limit),
        1
      );
    }

    const hasMore = rows.length > limit;
    const slice = rows.slice(0, limit);
    const nextCursor = hasMore
      ? `${table}:${offset + limit}`
      : nextTableCursor(table, includeVisitors);

    return jsonResponse({
      status: 'success',
      data: {
        version: 3,
        storage: 'postgresql',
        exportedAt: new Date().toISOString(),
        table,
        count: slice.length,
        rows: slice,
        nextCursor,
      },
    });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.message }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  const auth = await requireAdmin(request, env);
  if (!auth.ok) {
    return jsonResponse({ status: 'error', message: auth.error }, auth.status);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ status: 'error', message: 'Invalid JSON body' }, 400);
  }

  const mode = body?.mode === 'overwrite' ? 'overwrite' : 'max';
  const payload = body?.data && typeof body.data === 'object' ? body.data : body;
  const rawSites = Array.isArray(payload?.sites) ? payload.sites : [];
  const rawPages = Array.isArray(payload?.pages) ? payload.pages : [];
  const rawDaily = Array.isArray(payload?.daily) ? payload.daily : [];
  const rawVisitors = Array.isArray(payload?.visitors) ? payload.visitors : [];
  const simpleItems = Array.isArray(body?.items) ? body.items : [];

  if (
    rawSites.length === 0 &&
    rawPages.length === 0 &&
    rawDaily.length === 0 &&
    rawVisitors.length === 0 &&
    simpleItems.length === 0
  ) {
    return jsonResponse(
      { status: 'error', message: 'Missing sites/pages/daily/visitors or items array' },
      400
    );
  }

  try {
    const db = getDb(env);
    const siteMap = new Map();
    const pageMap = new Map();
    const dailyMap = new Map();
    const visitors = [];
    let skipped = 0;

    for (const s of rawSites) {
      const host = typeof s?.host === 'string' ? s.host.trim().toLowerCase() : '';
      if (!host) {
        skipped++;
        continue;
      }
      siteMap.set(host, {
        host,
        site_pv: Math.max(0, Number(s.site_pv || 0)),
        site_uv: Math.max(0, Number(s.site_uv || 0)),
        is_pinned: Boolean(s.is_pinned),
        is_hidden: Boolean(s.is_hidden),
      });
    }

    for (const p of rawPages) {
      const host = typeof p?.host === 'string' ? p.host.trim().toLowerCase() : '';
      const path = typeof p?.path === 'string' && p.path ? p.path : '';
      if (!host || !path) {
        skipped++;
        continue;
      }
      const pathHash =
        typeof p.path_hash === 'string' && p.path_hash.trim()
          ? p.path_hash.trim()
          : await getPathHash16(path);
      pageMap.set(`${host}|${pathHash}`, {
        host,
        path_hash: pathHash,
        path,
        page_pv: Math.max(0, Number(p.page_pv || 0)),
      });
    }

    for (const d of rawDaily) {
      const host = typeof d?.host === 'string' ? d.host.trim().toLowerCase() : '';
      const statDate = typeof d?.stat_date === 'string' ? d.stat_date.trim() : '';
      if (!host || !/^\d{4}-\d{2}-\d{2}$/.test(statDate)) {
        skipped++;
        continue;
      }
      dailyMap.set(`${host}|${statDate}`, {
        host,
        stat_date: statDate,
        pv: Math.max(0, Number(d.pv || 0)),
        uv: Math.max(0, Number(d.uv || 0)),
      });
    }

    for (const v of rawVisitors) {
      const host = typeof v?.host === 'string' ? v.host.trim().toLowerCase() : '';
      const visitorHash = typeof v?.visitor_hash === 'string' ? v.visitor_hash.trim() : '';
      if (!host || !visitorHash) {
        skipped++;
        continue;
      }
      visitors.push({ host, visitor_hash: visitorHash });
    }

    for (const item of simpleItems) {
      if (!item?.url) {
        skipped++;
        continue;
      }
      const norm = normalizeUrl(item.url);
      if (!norm.valid) {
        skipped++;
        continue;
      }
      if (item.site_pv !== undefined || item.site_uv !== undefined) {
        siteMap.set(norm.host, {
          host: norm.host,
          site_pv: Math.max(0, Number(item.site_pv || 0)),
          site_uv: Math.max(0, Number(item.site_uv || 0)),
          is_pinned: false,
          is_hidden: false,
        });
      }
      if (item.page_pv !== undefined) {
        const pathHash = await getPathHash16(norm.path);
        pageMap.set(`${norm.host}|${pathHash}`, {
          host: norm.host,
          path_hash: pathHash,
          path: norm.path,
          page_pv: Math.max(0, Number(item.page_pv || 0)),
        });
      }
    }

    const sites = Array.from(siteMap.values());
    const pages = Array.from(pageMap.values());
    const daily = Array.from(dailyMap.values());

    if (sites.length > 500 || pages.length > 500 || daily.length > 1000 || visitors.length > 2000) {
      return jsonResponse(
        {
          status: 'error',
          message: 'Import batch exceeds limits (max 500 sites/pages, 1000 daily, 2000 visitors)',
        },
        400
      );
    }

    const result = await callRpc(
      db,
      'eocount_import_batch',
      {
        p_mode: mode,
        p_sites: sites,
        p_pages: pages,
        p_daily: daily,
        p_visitors: visitors,
      },
      1
    );

    return jsonResponse({
      status: 'success',
      data: {
        mode,
        imported: Number(result?.imported || 0),
        skipped: skipped + Number(result?.skipped || 0),
      },
    });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.message }, 500);
  }
}

import { requireAdmin } from '../../_shared/auth.js';
import { corsPreflightResponse, jsonResponse } from '../../_shared/cors.js';
import {
  buildPageKey,
  buildSiteKey,
  buildUvKey,
  getBucketHex,
  getPathHash16,
  isPageKey,
  isSiteKey,
  isUvKey,
  normalizeUrl,
} from '../../_shared/hash.js';
import { callRpc, execQuery, getDb } from '../../_shared/pg-adapter.js';

function parseStageCursor(raw) {
  if (!raw || typeof raw !== 'string') {
    return { stage: 's', offset: 0 };
  }
  const m = raw.match(/^([spu]):(\d+)$/);
  if (m) {
    return { stage: m[1], offset: Math.max(0, parseInt(m[2], 10) || 0) };
  }
  return { stage: 's', offset: 0 };
}

function hostFromKeyPart(safeHost, incomingHost) {
  if (incomingHost && typeof incomingHost === 'string' && incomingHost.trim()) {
    return incomingHost.trim().toLowerCase();
  }
  const clean = String(safeHost || '').trim().toLowerCase();
  if (/^(.+)_(\d+)$/.test(clean)) {
    return clean.replace(/_(\d+)$/, ':$1');
  }
  return clean;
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
    const includeUv = url.searchParams.get('includeUv') === 'true';
    const { stage, offset } = parseStageCursor(url.searchParams.get('cursor'));
    const limit = Math.min(
      200,
      Math.max(1, parseInt(url.searchParams.get('limit') || '200', 10) || 200)
    );
    const uvLimit = 1000;

    const entries = {};
    let nextCursor = null;

    if (stage === 's') {
      const rows = await execQuery(
        () =>
          db
            .from('eocount_sites')
            .select('host,site_pv,site_uv,daily,updated_at')
            .order('host', { ascending: true })
            .range(offset, offset + limit),
        1
      );
      const hasMore = rows.length > limit;
      for (const row of rows.slice(0, limit)) {
        entries[buildSiteKey(row.host)] = {
          host: row.host,
          site_pv: Number(row.site_pv || 0),
          site_uv: Number(row.site_uv || 0),
          ...(row.daily && Object.keys(row.daily).length > 0 ? { daily: row.daily } : {}),
          updatedAt: row.updated_at ? Date.parse(row.updated_at) : Date.now(),
        };
      }
      nextCursor = hasMore ? `s:${offset + limit}` : 'p:0';
    } else if (stage === 'p') {
      const rows = await execQuery(
        () =>
          db
            .from('eocount_pages')
            .select('host,path_hash,path,page_pv,updated_at')
            .order('host', { ascending: true })
            .order('path_hash', { ascending: true })
            .range(offset, offset + limit),
        1
      );
      const hasMore = rows.length > limit;
      for (const row of rows.slice(0, limit)) {
        entries[buildPageKey(row.host, row.path_hash)] = {
          host: row.host,
          path: row.path,
          page_pv: Number(row.page_pv || 0),
          updatedAt: row.updated_at ? Date.parse(row.updated_at) : Date.now(),
        };
      }
      nextCursor = hasMore ? `p:${offset + limit}` : includeUv ? 'u:0' : null;
    } else if (stage === 'u' && includeUv) {
      const rows = await execQuery(
        () =>
          db
            .from('eocount_visitors')
            .select('host,visitor_hash')
            .order('host', { ascending: true })
            .order('visitor_hash', { ascending: true })
            .range(offset, offset + uvLimit),
        1
      );
      const hasMore = rows.length > uvLimit;
      for (const row of rows.slice(0, uvLimit)) {
        const bucket = getBucketHex(row.visitor_hash);
        const uvKey = buildUvKey(row.host, bucket);
        if (!entries[uvKey]) {
          entries[uvKey] = { host: row.host, bucket, hashes: [] };
        }
        entries[uvKey].hashes.push(row.visitor_hash);
      }
      nextCursor = hasMore ? `u:${offset + uvLimit}` : null;
    }

    return jsonResponse({
      status: 'success',
      data: {
        exportedAt: new Date().toISOString(),
        version: 2,
        total: null,
        nextOffset: null,
        nextCursor,
        count: Object.keys(entries).length,
        entries,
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
  const rawEntries = body?.entries || body?.data?.entries;
  const simpleList = Array.isArray(body?.items) ? body.items : null;

  if (!rawEntries && !simpleList) {
    return jsonResponse(
      { status: 'error', message: 'Missing entries object or items array' },
      400
    );
  }

  try {
    const db = getDb(env);
    const siteMap = new Map();
    const pageMap = new Map();
    const visitorList = [];
    let skipped = 0;

    if (rawEntries && typeof rawEntries === 'object') {
      for (const [key, incoming] of Object.entries(rawEntries)) {
        if (!incoming || typeof incoming !== 'object') {
          skipped++;
          continue;
        }
        const parts = key.split('/');
        const host = hostFromKeyPart(parts[1], incoming.host);
        if (!host) {
          skipped++;
          continue;
        }

        if (isSiteKey(key)) {
          siteMap.set(host, {
            host,
            site_pv: Math.max(0, Number(incoming.site_pv || 0)),
            site_uv: Math.max(0, Number(incoming.site_uv || 0)),
            daily:
              incoming.daily && typeof incoming.daily === 'object' && !Array.isArray(incoming.daily)
                ? incoming.daily
                : {},
          });
        } else if (isPageKey(key)) {
          const cleanPath =
            typeof incoming.path === 'string' && incoming.path ? incoming.path : '/';
          const pathHash =
            parts[3]?.replace(/\.json$/i, '') || (await getPathHash16(cleanPath));
          pageMap.set(`${host}|${pathHash}`, {
            host,
            path_hash: pathHash,
            path: cleanPath,
            page_pv: Math.max(0, Number(incoming.page_pv || 0)),
          });
        } else if (isUvKey(key)) {
          const hashes = Array.isArray(incoming.hashes) ? incoming.hashes : [];
          for (const h of hashes) {
            if (typeof h === 'string' && h) {
              visitorList.push({ host, visitor_hash: h });
            }
          }
        }
      }
    }

    if (simpleList) {
      for (const item of simpleList) {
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
            daily: {},
          });
        }
        if (item.page_pv !== undefined) {
          const pathHash16 = await getPathHash16(norm.path);
          pageMap.set(`${norm.host}|${pathHash16}`, {
            host: norm.host,
            path_hash: pathHash16,
            path: norm.path,
            page_pv: Math.max(0, Number(item.page_pv || 0)),
          });
        }
      }
    }

    const sites = Array.from(siteMap.values());
    const pages = Array.from(pageMap.values());

    const MAX_SITES = 200;
    const MAX_PAGES = 200;
    const MAX_VISITORS = 2000;
    if (
      sites.length > MAX_SITES ||
      pages.length > MAX_PAGES ||
      visitorList.length > MAX_VISITORS
    ) {
      return jsonResponse(
        {
          status: 'error',
          message: `Import batch exceeds limits (max ${MAX_SITES} sites, ${MAX_PAGES} pages, ${MAX_VISITORS} visitors)`,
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
        p_visitors: visitorList,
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

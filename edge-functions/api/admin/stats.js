import { requireAdmin } from '../../_shared/auth.js';
import { corsPreflightResponse, jsonResponse } from '../../_shared/cors.js';
import {
  buildPageKey,
  buildSiteKey,
  getPathHash16,
  isPageKey,
  isSiteKey,
  normalizeUrl,
} from '../../_shared/hash.js';
import { callRpc, execQuery, getDb } from '../../_shared/pg-adapter.js';

function sanitizeIlike(text) {
  return String(text || '').replace(/[%*,()]/g, '').trim();
}

function hostCandidatesFromKeyPart(safeHost, explicitHost = '') {
  if (explicitHost && typeof explicitHost === 'string') {
    return [explicitHost.trim().toLowerCase()];
  }
  const clean = String(safeHost || '').trim().toLowerCase();
  if (/^(.+)_(\d+)$/.test(clean)) {
    return [clean, clean.replace(/_(\d+)$/, ':$1')];
  }
  return [clean];
}

function parseKey(key) {
  if (typeof key !== 'string') return null;
  const parts = key.split('/');
  if (isSiteKey(key) && parts.length === 3 && parts[1]) {
    return { kind: 'site', safeHost: parts[1] };
  }
  if (isPageKey(key) && parts.length === 4 && parts[1] && parts[3]) {
    return {
      kind: 'page',
      safeHost: parts[1],
      pathHash: parts[3].replace(/\.json$/i, ''),
    };
  }
  return null;
}

function mapSiteRow(row) {
  return {
    key: buildSiteKey(row.host),
    kind: 'site',
    host: row.host,
    site_pv: Number(row.site_pv || 0),
    site_uv: Number(row.site_uv || 0),
    daily: row.daily && typeof row.daily === 'object' ? row.daily : {},
    updatedAt: row.updated_at ? Date.parse(row.updated_at) : Date.now(),
  };
}

function mapPageRow(row) {
  return {
    key: buildPageKey(row.host, row.path_hash),
    kind: 'page',
    host: row.host,
    path: row.path,
    page_pv: Number(row.page_pv || 0),
    updatedAt: row.updated_at ? Date.parse(row.updated_at) : Date.now(),
  };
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
    const type = url.searchParams.get('type') || 'all'; // 'site' | 'page' | 'all'
    const hostFilter = (url.searchParams.get('host') || '').trim().toLowerCase();
    const search = sanitizeIlike(url.searchParams.get('search') || '');
    const cursorParam = url.searchParams.get('cursor');
    const offset = Math.max(
      0,
      parseInt(cursorParam ?? url.searchParams.get('offset') ?? '0', 10) || 0
    );
    const limit = Math.min(
      200,
      Math.max(1, parseInt(url.searchParams.get('limit') || '200', 10) || 200)
    );

    if (type === 'site') {
      const rows = await execQuery(() => {
        let q = db
          .from('eocount_sites')
          .select('host,site_pv,site_uv,daily,updated_at')
          .order('site_pv', { ascending: false })
          .range(offset, offset + limit);
        if (hostFilter) q = q.eq('host', hostFilter);
        if (search) q = q.ilike('host', `%${search}%`);
        return q;
      }, 1);

      const hasMore = rows.length > limit;
      const items = rows.slice(0, limit).map(mapSiteRow);
      const nextOffset = hasMore ? offset + limit : null;

      return jsonResponse({
        status: 'success',
        data: {
          items,
          total: null,
          offset,
          nextOffset,
          nextCursor: hasMore ? String(nextOffset) : null,
        },
      });
    }

    if (type === 'page') {
      const rows = await execQuery(() => {
        let q = db
          .from('eocount_pages')
          .select('host,path_hash,path,page_pv,updated_at')
          .order('page_pv', { ascending: false })
          .range(offset, offset + limit);
        if (hostFilter) q = q.eq('host', hostFilter);
        if (search) q = q.ilike('path', `%${search}%`);
        return q;
      }, 1);

      const hasMore = rows.length > limit;
      const items = rows.slice(0, limit).map(mapPageRow);
      const nextOffset = hasMore ? offset + limit : null;

      return jsonResponse({
        status: 'success',
        data: {
          items,
          total: null,
          offset,
          nextOffset,
          nextCursor: hasMore ? String(nextOffset) : null,
        },
      });
    }

    // type === 'all'
    const [siteRows, pageRows] = await Promise.all([
      execQuery(() => {
        let q = db
          .from('eocount_sites')
          .select('host,site_pv,site_uv,daily,updated_at')
          .order('site_pv', { ascending: false })
          .range(offset, offset + limit);
        if (hostFilter) q = q.eq('host', hostFilter);
        if (search) q = q.ilike('host', `%${search}%`);
        return q;
      }, 1),
      execQuery(() => {
        let q = db
          .from('eocount_pages')
          .select('host,path_hash,path,page_pv,updated_at')
          .order('page_pv', { ascending: false })
          .range(offset, offset + limit);
        if (hostFilter) q = q.eq('host', hostFilter);
        if (search) q = q.ilike('path', `%${search}%`);
        return q;
      }, 1),
    ]);

    const items = [
      ...siteRows.slice(0, limit).map(mapSiteRow),
      ...pageRows.slice(0, limit).map(mapPageRow),
    ].sort((a, b) => {
      const pvA = a.kind === 'site' ? a.site_pv : a.page_pv;
      const pvB = b.kind === 'site' ? b.site_pv : b.page_pv;
      return pvB - pvA;
    });

    const hasMore = siteRows.length > limit || pageRows.length > limit;
    const nextOffset = hasMore ? offset + limit : null;

    return jsonResponse({
      status: 'success',
      data: {
        items: items.slice(0, limit),
        total: null,
        offset,
        nextOffset,
        nextCursor: hasMore ? String(nextOffset) : null,
      },
    });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.message }, 500);
  }
}

export async function onRequestPut({ request, env }) {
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

  try {
    const db = getDb(env);
    const nowIso = new Date().toISOString();

    // Batch domain save: { domain | domainName, skipSiteUpdate?, site_pv, site_uv, pageViews: [{ path, page_pv | views, key }] }
    const rawDomain = body.domain || body.domainName;
    if (rawDomain && typeof rawDomain === 'string') {
      const norm = normalizeUrl(
        rawDomain.includes('://') ? rawDomain : `https://${rawDomain}/`
      );
      if (!norm.valid) {
        return jsonResponse({ status: 'error', message: norm.reason }, 400);
      }

      const pageViews = Array.isArray(body.pageViews) ? body.pageViews : [];
      const MAX_PUT_PAGES = 200;
      if (pageViews.length > MAX_PUT_PAGES) {
        return jsonResponse(
          { status: 'error', message: `Too many pageViews in a single request (max ${MAX_PUT_PAGES})` },
          400
        );
      }

      if (!body.skipSiteUpdate) {
        const existingSite = await execQuery(
          () =>
            db
              .from('eocount_sites')
              .select('site_pv,site_uv,daily')
              .eq('host', norm.host)
              .maybeSingle(),
          1
        );
        const siteRow = {
          host: norm.host,
          site_pv: Math.max(0, Number(body.site_pv ?? existingSite?.site_pv ?? 0)),
          site_uv: Math.max(0, Number(body.site_uv ?? existingSite?.site_uv ?? 0)),
          daily: existingSite?.daily || {},
          updated_at: nowIso,
        };
        await execQuery(() => db.from('eocount_sites').upsert(siteRow), 1);
      }

      const pageMap = new Map();
      for (const pvItem of pageViews) {
        if (!pvItem?.path) continue;
        const pageNorm = normalizeUrl(
          `https://${norm.host}${pvItem.path.startsWith('/') ? pvItem.path : '/' + pvItem.path}`
        );
        const cleanPath = pageNorm.valid ? pageNorm.path : pvItem.path;
        const parsedKey = parseKey(pvItem.key);
        const pathHash =
          parsedKey?.kind === 'page' && parsedKey.pathHash
            ? parsedKey.pathHash
            : await getPathHash16(cleanPath);
        pageMap.set(pathHash, {
          host: norm.host,
          path_hash: pathHash,
          path: cleanPath,
          page_pv: Math.max(0, Number(pvItem.page_pv ?? pvItem.views ?? 0)),
          updated_at: nowIso,
        });
      }

      const pageRows = Array.from(pageMap.values());
      if (pageRows.length > 0) {
        await execQuery(() => db.from('eocount_pages').upsert(pageRows), 1);
      }

      return jsonResponse({
        status: 'success',
        data: { host: norm.host, updatedPages: pageRows.length },
      });
    }

    if (body.url) {
      const norm = normalizeUrl(body.url);
      if (!norm.valid) {
        return jsonResponse({ status: 'error', message: norm.reason }, 400);
      }

      if (body.kind === 'site') {
        const existing = await execQuery(
          () =>
            db
              .from('eocount_sites')
              .select('site_pv,site_uv,daily')
              .eq('host', norm.host)
              .maybeSingle(),
          1
        );
        const row = {
          host: norm.host,
          site_pv: Math.max(0, Number(body.site_pv ?? existing?.site_pv ?? 0)),
          site_uv: Math.max(0, Number(body.site_uv ?? existing?.site_uv ?? 0)),
          daily: existing?.daily || {},
          updated_at: nowIso,
        };
        await execQuery(() => db.from('eocount_sites').upsert(row), 1);
        return jsonResponse({ status: 'success', data: mapSiteRow(row) });
      }

      const pathHash16 = await getPathHash16(norm.path);
      const existing = await execQuery(
        () =>
          db
            .from('eocount_pages')
            .select('page_pv')
            .eq('host', norm.host)
            .eq('path_hash', pathHash16)
            .maybeSingle(),
        1
      );
      const row = {
        host: norm.host,
        path_hash: pathHash16,
        path: norm.path,
        page_pv: Math.max(0, Number(body.page_pv ?? existing?.page_pv ?? 0)),
        updated_at: nowIso,
      };
      await execQuery(() => db.from('eocount_pages').upsert(row), 1);
      return jsonResponse({ status: 'success', data: mapPageRow(row) });
    }

    const parsedKey = parseKey(body.key);
    if (!parsedKey) {
      return jsonResponse({ status: 'error', message: 'Invalid key or url' }, 400);
    }

    const hostCandidates = hostCandidatesFromKeyPart(parsedKey.safeHost, body.host);

    if (parsedKey.kind === 'site') {
      const existing = await execQuery(
        () =>
          db
            .from('eocount_sites')
            .select('host,site_pv,site_uv,daily')
            .in('host', hostCandidates)
            .maybeSingle(),
        1
      );
      if (!existing) {
        return jsonResponse({ status: 'error', message: 'Key not found' }, 404);
      }
      const nextPv = Math.max(0, Number(body.site_pv ?? existing.site_pv ?? 0));
      const nextUv = Math.max(0, Number(body.site_uv ?? existing.site_uv ?? 0));
      const updated = await execQuery(
        () =>
          db
            .from('eocount_sites')
            .update({ site_pv: nextPv, site_uv: nextUv, updated_at: nowIso })
            .eq('host', existing.host)
            .select('host,site_pv,site_uv,daily,updated_at')
            .single(),
        1
      );
      return jsonResponse({ status: 'success', data: mapSiteRow(updated) });
    }

    const existing = await execQuery(
      () =>
        db
          .from('eocount_pages')
          .select('host,path_hash,path,page_pv')
          .in('host', hostCandidates)
          .eq('path_hash', parsedKey.pathHash)
          .maybeSingle(),
      1
    );
    if (!existing) {
      return jsonResponse({ status: 'error', message: 'Key not found' }, 404);
    }
    const nextPagePv = Math.max(0, Number(body.page_pv ?? existing.page_pv ?? 0));
    const updated = await execQuery(
      () =>
        db
          .from('eocount_pages')
          .update({ page_pv: nextPagePv, updated_at: nowIso })
          .eq('host', existing.host)
          .eq('path_hash', existing.path_hash)
          .select('host,path_hash,path,page_pv,updated_at')
          .single(),
      1
    );
    return jsonResponse({ status: 'success', data: mapPageRow(updated) });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.message }, 500);
  }
}

export async function onRequestDelete({ request, env }) {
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

  try {
    const db = getDb(env);

    // Whole-domain delete: { domain }
    if (body?.domain && typeof body.domain === 'string') {
      const targetHost = body.domain.trim().toLowerCase();
      const result = await callRpc(
        db,
        'eocount_delete_domain',
        { p_host: targetHost },
        1
      );

      return jsonResponse({
        status: 'success',
        message: 'Domain deleted',
        data: {
          domain: body.domain,
          deleted: Number(result?.deleted || 0),
          deletedPages: Number(result?.deletedPages || 0),
          deletedVisitors: Number(result?.deletedVisitors || 0),
          remaining: 0,
        },
      });
    }

    // Batch page delete: { keys: string[], host?: string }
    if (Array.isArray(body?.keys)) {
      const uniqueKeys = Array.from(
        new Set(body.keys.filter((k) => typeof k === 'string' && isPageKey(k)))
      );
      if (uniqueKeys.length === 0) {
        return jsonResponse({ status: 'error', message: 'No valid page keys provided' }, 400);
      }
      const MAX_DELETE_KEYS = 200;
      if (uniqueKeys.length > MAX_DELETE_KEYS) {
        return jsonResponse(
          { status: 'error', message: `Too many keys in a single delete batch (max ${MAX_DELETE_KEYS})` },
          400
        );
      }

      const grouped = new Map();
      for (const k of uniqueKeys) {
        const parsed = parseKey(k);
        if (!parsed || parsed.kind !== 'page') continue;
        const candidates = hostCandidatesFromKeyPart(parsed.safeHost, body.host);
        const groupKey = candidates.join('|');
        if (!grouped.has(groupKey)) {
          grouped.set(groupKey, { candidates, hashes: [] });
        }
        grouped.get(groupKey).hashes.push(parsed.pathHash);
      }

      let deletedCount = 0;
      for (const { candidates, hashes } of grouped.values()) {
        const deletedRows = await execQuery(
          () =>
            db
              .from('eocount_pages')
              .delete()
              .in('host', candidates)
              .in('path_hash', hashes)
              .select('path_hash'),
          1
        );
        deletedCount += Array.isArray(deletedRows) ? deletedRows.length : hashes.length;
      }

      return jsonResponse({
        status: 'success',
        message: 'Deleted',
        data: { deleted: deletedCount, keys: uniqueKeys },
      });
    }

    const key = body?.key;
    const parsed = parseKey(key);
    if (!parsed) {
      return jsonResponse({ status: 'error', message: 'Missing or invalid key or domain' }, 400);
    }

    const candidates = hostCandidatesFromKeyPart(parsed.safeHost, body?.host);
    if (parsed.kind === 'site') {
      await execQuery(
        () => db.from('eocount_sites').delete().in('host', candidates),
        1
      );
    } else {
      await execQuery(
        () =>
          db
            .from('eocount_pages')
            .delete()
            .in('host', candidates)
            .eq('path_hash', parsed.pathHash),
        1
      );
    }

    return jsonResponse({ status: 'success', message: 'Deleted', data: { key } });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.message }, 500);
  }
}

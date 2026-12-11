import { requireAdmin } from '../../_shared/auth.js';
import { corsPreflightResponse, jsonResponse } from '../../_shared/cors.js';
import { getPathHash16, getTodayDateKey, normalizeUrl } from '../../_shared/hash.js';
import { callRpc, execQuery, getDb } from '../../_shared/pg-adapter.js';

function cleanHost(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const norm = normalizeUrl(trimmed.includes('://') ? trimmed : `https://${trimmed}/`);
  return norm.valid ? norm.host : null;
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
    const host = cleanHost(url.searchParams.get('host'));
    if (!host) {
      return jsonResponse({ status: 'error', message: 'Missing or invalid host' }, 400);
    }

    const search = (url.searchParams.get('search') || '').trim();
    let searchAlt = '';
    if (search) {
      const encoded = encodeURI(search);
      if (encoded !== search) {
        searchAlt = encoded;
      } else if (search.includes('%')) {
        try {
          const decoded = decodeURIComponent(search);
          if (decoded !== search) searchAlt = decoded;
        } catch {}
      }
    }
    const sort = url.searchParams.get('sort') === 'path' ? 'path' : 'page_pv';
    const dir = url.searchParams.get('dir') === 'asc' ? 'asc' : 'desc';
    const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const offset = (page - 1) * limit;
    const pruneThreshold = Math.max(
      1,
      parseInt(url.searchParams.get('pruneThreshold') || '10', 10) || 10
    );
    const days = Math.min(365, Math.max(1, parseInt(url.searchParams.get('days') || '30', 10) || 30));

    const data = await callRpc(
      db,
      'eocount_admin_site_pages',
      {
        p_host: host,
        p_today: getTodayDateKey(),
        p_search: search,
        p_sort: sort,
        p_dir: dir,
        p_limit: limit,
        p_offset: offset,
        p_prune_threshold: pruneThreshold,
        p_days: days,
        p_search_alt: searchAlt,
      },
      1
    );

    return jsonResponse({
      status: 'success',
      data: {
        site: data?.site || null,
        daily: Array.isArray(data?.daily) ? data.daily : [],
        totalPages: Number(data?.totalPages || 0),
        total: Number(data?.total || 0),
        page,
        limit,
        pruneCount: Number(data?.pruneCount || 0),
        pruneSamples: Array.isArray(data?.pruneSamples) ? data.pruneSamples : [],
        items: Array.isArray(data?.items) ? data.items : [],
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
    const host = cleanHost(body?.host);
    if (!host) {
      return jsonResponse({ status: 'error', message: 'Missing or invalid host' }, 400);
    }

    const nowIso = new Date().toISOString();

    const hasSiteFields =
      body.site_pv !== undefined ||
      body.site_uv !== undefined ||
      typeof body.is_pinned === 'boolean' ||
      typeof body.is_hidden === 'boolean';

    if (hasSiteFields) {
      const siteRow = { host, updated_at: nowIso };
      if (body.site_pv !== undefined) siteRow.site_pv = Math.max(0, Number(body.site_pv || 0));
      if (body.site_uv !== undefined) siteRow.site_uv = Math.max(0, Number(body.site_uv || 0));
      if (typeof body.is_pinned === 'boolean') siteRow.is_pinned = body.is_pinned;
      if (typeof body.is_hidden === 'boolean') siteRow.is_hidden = body.is_hidden;
      await execQuery(() => db.from('eocount_sites').upsert(siteRow), 1);
    }

    const pages = Array.isArray(body.pages) ? body.pages : [];
    const MAX_PUT_PAGES = 200;
    if (pages.length > MAX_PUT_PAGES) {
      return jsonResponse(
        { status: 'error', message: `Too many pages in a single request (max ${MAX_PUT_PAGES})` },
        400
      );
    }

    const pageMap = new Map();
    for (const item of pages) {
      if (!item?.path || typeof item.path !== 'string') continue;
      const rawPath = item.path.startsWith('/') ? item.path : `/${item.path}`;
      const norm = normalizeUrl(`https://${host}${rawPath}`);
      const cleanPath = norm.valid ? norm.path : rawPath;
      const pathHash =
        typeof item.path_hash === 'string' && item.path_hash.trim()
          ? item.path_hash.trim()
          : await getPathHash16(cleanPath);
      pageMap.set(pathHash, {
        host,
        path_hash: pathHash,
        path: cleanPath,
        page_pv: Math.max(0, Number(item.page_pv || 0)),
        updated_at: nowIso,
      });
    }

    const pageRows = Array.from(pageMap.values());
    if (pageRows.length > 0) {
      await execQuery(() => db.from('eocount_pages').upsert(pageRows), 1);
    }

    return jsonResponse({
      status: 'success',
      data: { host, updatedSite: hasSiteFields, updatedPages: pageRows.length },
    });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.message }, 500);
  }
}

export async function onRequestPatch({ request, env }) {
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
    const host = cleanHost(body?.host);
    if (!host) {
      return jsonResponse({ status: 'error', message: 'Missing or invalid host' }, 400);
    }

    const patch = { updated_at: new Date().toISOString() };
    if (typeof body.is_pinned === 'boolean') patch.is_pinned = body.is_pinned;
    if (typeof body.is_hidden === 'boolean') patch.is_hidden = body.is_hidden;
    if (Object.keys(patch).length === 1) {
      return jsonResponse({ status: 'error', message: 'No valid flags to update' }, 400);
    }

    const updated = await execQuery(
      () =>
        db
          .from('eocount_sites')
          .update(patch)
          .eq('host', host)
          .select('host,is_pinned,is_hidden,updated_at')
          .single(),
      1
    );

    return jsonResponse({ status: 'success', data: updated });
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
    const host = cleanHost(body?.host);
    if (!host) {
      return jsonResponse({ status: 'error', message: 'Missing or invalid host' }, 400);
    }

    const action = body?.action || (body?.path_hash ? 'page' : body?.threshold ? 'prune' : 'domain');

    if (action === 'domain') {
      const result = await callRpc(db, 'eocount_delete_domain', { p_host: host }, 1);
      return jsonResponse({
        status: 'success',
        message: 'Domain deleted',
        data: {
          host,
          deletedSites: Number(result?.deletedSites || 0),
          deletedPages: Number(result?.deletedPages || 0),
          deletedDaily: Number(result?.deletedDaily || 0),
          deletedVisitors: Number(result?.deletedVisitors || 0),
        },
      });
    }

    if (action === 'prune') {
      const threshold = parseInt(body?.threshold, 10);
      if (!Number.isFinite(threshold) || threshold < 1) {
        return jsonResponse({ status: 'error', message: 'Invalid threshold' }, 400);
      }
      const result = await callRpc(
        db,
        'eocount_prune_pages',
        { p_host: host, p_threshold: threshold },
        1
      );
      return jsonResponse({
        status: 'success',
        message: 'Pruned',
        data: { host, threshold, deleted: Number(result?.deleted || 0) },
      });
    }

    if (action === 'page') {
      const pathHash = typeof body?.path_hash === 'string' ? body.path_hash.trim() : '';
      if (!pathHash) {
        return jsonResponse({ status: 'error', message: 'Missing path_hash' }, 400);
      }
      await execQuery(
        () =>
          db
            .from('eocount_pages')
            .delete()
            .eq('host', host)
            .eq('path_hash', pathHash),
        1
      );
      return jsonResponse({
        status: 'success',
        message: 'Page deleted',
        data: { host, path_hash: pathHash },
      });
    }

    return jsonResponse({ status: 'error', message: 'Unsupported delete action' }, 400);
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.message }, 500);
  }
}

import { createClient } from '@edgeone/makers-pg';

let invokeCount = 0;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function roundMs(ms) {
  return Math.round(ms * 10) / 10;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...CORS_HEADERS,
    },
  });
}

export function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestGet(context) {
  const totalStart = performance.now();
  invokeCount += 1;
  const coldStart = invokeCount === 1;

  const { request, env, geo, server, uuid } = context;
  const pgUrl = env?.EOCOUNT_PG_URL || '';
  const pgSecret = env?.EOCOUNT_PG_SECRET_KEY || '';
  const pgPub = env?.EOCOUNT_PG_PUBLISHABLE_KEY || '';

  let pgHost = null;
  if (pgUrl) {
    try {
      pgHost = new URL(pgUrl).host;
    } catch {
      pgHost = 'invalid-url';
    }
  }

  const envStatus = {
    hasUrl: Boolean(pgUrl),
    hasSecretKey: Boolean(pgSecret),
    hasPublishableKey: Boolean(pgPub),
    pgHost,
  };

  if (!pgUrl || !pgSecret) {
    return jsonResponse({
      ok: false,
      runtime: 'cloud-functions',
      nodeVersion: process.version,
      server: server || null,
      geo: geo || null,
      uuid: uuid || null,
      coldStart,
      invokeCount,
      reason: 'EOCOUNT_PG_URL or EOCOUNT_PG_SECRET_KEY not injected into cloud-functions env',
      envStatus,
    });
  }

  const reqUrl = new URL(request.url);
  const rounds = Math.min(
    5,
    Math.max(1, parseInt(reqUrl.searchParams.get('n') || '3', 10) || 3)
  );
  const db = createClient(pgUrl, pgSecret);

  const probeStart = performance.now();
  const probe = await db.rpc('eocount_ping');
  const probeMs = roundMs(performance.now() - probeStart);

  let mode;
  let rpcProbe;
  const timingsMs = [];

  if (!probe.error) {
    mode = 'rpc';
    rpcProbe = { available: true, data: probe.data, rttMs: probeMs };
    timingsMs.push({ round: 1, rttMs: probeMs });

    for (let i = 2; i <= rounds; i++) {
      const t0 = performance.now();
      const step = await db.rpc('eocount_ping');
      const rttMs = roundMs(performance.now() - t0);
      timingsMs.push({
        round: i,
        rttMs,
        ...(step.error ? { error: step.error.message } : {}),
      });
    }
  } else {
    mode = 'openapi-root';
    rpcProbe = {
      available: false,
      errorCode: probe.error.code || null,
      message: probe.error.message,
      rttMs: probeMs,
    };

    const baseRoot = pgUrl.replace(/\/+$/, '') + '/';
    for (let i = 1; i <= rounds; i++) {
      const t0 = performance.now();
      const res = await fetch(baseRoot, {
        headers: {
          apikey: pgSecret,
          Authorization: `Bearer ${pgSecret}`,
          Accept: 'application/json',
        },
      });
      await res.text();
      const rttMs = roundMs(performance.now() - t0);
      timingsMs.push({ round: i, status: res.status, rttMs });
    }
  }

  const values = timingsMs.map((t) => t.rttMs);
  const firstMs = values[0] ?? 0;
  const minMs = values.length ? Math.min(...values) : 0;
  const maxMs = values.length ? Math.max(...values) : 0;
  const avgMs = values.length
    ? roundMs(values.reduce((acc, v) => acc + v, 0) / values.length)
    : 0;
  const totalMs = roundMs(performance.now() - totalStart);

  return jsonResponse({
    ok: true,
    runtime: 'cloud-functions',
    nodeVersion: process.version,
    server: server || null,
    geo: geo || null,
    uuid: uuid || null,
    coldStart,
    invokeCount,
    mode,
    envStatus,
    rpcProbe,
    rounds,
    timingsMs,
    summary: { firstMs, minMs, avgMs, maxMs, totalMs },
  });
}

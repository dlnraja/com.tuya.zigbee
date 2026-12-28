'use strict';

// P3724: Shared read-only fallback against the public Athom Apps API
// (https://apps-api.athom.com/api/v1/app/<appId>). Used when the private
// /build listing returns an empty list despite a valid PAT so final gates and
// the master breaker can still confirm the published Test/Live build.
const PUBLIC_API_BASE = 'https://apps-api.athom.com/api/v1/app';

function toPublicEntry(raw, state) {
  if (!raw || typeof raw !== 'object' || !raw.version) {return null;}
  const idNum = Number(raw.id);
  return {
    id: Number.isFinite(idNum) ? idNum : 0,
    version: String(raw.version),
    state,
    channel: state,
    at: raw.stateChangedAt || null,
    source: 'public-api',
  };
}

async function fetchPublicBuilds(appId, { timeoutMs = 15000, fetchImpl = global.fetch } = {}) {
  if (!appId || typeof fetchImpl !== 'function') {return [];}
  const url = `${PUBLIC_API_BASE}/${encodeURIComponent(String(appId))}`;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!res || !res.ok) {return [];}
    const body = await res.json().catch(() => null);
    if (!body || typeof body !== 'object') {return [];}
    const out = [];
    const testEntry = toPublicEntry(body.testBuild, 'test');
    const liveEntry = toPublicEntry(body.liveBuild, 'live');
    if (testEntry) {out.push(testEntry);}
    if (liveEntry) {out.push(liveEntry);}
    return out;
  } catch (_e) {
    return [];
  } finally {
    if (timer) {clearTimeout(timer);}
  }
}

function mergeBuilds(privateBuilds, publicBuilds) {
  const base = Array.isArray(privateBuilds) ? privateBuilds.slice() : [];
  const pub = Array.isArray(publicBuilds) ? publicBuilds : [];
  const seen = new Set(
    base
      .filter((b) => b && b.version != null && b.state != null)
      .map((b) => `${b.version}|${String(b.state).toLowerCase()}`),
  );
  for (const entry of pub) {
    if (!entry || entry.version == null || entry.state == null) {continue;}
    const key = `${entry.version}|${String(entry.state).toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      base.push(entry);
    }
  }
  return base;
}

module.exports = { PUBLIC_API_BASE, fetchPublicBuilds, mergeBuilds };

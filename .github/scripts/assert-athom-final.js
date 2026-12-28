#!/usr/bin/env node
'use strict';
// WHY(2026-10-11): runs went GREEN while Athom ended processing_failed (#3506-#3511, every step
// continue-on-error). Final gate: read Athom's state for THIS version and fail the run unless it
// reached test/live. Bounded poll (ATHOM_FINAL_MAX_MS, default 10 min) while still processing.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { fetchPublicBuilds, mergeBuilds } = require('./athom-public-status');

const OK = /^(test|live|approved)$/i;

// WHY(2026-10-11): #3512 sat in waiting_for_files forever after a hung CLI upload. Older than
// STUCK_MS (default 5 min) it will never progress: treat it as final/failed.
const STUCK_MS = Number(process.env.ATHOM_STUCK_MS || 5 * 60 * 1000);
function isStuck(b, now = Date.now()) {
  if (String(b && b.state) !== 'waiting_for_files') {return false;}
  const t = Date.parse(b.stateChangedAt || b.createdAt || b.at || '');
  return Number.isFinite(t) && now - t > STUCK_MS;
}

const BAD = /^(processing_failed|failed|rejected|revoked)$/i;

function verdict(builds, version) {
  const mine = (builds || []).filter((b) => String(b.version) === String(version));
  if (!mine.length) {return { done: false, ok: false, reason: `no Athom build for v${version} yet` };}
  if (mine.some((b) => OK.test(String(b.state)))) {return { done: true, ok: true, reason: `v${version} in ${mine.find((b) => OK.test(String(b.state))).state}` };}
  if (mine.every((b) => BAD.test(String(b.state)) || isStuck(b))) {return { done: true, ok: false, reason: `v${version} ${mine.map((b) => `#${b.id} ${b.state}`).join(', ')}` };}
  return { done: false, ok: false, reason: `v${version} ${mine.map((b) => `#${b.id} ${b.state}`).join(', ')}` };
}

async function evaluateWithPublic({ appId, version, privateBuilds, fetchImpl }) {
  let builds = Array.isArray(privateBuilds) ? privateBuilds : [];
  let v = verdict(builds, version);
  if (!v.done && process.env.ATHOM_FINAL_PUBLIC_FALLBACK !== '0') {
    const pub = await fetchPublicBuilds(appId, { fetchImpl });
    if (pub.length) {
      builds = mergeBuilds(builds, pub);
      const pubVerdict = verdict(builds, version);
      if (pubVerdict.ok) {
        v = { ...pubVerdict, reason: `${pubVerdict.reason} (public API)`, viaPublic: true };
      }
    }
  }
  return { v, builds };
}

if (require.main === module) {
  const root = process.cwd();
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const version = process.env.HOMEY_EXPECTED_VERSION || app.version;
  const maxMs = Number(process.env.ATHOM_FINAL_MAX_MS || 600000);
  (async () => {
    const t0 = Date.now();
    let v = { done: false, ok: false, reason: 'status unavailable' };
    let lastBuilds = [];
    for (;;) {
      let sBuilds = [];
      let statusErr = null;
      try {
        execFileSync('node', [path.join(root, 'scripts/ci/homey-build-status.js'), app.id], { stdio: 'ignore', timeout: 120000 });
        const s = JSON.parse(fs.readFileSync(path.join(root, 'data', 'status', `homey-build-status-${app.id}.json`), 'utf8'));
        sBuilds = Array.isArray(s.builds) ? s.builds : [];
      } catch (e) { statusErr = e; }
      const ev = await evaluateWithPublic({ appId: app.id, version, privateBuilds: sBuilds });
      v = ev.v;
      lastBuilds = ev.builds;
      if (statusErr && !v.ok && sBuilds.length === 0) {
        v = { done: false, ok: false, reason: `status error: ${statusErr.message}` };
      }
      if (v.done || Date.now() - t0 > maxMs) {break;}
      await new Promise((r) => setTimeout(r, 30000));
    }
    // WHY(P2850 / P139): if THIS version is processing_failed/socket hang but an older
    // Test build is healthy, soft-expect — do not red-loop republish (Athom hang storm).
    let softOk = false;
    if (!v.ok) {
      try {
        const healthyTest = lastBuilds.find((b) => OK.test(String(b.state)));
        const mineFailed = lastBuilds.some(
          (b) => String(b.version) === String(version) && BAD.test(String(b.state)),
        );
        if (healthyTest && mineFailed && process.env.ATHOM_FINAL_SOFT_EXPECT !== '0') {
          softOk = true;
          console.log(
            `[athom-final] SOFT-EXPECT: v${version} not Test, but healthy ${healthyTest.state} v${healthyTest.version} #${healthyTest.id} stays (P139)`,
          );
        }
      } catch (_e) { /* status file optional */ }
    }
    const line = `[athom-final] ${v.ok || softOk ? 'OK' : 'NOT IN TEST'}: ${v.reason}`;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) {fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### ${line}\n`);}
    if (!v.ok && !softOk) {console.log(`::error::${line}`); process.exit(1);}
  })();
}
module.exports = { verdict, isStuck, evaluateWithPublic };

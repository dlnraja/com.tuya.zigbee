#!/usr/bin/env node
'use strict';
/**
 * P3200 (GH#581/#584, t765u) + P3648: a couple listed in a driver.compose.json can still be
 * MISSING from the package Athom receives, because prepare-publish compacts the
 * mfr x productId matrix (climate_sensor 1949 mfrs -> ~19). The user then gets
 * "Unknown Zigbee device" while the Device Finder (source) shows the couple.
 *
 * This check replays the publish compaction (+ TS0601 top-up) in memory and reports
 * every user-reported couple that is listed in source but absent from the payload,
 * with the sacred-pin entry to add. It also flags case-only matches (reported string
 * not listed exactly, another case is) as SUSPECT -- report only, never auto-adds.
 *
 * P3648 additions:
 * - couplesFromIssues() also extracts structured non-_TZ* brand interviews
 *   (e.g. manufacturerName: Zbeacon, modelId: DS01) without cross-producting.
 * - --diff <baseRef> / checkAddedManufacturers() verifies that any newly added
 *   manufacturerName in drivers/<id>/driver.compose.json survives publish compaction.
 *
 * Reported couples: data/leads/reported-couples.json  [{mfr,pid,source}]
 *                   + optional --issues <gh issue list --json number,title,body file>
 *                   + optional --diff <git baseRef>
 * Default mode = report (exit 0). --strict exits 1 on a dropped couple or added mfr.
 * Nothing here is read at runtime; app.json is not modified.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MFR_RE = /\b(_T[ZY][A-Z0-9]{0,4}_[A-Za-z0-9]{8})\b/g;
const PID_RE = /\b(TS[0-9]{3,4}[A-Z]?|TY[0-9]{4}[A-Z]?)\b/g;
const STRUCT_MFR_RE = /["'`]?manufacturerName["'`]?\s*[:=]\s*["'`]([A-Za-z0-9_. /-]{2,48})["'`]/gi;
const STRUCT_MFR_BARE_RE = /\bmanufacturerName\s*[:=]\s*([A-Za-z0-9_.-]{2,48})(?:\s|$|,)/gi;
const STRUCT_PID_RE = /["'`]?(?:modelId|productId)["'`]?\s*[:=]\s*["'`]([A-Za-z0-9_.()/ -]{2,48})["'`]/gi;
const STRUCT_PID_BARE_RE = /\b(?:modelId|productId)\s*[:=]\s*([A-Za-z0-9_.()-]{2,48})(?:\s|$|,)/gi;
const PLACEHOLDER_VALS = new Set(['unknown', 'null', 'none', 'n/a', 'undefined', 'string', 'true', 'false']);

function cleanStructuredValues(txt, quotedRe, bareRe) {
  const vals = new Set();
  for (const re of [quotedRe, bareRe]) {
    for (const m of txt.matchAll(re)) {
      const v = String(m[1] || '').trim();
      if (!v || v.length < 2 || PLACEHOLDER_VALS.has(v.toLowerCase())) {continue;}
      vals.add(v);
    }
  }
  return [...vals];
}

function couplesFromIssues(issues) {
  const out = [];
  const seen = new Set();
  const pushUnique = (mfr, pid, source) => {
    const k = `${mfr}|${pid}|${source}`;
    if (seen.has(k)) {return;}
    seen.add(k);
    out.push({ mfr, pid, source });
  };
  for (const i of issues || []) {
    const txt = `${i.title || ''}\n${i.body || ''}`;
    const src = `GH#${i.number}`;
    const mfrs = [...new Set([...txt.matchAll(MFR_RE)].map((m) => m[1]))];
    const pids = [...new Set([...txt.matchAll(PID_RE)].map((m) => m[1]))];
    // WHY: only one pid in the report = unambiguous pairing; never cross-product several.
    if (pids.length === 1) {
      for (const mfr of mfrs) {pushUnique(mfr, pids[0], src);}
    }
    // P3648: also extract structured non-_TZ* brand interviews (Zbeacon/DS01, eWeLink, HOBEIAN, etc.).
    const sMfrs = cleanStructuredValues(txt, STRUCT_MFR_RE, STRUCT_MFR_BARE_RE);
    const sPids = cleanStructuredValues(txt, STRUCT_PID_RE, STRUCT_PID_BARE_RE);
    if (sPids.length === 1 && sMfrs.length > 0) {
      for (const mfr of sMfrs) {pushUnique(mfr, sPids[0], src);}
    }
  }
  return out;
}

function listedIn(manifest, mfr, pid) {
  const exact = []; const caseOnly = [];
  for (const d of manifest.drivers || []) {
    const z = d.zigbee; if (!z) {continue;}
    const mf = [].concat(z.manufacturerName || []); const pi = [].concat(z.productId || []);
    if (!pi.includes(pid)) {continue;}
    if (mf.includes(mfr)) {exact.push(d.id);}
    else if (mf.some((x) => x.toLowerCase() === mfr.toLowerCase())) {caseOnly.push(d.id);}
  }
  return { exact, caseOnly };
}

function simulatePayload(root, manifest, env = process.env) {
  const { compactZigbeeIdentifiers } = require(path.join(root, 'scripts/maintenance/compact-zigbee-identifiers.cjs'));
  const src = JSON.parse(JSON.stringify(manifest));
  const out = JSON.parse(JSON.stringify(manifest));
  const prev = process.cwd(); process.chdir(root);
  try {
    compactZigbeeIdentifiers(out, {
      maxTotalCombos: Number(env.HOMEY_ZIGBEE_MAX_TOTAL_COMBOS) || 15500,
      maxDriverCombos: Number(env.HOMEY_ZIGBEE_MAX_DRIVER_COMBOS) || 1500,
    });
    const topPath = path.join(root, 'scripts/maintenance/ts0601-topup.cjs');
    if (fs.existsSync(topPath)) {
      const tu = require(topPath);
      const tmp = path.join(require('os').tmpdir(), `p3200-${process.pid}.json`);
      fs.writeFileSync(tmp, JSON.stringify(out));
      tu.topUpFile(src, tmp, { maxTotal: Number(env.HOMEY_ZIGBEE_TOPUP_MAX_TOTAL) || 20000, maxDriver: Number(env.HOMEY_ZIGBEE_TOPUP_MAX_DRIVER) || 2000, maxCaseForms: Number(env.HOMEY_ZIGBEE_MAX_CASE_FORMS) || 2 });
      const r = JSON.parse(fs.readFileSync(tmp, 'utf8')); fs.unlinkSync(tmp); return r;
    }
    return out;
  } finally { process.chdir(prev); }
}

function check({ root, manifest, reported, payload }) {
  const dropped = []; const suspect = []; const ok = [];
  const pay = payload || simulatePayload(root, manifest);
  for (const c of reported) {
    const src = listedIn(manifest, c.mfr, c.pid);
    if (!src.exact.length) {
      if (src.caseOnly.length) {suspect.push({ ...c, drivers: src.caseOnly });}
      continue; // not listed at all = a device request, not this class
    }
    const p = listedIn(pay, c.mfr, c.pid);
    if (p.exact.length) {ok.push(c);}
    else {dropped.push({ ...c, drivers: src.exact });}
  }
  return { ok, dropped, suspect };
}

/**
 * P3648: extract newly added manufacturerName entries from git diff against baseRef
 * on drivers/star/driver.compose.json.
 */
function addedManufacturersFromDiff(root, baseRef) {
  let diffText = '';
  try {
    diffText = execFileSync(
      'git',
      ['diff', '--unified=0', baseRef, '--', 'drivers/*/driver.compose.json'],
      { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
  } catch (_) {
    return [];
  }
  const added = [];
  const seen = new Set();
  let currentDriver = null;
  for (const line of diffText.split('\n')) {
    const fm = /^\+\+\+ b\/drivers\/([^/]+)\/driver\.compose\.json$/.exec(line);
    if (fm) { currentDriver = fm[1]; continue; }
    if (!currentDriver || !line.startsWith('+') || line.startsWith('+++')) {continue;}
    const sm = /^\+\s*"([^"]+)",?\s*$/.exec(line);
    if (!sm) {continue;}
    const val = sm[1];
    // Verify val is actually in that driver's current manufacturerName array.
    const composePath = path.join(root, 'drivers', currentDriver, 'driver.compose.json');
    if (!fs.existsSync(composePath)) {continue;}
    try {
      const compose = JSON.parse(fs.readFileSync(composePath, 'utf8'));
      const mfrs = [].concat((compose.zigbee && compose.zigbee.manufacturerName) || []);
      if (!mfrs.includes(val)) {continue;}
      const k = `${currentDriver}|${val}`;
      if (seen.has(k)) {continue;}
      seen.add(k);
      added.push({ driverId: currentDriver, mfr: val });
    } catch (_) { /* ignore malformed compose */ }
  }
  return added;
}

/**
 * P3648: check that every newly added (driverId, mfr) in source manifest survives
 * into the simulated publish payload on that driver.
 */
function checkAddedManufacturers({ root, manifest, added, payload }) {
  const pay = payload || simulatePayload(root, manifest);
  const srcById = new Map((manifest.drivers || []).map((d) => [d.id, d]));
  const payById = new Map((pay.drivers || []).map((d) => [d.id, d]));
  const ok = [];
  const dropped = [];
  for (const item of added || []) {
    const sd = srcById.get(item.driverId);
    if (!sd || !sd.zigbee) {continue;}
    const srcMfrs = [].concat(sd.zigbee.manufacturerName || []);
    if (!srcMfrs.includes(item.mfr)) {continue;}
    const pd = payById.get(item.driverId);
    const payMfrs = pd && pd.zigbee ? [].concat(pd.zigbee.manufacturerName || []) : [];
    if (payMfrs.includes(item.mfr)) {ok.push(item);}
    else {dropped.push(item);}
  }
  return { ok, dropped };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const root = process.cwd();
  const strict = args.includes('--strict');
  const ii = args.indexOf('--issues');
  const di = args.indexOf('--diff');
  const ledgerPath = path.join(root, 'data/leads/reported-couples.json');
  let reported = fs.existsSync(ledgerPath) ? JSON.parse(fs.readFileSync(ledgerPath, 'utf8')).couples || [] : [];
  if (ii >= 0 && args[ii + 1] && fs.existsSync(args[ii + 1])) {reported = reported.concat(couplesFromIssues(JSON.parse(fs.readFileSync(args[ii + 1], 'utf8'))));}
  const seen = new Set(); reported = reported.filter((c) => { const k = `${c.mfr}|${c.pid}`; if (seen.has(k)) {return false;} seen.add(k); return true; });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const pay = simulatePayload(root, manifest);
  const r = check({ root, manifest, reported, payload: pay });
  console.log(`[P3200] reported couples: ${reported.length}, in payload ${r.ok.length}, DROPPED by compaction ${r.dropped.length}, case-suspect ${r.suspect.length}`);
  for (const d of r.dropped) {console.log(`  DROPPED ${d.mfr}|${d.pid} (${d.source}) listed in ${d.drivers.join(',')} -> add to config/architecture/publish-sacred-keep-couples.json: {"mfr":"${d.mfr}","pid":"${d.pid}","driverId":"${d.drivers[0]}"}`);}
  for (const s of r.suspect) {console.log(`  CASE-SUSPECT ${s.mfr}|${s.pid} (${s.source}) only another case in ${s.drivers.join(',')} -- verify the wire string (interview/Z2M) before adding one variant`);}
  let diffDropped = 0;
  if (di >= 0 && args[di + 1]) {
    const added = addedManufacturersFromDiff(root, args[di + 1]);
    const dr = checkAddedManufacturers({ root, manifest, added, payload: pay });
    diffDropped = dr.dropped.length;
    console.log(`[P3648] diff added manufacturers vs ${args[di + 1]}: ${added.length}, survived ${dr.ok.length}, DROPPED ${dr.dropped.length}`);
    for (const d of dr.dropped) {console.log(`  DIFF-DROPPED ${d.driverId} | ${d.mfr} -> pin in config/architecture/publish-sacred-keep-couples.json`);}
  }
  if (strict && (r.dropped.length || diffDropped)) {process.exit(1);}
}

module.exports = {
  couplesFromIssues,
  listedIn,
  simulatePayload,
  check,
  addedManufacturersFromDiff,
  checkAddedManufacturers,
};

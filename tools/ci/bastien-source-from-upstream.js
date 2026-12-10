#!/usr/bin/env node
'use strict';

/**
 * P3560 — Intelligent Upstream Fallback Sourcer for Zigbee Bastien (bastien-home <- master / stable-v5)
 *
 * When Zigbee Bastien (bastien-home) does not find a driver or a device couple (manufacturerName|productId)
 * in its local house fleet, this tool intelligently searches origin/master and origin/stable-v5, ranks
 * candidates (pinned couple > sacred-keep > exact case > already in Bastien keepDriverIds > present on both
 * branches > specific driver over generic > preferred branch), and surgically sources ONLY what is missing:
 *   - Missing driver directory (drivers/<id>/**) + any missing relative lib/ helpers
 *   - Missing couple (manufacturerName + productId) into driver.compose.json
 *   - Sacred publish-compaction pin in config/architecture/publish-sacred-keep-couples.json
 *   - Optional (--add-to-fleet) keepDriverIds entry + P3262 trialAllow bump in config/driver-count-ceiling.json
 *
 * HARD IDENTITY SHIELD (P2606): NEVER overwrites app.json, .homeycompose/app.json, package.json,
 * package-lock.json, .homeychangelog.json, bastien-house-ssot.json, or dual-app-tracks.json.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

const FORBIDDEN_PATHS = Object.freeze([
  'app.json',
  '.homeycompose/app.json',
  'package.json',
  'package-lock.json',
  '.homeychangelog.json',
  'config/architecture/bastien-house-ssot.json',
  'config/architecture/dual-app-tracks.json',
]);

const GENERIC_DRIVERS = new Set([
  'universal_fallback',
  'universal_zigbee',
  'generic_tuya',
  'generic_diy',
  'device_generic_tuya',
  'device_generic_tuya_universal',
  'device_generic_diy_universal',
  'wifi_generic',
]);

function isSafeSourcePath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..')) return false;
  if (FORBIDDEN_PATHS.includes(norm)) return false;
  if (norm.startsWith('.github/')) return false;
  if (norm.startsWith('drivers/') || norm.startsWith('lib/')) return true;
  return false;
}

function parseCoupleSpec(spec) {
  if (!spec) return null;
  if (typeof spec === 'object' && spec.mfr && spec.pid) {
    return { mfr: String(spec.mfr).trim(), pid: String(spec.pid).trim() };
  }
  const s = String(spec).trim();
  const sep = s.includes('|') ? '|' : (s.includes('/') ? '/' : null);
  if (!sep) return null;
  const parts = s.split(sep).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  return { mfr: parts[0], pid: parts[1] };
}

function extractCouplesFromText(text) {
  const found = [];
  const seen = new Set();
  const add = (mfr, pid) => {
    const m = String(mfr || '').trim();
    const p = String(pid || '').trim();
    if (!m || !p) return;
    const key = `${m.toLowerCase()}|${p.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ mfr: m, pid: p });
  };
  const s = String(text || '');
  // 1) Structured runtime tag: [BASTIEN-UPSTREAM-SOURCE] mfr=... pid=...
  for (const m of s.matchAll(/\[BASTIEN-UPSTREAM-SOURCE\][^\n]*?mfr=([^\s,|]+)[^\n]*?pid=([^\s,|]+)/gi)) {
    add(m[1], m[2]);
  }
  // 2) Homey diag JSON snippets: "modelId": "ZG-204Z", "manufacturerName": "HOBEIAN" (either order)
  for (const m of s.matchAll(/modelId["']?\s*[:=]\s*["']([^"'\s,}]+)["'][\s\S]{0,120}?manufacturerName["']?\s*[:=]\s*["']([^"'\s,}]+)["']/gi)) {
    add(m[2], m[1]);
  }
  for (const m of s.matchAll(/manufacturerName["']?\s*[:=]\s*["']([^"'\s,}]+)["'][\s\S]{0,120}?modelId["']?\s*[:=]\s*["']([^"'\s,}]+)["']/gi)) {
    add(m[1], m[2]);
  }
  // 3) Explicit mfr|pid lines (Tuya/Zigbee prefixes)
  for (const m of s.matchAll(/\b((?:_TZ[A-Z0-9_]+|HOBEIAN|Tuya|eWeLink|SONOFF|LUMI|Danfoss|Heiman|Moes)[A-Za-z0-9_.-]*)\|([A-Za-z0-9_.-]+)\b/g)) {
    add(m[1], m[2]);
  }
  return found;
}

function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_e) {
    return fallback;
  }
}

function gitRun(args, root = ROOT) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (_e) {
    return null;
  }
}

function resolveAvailableRef(name, root = ROOT) {
  const candidates = name.startsWith('origin/') ? [name, name.slice(7)] : [`origin/${name}`, name];
  for (const ref of candidates) {
    const out = gitRun(['rev-parse', '--verify', '--quiet', ref], root);
    if (out && out.trim()) return ref;
  }
  return null;
}

function gitReadJson(ref, relPath, root = ROOT) {
  const raw = gitRun(['show', `${ref}:${relPath}`], root);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_e) { return null; }
}

function gitListDir(ref, relDir, root = ROOT) {
  const raw = gitRun(['ls-tree', '-r', '--name-only', ref, relDir], root);
  if (!raw) return [];
  return raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function getKeepSet(root = ROOT) {
  const fleet = readJsonSafe(path.join(root, 'config/architecture/bastien-publish-fleet-ssot.json'), {});
  return new Set(Array.isArray(fleet.keepDriverIds) ? fleet.keepDriverIds : []);
}

function sacredEntryKey(entry) {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim().toLowerCase();
  if (typeof entry === 'object' && entry.mfr && entry.pid) {
    return `${String(entry.mfr).trim().toLowerCase()}|${String(entry.pid).trim().toLowerCase()}`;
  }
  return '';
}

function getSacredCouplesSet(root = ROOT) {
  const sacred = readJsonSafe(path.join(root, 'config/architecture/publish-sacred-keep-couples.json'), {});
  const list = Array.isArray(sacred.couples) ? sacred.couples : (Array.isArray(sacred) ? sacred : []);
  return new Set(list.map(sacredEntryKey).filter(Boolean));
}

function composeHasCouple(compose, mfr, pid) {
  const mfrs = (compose && compose.zigbee && Array.isArray(compose.zigbee.manufacturerName)) ? compose.zigbee.manufacturerName : [];
  const pids = (compose && compose.zigbee && Array.isArray(compose.zigbee.productId)) ? compose.zigbee.productId : [];
  const mLow = mfr.toLowerCase();
  const pLow = pid.toLowerCase();
  const exactM = mfrs.includes(mfr);
  const exactP = pids.includes(pid);
  if (exactM && exactP) return 'exact';
  const ciM = mfrs.some((x) => String(x).toLowerCase() === mLow);
  const ciP = pids.some((x) => String(x).toLowerCase() === pLow);
  if (ciM && ciP) return 'ci';
  return null;
}

function checkLocalCoverage(root, { couple, driver } = {}) {
  const keepSet = getKeepSet(root);
  const sacredSet = getSacredCouplesSet(root);
  const driversDir = path.join(root, 'drivers');
  const res = {
    covered: false,
    driverExists: false,
    inKeepFleet: false,
    coupleInCompose: false,
    couplePinned: false,
    localDriver: null,
  };

  if (driver) {
    res.driverExists = fs.existsSync(path.join(driversDir, driver, 'driver.compose.json'));
    res.inKeepFleet = keepSet.has(driver);
    res.localDriver = res.driverExists ? driver : null;
  }

  if (couple) {
    const key = `${couple.mfr.toLowerCase()}|${couple.pid.toLowerCase()}`;
    res.couplePinned = sacredSet.has(key);
    const searchDrivers = driver ? [driver] : [...keepSet];
    for (const d of searchDrivers) {
      const compose = readJsonSafe(path.join(driversDir, d, 'driver.compose.json'));
      if (!compose) continue;
      if (composeHasCouple(compose, couple.mfr, couple.pid)) {
        res.coupleInCompose = true;
        res.localDriver = d;
        res.driverExists = true;
        res.inKeepFleet = keepSet.has(d);
        break;
      }
    }
    res.covered = res.driverExists && res.inKeepFleet && res.coupleInCompose && res.couplePinned;
  } else if (driver) {
    res.covered = res.driverExists && res.inKeepFleet;
  }

  return res;
}

function scoreCandidate(cand, opts = {}) {
  const keepSet = opts.keepSet || new Set();
  const preferredRef = opts.preferredRef || 'master';
  let score = 0;
  const reasons = [];

  if (cand.pinnedInUpstream) { score += 100; reasons.push('upstream_pin:+100'); }
  if (cand.sacredInUpstream) { score += 80; reasons.push('upstream_sacred:+80'); }
  if (cand.matchKind === 'exact') { score += 50; reasons.push('exact_case:+50'); }
  else if (cand.matchKind === 'ci') { score += 30; reasons.push('ci_match:+30'); }
  if (keepSet.has(cand.driver)) { score += 40; reasons.push('already_in_bastien_fleet:+40'); }
  if (cand.presentInBoth) { score += 25; reasons.push('confirmed_both_branches:+25'); }
  if (!GENERIC_DRIVERS.has(cand.driver)) { score += 20; reasons.push('specific_driver:+20'); }
  if (cand.sourceBranch === preferredRef) { score += 10; reasons.push(`prefer_${preferredRef}:+10`); }

  return { score, reasons };
}

function loadUpstreamIndex(ref, branchLabel, root = ROOT) {
  const pins = gitReadJson(ref, 'config/architecture/couple-driver-pins.json', root) || {};
  const pinMap = pins.pins || pins.couples || pins;
  const sacredRaw = gitReadJson(ref, 'config/architecture/publish-sacred-keep-couples.json', root) || {};
  const sacredList = Array.isArray(sacredRaw.couples) ? sacredRaw.couples : (Array.isArray(sacredRaw) ? sacredRaw : []);
  const sacredSet = new Set(sacredList.map(sacredEntryKey).filter(Boolean));
  const driverFiles = gitListDir(ref, 'drivers', root).filter((p) => /^drivers\/[^/]+\/driver\.compose\.json$/.test(p));
  const driverIds = driverFiles.map((p) => p.split('/')[1]);
  return { ref, branchLabel, pinMap, sacredSet, driverIds, composeCache: new Map() };
}

function getUpstreamCompose(idx, driverId, root = ROOT) {
  if (idx.composeCache.has(driverId)) return idx.composeCache.get(driverId);
  const c = gitReadJson(idx.ref, `drivers/${driverId}/driver.compose.json`, root);
  idx.composeCache.set(driverId, c);
  return c;
}

function findCoupleInIndex(idx, couple, root = ROOT) {
  const key = `${couple.mfr.toLowerCase()}|${couple.pid.toLowerCase()}`;
  const exactKey = `${couple.mfr}|${couple.pid}`;
  const pinnedDriver = (idx.pinMap && (idx.pinMap[exactKey] || idx.pinMap[key])) || null;
  const pinnedId = typeof pinnedDriver === 'string' ? pinnedDriver : (pinnedDriver && pinnedDriver.driver) || null;
  const sacredInUpstream = idx.sacredSet.has(key);

  const hits = [];
  // Fast path: check pinned driver first, then scan compose files
  const ordered = pinnedId && idx.driverIds.includes(pinnedId)
    ? [pinnedId, ...idx.driverIds.filter((d) => d !== pinnedId)]
    : idx.driverIds;

  for (const d of ordered) {
    const compose = getUpstreamCompose(idx, d, root);
    if (!compose) continue;
    const matchKind = composeHasCouple(compose, couple.mfr, couple.pid);
    if (matchKind) {
      hits.push({
        driver: d,
        sourceRef: idx.ref,
        sourceBranch: idx.branchLabel,
        matchKind,
        pinnedInUpstream: pinnedId === d,
        sacredInUpstream,
      });
    }
  }
  return hits;
}

function findMissingRelativeLibs(driverFilesContent, root = ROOT) {
  const missing = new Set();
  const re = /require\(\s*['"](\.\.\/\.\.\/lib\/[^'"]+)['"]\s*\)/g;
  for (const content of driverFilesContent) {
    for (const m of String(content || '').matchAll(re)) {
      let rel = m[1].replace(/^\.\.\/\.\.\//, '');
      if (!rel.endsWith('.js') && !rel.endsWith('.json')) rel += '.js';
      if (isSafeSourcePath(rel) && !fs.existsSync(path.join(root, rel))) {
        missing.add(rel);
      }
    }
  }
  return [...missing];
}

function copyFileFromGitRef(ref, relPath, root = ROOT) {
  if (!isSafeSourcePath(relPath)) {
    throw new Error(`P3560 identity/safety shield blocked path: ${relPath}`);
  }
  const buf = execFileSync('git', ['show', `${ref}:${relPath}`], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  const dest = path.join(root, relPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
}

function applyResolution(plan, opts = {}) {
  const root = opts.root || ROOT;
  const addToFleet = Boolean(opts.addToFleet);
  const touched = [];

  for (const item of plan.actions) {
    if (item.status !== 'resolved' || !item.winner) continue;
    const { driver, sourceRef } = item.winner;
    const driverDir = path.join(root, 'drivers', driver);

    // 1. Copy entire driver folder if missing locally
    if (!fs.existsSync(path.join(driverDir, 'driver.compose.json'))) {
      const files = gitListDir(sourceRef, `drivers/${driver}`, root);
      const jsContents = [];
      for (const rel of files) {
        if (!isSafeSourcePath(rel)) continue;
        copyFileFromGitRef(sourceRef, rel, root);
        touched.push(rel);
        if (rel.endsWith('.js')) {
          jsContents.push(fs.readFileSync(path.join(root, rel), 'utf8'));
        }
      }
      // Copy any missing relative lib/ helpers referenced by this driver
      const missingLibs = findMissingRelativeLibs(jsContents, root);
      for (const libRel of missingLibs) {
        const existsUpstream = gitRun(['cat-file', '-e', `${sourceRef}:${libRel}`], root);
        if (existsUpstream !== null) {
          copyFileFromGitRef(sourceRef, libRel, root);
          touched.push(libRel);
        }
      }
    }

    // 2. Ensure couple is in driver.compose.json
    if (item.couple) {
      const composePath = path.join(driverDir, 'driver.compose.json');
      const compose = readJsonSafe(composePath);
      if (compose && compose.zigbee) {
        let changed = false;
        compose.zigbee.manufacturerName = Array.isArray(compose.zigbee.manufacturerName) ? compose.zigbee.manufacturerName : [];
        compose.zigbee.productId = Array.isArray(compose.zigbee.productId) ? compose.zigbee.productId : [];
        if (!compose.zigbee.manufacturerName.includes(item.couple.mfr)) {
          compose.zigbee.manufacturerName.push(item.couple.mfr);
          changed = true;
        }
        if (!compose.zigbee.productId.includes(item.couple.pid)) {
          compose.zigbee.productId.push(item.couple.pid);
          changed = true;
        }
        if (changed) {
          fs.writeFileSync(composePath, JSON.stringify(compose, null, 2) + '\n', 'utf8');
          touched.push(`drivers/${driver}/driver.compose.json`);
        }
      }

      // 3. Pin couple in publish-sacred-keep-couples.json (object schema: { mfr, pid, driverId, note })
      const sacredPath = path.join(root, 'config/architecture/publish-sacred-keep-couples.json');
      const sacred = readJsonSafe(sacredPath);
      if (sacred && Array.isArray(sacred.couples)) {
        const keyLow = `${item.couple.mfr.toLowerCase()}|${item.couple.pid.toLowerCase()}`;
        if (!sacred.couples.some((c) => sacredEntryKey(c) === keyLow)) {
          sacred.couples.push({
            mfr: item.couple.mfr,
            pid: item.couple.pid,
            driverId: driver,
            note: `P3560 sourced from ${item.winner.sourceBranch} (${item.winner.sourceRef})`,
          });
          fs.writeFileSync(sacredPath, JSON.stringify(sacred, null, 2) + '\n', 'utf8');
          touched.push('config/architecture/publish-sacred-keep-couples.json');
        }
      }
    }

    // 4. Optional: add driver to Bastien keepDriverIds + bump trialAllow in driver-count-ceiling.json
    if (addToFleet) {
      const fleetPath = path.join(root, 'config/architecture/bastien-publish-fleet-ssot.json');
      const fleet = readJsonSafe(fleetPath);
      if (fleet && Array.isArray(fleet.keepDriverIds) && !fleet.keepDriverIds.includes(driver)) {
        fleet.keepDriverIds.push(driver);
        fs.writeFileSync(fleetPath, JSON.stringify(fleet, null, 2) + '\n', 'utf8');
        touched.push('config/architecture/bastien-publish-fleet-ssot.json');

        // Count how many keepDriverIds actually exist in drivers/
        const keptPresent = fleet.keepDriverIds.filter((d) => fs.existsSync(path.join(root, 'drivers', d, 'driver.compose.json'))).length;
        const ceilPath = path.join(root, 'config/driver-count-ceiling.json');
        const ceil = readJsonSafe(ceilPath);
        const appCfg = ceil && ceil.apps && ceil.apps['com.dlnraja.tuya.zigbee.bastien'];
        if (appCfg && keptPresent > (appCfg.lastAccepted || 0)) {
          appCfg.trialAllow = Math.max(appCfg.trialAllow || 0, keptPresent);
          fs.writeFileSync(ceilPath, JSON.stringify(ceil, null, 2) + '\n', 'utf8');
          touched.push('config/driver-count-ceiling.json');
        }
      }
    }
  }

  return [...new Set(touched)];
}

function collectAutoTargets(root = ROOT) {
  const targets = [];
  const seen = new Set();
  const addCouple = (mfr, pid, hint) => {
    if (!mfr || !pid) return;
    const k = `${String(mfr).toLowerCase()}|${String(pid).toLowerCase()}`;
    if (seen.has(k)) return;
    seen.add(k);
    targets.push({ couple: { mfr: String(mfr).trim(), pid: String(pid).trim() }, driver: hint || null });
  };
  const fleet = readJsonSafe(path.join(root, 'config/architecture/bastien-publish-fleet-ssot.json'), {});
  const mesh = fleet.liveMesh2026_09_24 || {};
  for (const group of ['remotes', 'routers', 'sensors']) {
    for (const item of (Array.isArray(mesh[group]) ? mesh[group] : [])) {
      addCouple(item.mfr, item.pid, item.driver);
    }
  }
  const house = readJsonSafe(path.join(root, 'config/architecture/bastien-house-ssot.json'), {});
  for (const item of (Array.isArray(house.devicesInventory) ? house.devicesInventory : [])) {
    if (item.status === 'live' || item.status === 'verified-candidate') {
      addCouple(item.mfr, item.pid, item.driver);
    }
  }
  return targets;
}

function resolveUpstreamSource(opts = {}) {
  const root = opts.root || ROOT;
  const prefer = Array.isArray(opts.prefer) && opts.prefer.length ? opts.prefer : ['master', 'stable-v5'];
  const keepSet = getKeepSet(root);
  const targets = [];

  for (const c of (opts.couples || [])) {
    const parsed = parseCoupleSpec(c);
    if (parsed) targets.push({ couple: parsed, driver: null });
  }
  for (const d of (opts.drivers || [])) {
    const clean = String(d || '').trim();
    if (clean) targets.push({ couple: null, driver: clean });
  }
  if (opts.auto) {
    targets.push(...collectAutoTargets(root));
  }

  // Build indices lazily only when at least one target is NOT covered locally
  const indices = new Map();
  const ensureIndices = () => {
    if (indices.size > 0) return;
    for (const branch of prefer) {
      const ref = resolveAvailableRef(branch, root);
      if (ref) indices.set(branch, loadUpstreamIndex(ref, branch, root));
    }
  };

  const actions = [];
  for (const t of targets) {
    const local = checkLocalCoverage(root, t);
    if (local.covered) {
      actions.push({ ...t, status: 'local_ok', local, winner: null, candidates: [] });
      continue;
    }

    ensureIndices();
    const rawCandidates = [];

    if (t.couple) {
      for (const idx of indices.values()) {
        rawCandidates.push(...findCoupleInIndex(idx, t.couple, root));
      }
    } else if (t.driver) {
      for (const idx of indices.values()) {
        if (idx.driverIds.includes(t.driver)) {
          rawCandidates.push({
            driver: t.driver,
            sourceRef: idx.ref,
            sourceBranch: idx.branchLabel,
            matchKind: 'exact',
            pinnedInUpstream: false,
            sacredInUpstream: false,
          });
        }
      }
    }

    // Mark drivers confirmed in both master and stable-v5
    const branchesByDriver = new Map();
    for (const c of rawCandidates) {
      if (!branchesByDriver.has(c.driver)) branchesByDriver.set(c.driver, new Set());
      branchesByDriver.get(c.driver).add(c.sourceBranch);
    }

    const scored = rawCandidates.map((c) => {
      const presentInBoth = (branchesByDriver.get(c.driver)?.size || 0) >= 2;
      const enriched = { ...c, presentInBoth };
      const { score, reasons } = scoreCandidate(enriched, { keepSet, preferredRef: prefer[0] });
      return { ...enriched, score, reasons };
    }).sort((a, b) => b.score - a.score);

    if (scored.length === 0) {
      actions.push({ ...t, status: 'not_found_upstream', local, winner: null, candidates: [] });
    } else {
      actions.push({ ...t, status: 'resolved', local, winner: scored[0], candidates: scored.slice(0, 5) });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    prefer,
    availableUpstreamRefs: [...indices.values()].map((i) => ({ branch: i.branchLabel, ref: i.ref, drivers: i.driverIds.length })),
    summary: {
      total: actions.length,
      localOk: actions.filter((a) => a.status === 'local_ok').length,
      resolved: actions.filter((a) => a.status === 'resolved').length,
      notFound: actions.filter((a) => a.status === 'not_found_upstream').length,
    },
    actions,
  };
}

function parseArgs(argv) {
  const opts = { couples: [], drivers: [], prefer: ['master', 'stable-v5'], apply: false, addToFleet: false, auto: false, diagFiles: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--couple' && argv[i + 1]) opts.couples.push(...argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--driver' && argv[i + 1]) opts.drivers.push(...argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--prefer' && argv[i + 1]) opts.prefer = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--prefer-stable') opts.prefer = ['stable-v5', 'master'];
    else if (a === '--from-diag' && argv[i + 1]) opts.diagFiles.push(argv[++i]);
    else if (a === '--apply') opts.apply = true;
    else if (a === '--add-to-fleet') opts.addToFleet = true;
    else if (a === '--auto') opts.auto = true;
  }
  for (const f of opts.diagFiles) {
    if (fs.existsSync(f)) {
      const extracted = extractCouplesFromText(fs.readFileSync(f, 'utf8'));
      for (const c of extracted) opts.couples.push(`${c.mfr}|${c.pid}`);
    }
  }
  return opts;
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  const plan = resolveUpstreamSource(opts);
  let touched = [];
  if (opts.apply && plan.summary.resolved > 0) {
    touched = applyResolution(plan, { root: ROOT, addToFleet: opts.addToFleet });
  }
  const report = { ...plan, applied: opts.apply, addToFleet: opts.addToFleet, touched };
  const reportPath = path.join(ROOT, 'reports/bastien-upstream-source-latest.json');
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ summary: report.summary, applied: report.applied, touchedCount: touched.length, touched }, null, 2));
}

module.exports = {
  FORBIDDEN_PATHS,
  GENERIC_DRIVERS,
  isSafeSourcePath,
  parseCoupleSpec,
  extractCouplesFromText,
  checkLocalCoverage,
  scoreCandidate,
  findMissingRelativeLibs,
  resolveUpstreamSource,
  applyResolution,
  parseArgs,
};
#!/usr/bin/env node
/**
 * sanitize-manifest.cjs — post-build manifest sanitizer
 * ---------------------------------------------------------------
 * The `homey app build` process regenerates .homeybuild/app.json from
 * .homeycompose/, and in doing so re-injects empty `manufacturerName: []`
 * arrays on certain zigbee drivers (~25-44 of them). An empty array
 * triggers an AggregateError during Athom's Zigbee init on the build
 * server → processing_failed.
 *
 * This script runs as an npm `postbuild` step to strip those arrays
 * deterministically, so the manifest is always clean before publish.
 * It also reports any other suspicious manifest issues.
 *
 * Idempotent: safe to run multiple times.
 * ---------------------------------------------------------------
 */
'use strict';

const fs = require('fs');
const path = require('path');

const APP_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_MANIFEST_PATH = path.join(APP_ROOT, '.homeybuild', 'app.json');
const MANIFEST_PATHS = process.argv
  .slice(2)
  .filter(arg => arg && !arg.startsWith('--'))
  .map(arg => path.resolve(APP_ROOT, arg));

function log(...args) { console.log('[sanitize-manifest]', ...args); }
function warn(...args) { console.warn('[sanitize-manifest] WARN:', ...args); }

function getDrivers(manifest) {
  if (Array.isArray(manifest.drivers)) return manifest.drivers;
  if (manifest.drivers && typeof manifest.drivers === 'object') return Object.values(manifest.drivers);
  return [];
}

function stripGeneratedButtonOptions(manifest) {
  // WHY(P2626): official compose form and the published package must keep
  // button.* getable/setable/maintenanceAction from compose. Those flags
  // make device-view buttons (button_wireless_3 TS0043: maintenanceAction
  // false) and P2492 maintenance tiles. Stripping them made the p2626
  // lock fail after the official regen. The older processing_failed
  // correlation was sdk=undefined (missing icon), not these flags.
  if (!manifest) {return 0;}
  return 0;
}

function dedupeFlowArgs(manifest) {
  let stripped = 0;
  const flow = manifest.flow || {};
  for (const type of ['triggers', 'conditions', 'actions']) {
    const cards = flow[type];
    if (!Array.isArray(cards)) continue;

    for (const card of cards) {
      if (!card || !Array.isArray(card.args)) continue;
      const seen = new Set();
      const args = [];
      for (const arg of card.args) {
        const name = arg && arg.name;
        if (name && seen.has(name)) {
          stripped++;
          continue;
        }
        if (name) seen.add(name);
        args.push(arg);
      }
      card.args = args;
    }
  }
  return stripped;
}

// P3025: same rule as homey-lib App._checkTitleFormatted — the first device arg filtered by
// driver_id/driverId is implicit and must NOT appear; every other arg (+droptoken) may.
function deviceTitleFormattedValid(card) {
  const args = Array.isArray(card.args) ? card.args : [];
  const first = args.find(a => {
    if (!a || a.type !== 'device') return false;
    const f = new URLSearchParams(a.filter || '');
    return f.has('driver_id') || f.has('driverId');
  });
  const names = args.filter(a => a !== first).map(a => a && a.name);
  if (card.droptoken) names.push('droptoken');
  // [[device]] with no referable arg cannot render: keep the legacy strip.
  if (names.length === 0) return false;
  const tf = card.titleFormatted;
  const values = typeof tf === 'string' ? [tf] : Object.values(tf || {});
  for (const v of values) {
    const m = String(v).match(/\[\[(.*?)\]\]/gm);
    if (!m) return false;
    const seen = new Set();
    for (const tok of m) {
      const n = tok.slice(2, -2);
      if (!names.includes(n) || seen.has(n)) return false;
      seen.add(n);
    }
  }
  return true;
}

function stripDeviceTitleFormatted(manifest) {
  let stripped = 0;
  const flow = manifest.flow || {};
  for (const type of ['triggers', 'conditions', 'actions']) {
    const cards = flow[type];
    if (!Array.isArray(cards)) continue;

    for (const card of cards) {
      if (!card || !card.titleFormatted) continue;
      if (!JSON.stringify(card.titleFormatted).includes('[[device]]')) continue;
      // WHY(P3025): v9.0.1596 bump stripped VALID [[device]] titleFormatted (unfiltered device
      // arg, required by homey-lib — P3019b) from the tracked app.json. Strip only what
      // homey-lib would reject (implicit driver_id device arg); fallback: old rule if the
      // exact check throws.
      let invalid = true;
      try { invalid = !deviceTitleFormattedValid(card); } catch (_) { invalid = true; }
      if (!invalid) continue;
      delete card.titleFormatted;
      stripped++;
    }
  }
  return stripped;
}

const FLOW_ID_RE = /^[a-z0-9_]+$/;
const FLOW_ID_MAX = 50;

function normalizeFlowCardIds(manifest) {
  const crypto = require('crypto');
  let renamed = 0;
  const flow = manifest.flow || {};
  const seenPerType = { triggers: new Set(), conditions: new Set(), actions: new Set() };
  for (const type of ['triggers', 'conditions', 'actions']) {
    const cards = flow[type];
    if (!Array.isArray(cards)) continue;
    const seen = seenPerType[type];
    for (const card of cards) {
      if (!card || typeof card.id !== 'string') continue;
      // WHY(P2640 / CI FLOW_CARD_DUPLICATE_ID): hashed stubs (…_d_59d9b) and
      // long ids that sanitize to the same hash both pass length≤50 — must
      // rename the second hit, not silently keep a duplicate id.
      const validShape = FLOW_ID_RE.test(card.id) && card.id.length <= FLOW_ID_MAX;
      if (validShape && !seen.has(card.id)) {
        seen.add(card.id);
        continue;
      }
      let base = card.id.toLowerCase().replace(/[^a-z0-9_]/g, '_');
      if (base.length > FLOW_ID_MAX) {
        const h = crypto.createHash('sha1').update(card.id).digest('hex').slice(0, 5);
        base = base.slice(0, FLOW_ID_MAX - 6) + '_' + h;
      }
      let candidate = base;
      let n = 2;
      while (seen.has(candidate)) {
        candidate = base.slice(0, FLOW_ID_MAX - 3) + '_' + (n++);
      }
      seen.add(candidate);
      if (candidate !== card.id) {
        card.id = candidate;
        renamed++;
      }
    }
  }
  return renamed;
}

function sanitizeManifestFile(manifestPath, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const dryRun = opts.dryRun === true || process.env.DRY_RUN === 'true';
  const onChanges = typeof opts.onChanges === 'function' ? opts.onChanges : null;
  const label = path.relative(APP_ROOT, manifestPath).replace(/\\/g, '/') || manifestPath;
  if (!fs.existsSync(manifestPath)) {
    log(`No ${label} found — nothing to sanitize.`);
    return 0;
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    warn(`Could not parse ${label}:`, e.message);
    return 1;
  }

  let changes = 0;

  // 1) Report empty manufacturerName arrays (informational, NOT stripped).
  // NOTE: deleting the manufacturerName property breaks `homey app validate
  // --level publish` (the schema requires manufacturerName when zigbee is
  // present). The empty array is accepted by the validator; only the Athom
  // build server's processing_failed error has been linked to it — and the
  // A/B test proved that error is external. So we REPORT but do NOT strip.
  let emptyMfr = 0;
  for (const d of getDrivers(manifest)) {
    if (d.zigbee && Array.isArray(d.zigbee.manufacturerName) && d.zigbee.manufacturerName.length === 0) {
      emptyMfr++;
    }
  }
  if (emptyMfr > 0) log(`${label}: found ${emptyMfr} empty manufacturerName[] array(s) — reported only.`);

  // 2) Normalize sdkVersion → sdk if the build emitted the legacy field name.
  //    Athom SDK3 manifest spec uses `sdk` (number), not `sdkVersion`.
  if (manifest.sdkVersion !== undefined && manifest.sdk === undefined) {
    manifest.sdk = manifest.sdkVersion;
    delete manifest.sdkVersion;
    changes++;
    log(`${label}: normalized sdkVersion → sdk.`);
  }

  // 3) Drop Homey-generated button option flags from compiled manifests.
  //    The Homey CLI can re-inject setable/getable/maintenanceAction on
  //    button.* capabilities during build/validate. Those flags are noisy
  //    in the compiled app.json and correlate with Athom processing_failed
  //    builds where the dashboard shows sdk=undefined.
  const buttonStripped = stripGeneratedButtonOptions(manifest);
  if (buttonStripped > 0) {
    changes += buttonStripped;
    log(`${label}: stripped ${buttonStripped} generated button.* option flag(s).`);
  }

  // 4) De-duplicate generated Flow args by name. Homey Compose can inject
  //    a second device arg after validation when titleFormatted references
  //    [[device]]. Keeping one arg preserves validation and Flow runtime.
  const duplicateArgs = dedupeFlowArgs(manifest);
  if (duplicateArgs > 0) {
    changes += duplicateArgs;
    log(`${label}: stripped ${duplicateArgs} duplicate generated Flow arg(s).`);
  }

  // 5) Strip device-token titleFormatted strings from compiled Flow cards.
  //    Athom's publish validator rejects [[device]] in titleFormatted for
  //    some generated driver conditions, even when local validation passes.
  //    P3025: never on the tracked root app.json (must stay == .homeycompose, lossless);
  //    build/publish manifests (.homeybuild, temp) still get it. Opt-in override:
  //    SANITIZE_ROOT_TITLEFORMATTED=1.
  const isRootForTf = path.resolve(manifestPath) === path.join(APP_ROOT, 'app.json');
  const deviceTitleFormatted = (isRootForTf && process.env.SANITIZE_ROOT_TITLEFORMATTED !== '1')
    ? 0
    : stripDeviceTitleFormatted(manifest);
  if (deviceTitleFormatted > 0) {
    changes += deviceTitleFormatted;
    log(`${label}: stripped ${deviceTitleFormatted} device titleFormatted Flow card(s).`);
  }

  // 5b) Normalize invalid Flow card IDs. Homey requires ^[a-z0-9_]+$ and
  //    max 50 chars; the legacy generators emit driver-prefixed ids up to 80
  //    chars and occasional camelCase. Rename deterministically (same input
  //    id → same output) so repeated CI runs are idempotent.
  const flowIdsNormalized = normalizeFlowCardIds(manifest);
  if (flowIdsNormalized > 0) {
    changes += flowIdsNormalized;
    log(`${label}: normalized ${flowIdsNormalized} invalid Flow card id(s).`);
  }

  // P3712: documentation-only PID conflict notes remain in drivers/*/driver.compose.json.
  // Omit duplicate copies from the compiled manifest to keep the stable manifest within budget.
  let pidNotes = 0;
  for (const d of getDrivers(manifest)) {
    if (!d || !Array.isArray(d._pidConflictNotes)) { continue; }
    if (!d._pidConflictNotes.every(n => typeof n === 'string' && n.startsWith('// PID-CONFLICT-NOTE'))) { continue; }
    const composePath = path.join(APP_ROOT, 'drivers', String(d.id || ''), 'driver.compose.json');
    let source = null;
    try { source = JSON.parse(fs.readFileSync(composePath, 'utf8'))._pidConflictNotes; } catch (_) { /* keep note if source is unavailable */ }
    if (JSON.stringify(source) === JSON.stringify(d._pidConflictNotes)) {
      delete d._pidConflictNotes;
      pidNotes++;
    }
  }
  if (pidNotes > 0) {
    changes += pidNotes;
    log(label + ': omitted ' + pidNotes + ' documentation-only _pidConflictNotes (kept in driver compose).');
  }

  // 6) Drop the generator comment from build/publish manifests only
  //    (keep the tracked root app.json stable).
  const isTrackedRootManifest = path.resolve(manifestPath) === path.join(APP_ROOT, 'app.json');
  if (!isTrackedRootManifest && manifest._comment !== undefined) {
    delete manifest._comment;
    changes++;
    log(`${label}: removed _comment field.`);
  }

  if (changes > 0) {
    if (onChanges) onChanges(changes);
    if (dryRun) {
      log(`${label}: dry-run would write ${changes} change(s).`);
    } else {
      // Write COMPACT (no pretty-print). A prettified manifest is ~43% larger
      // (6.2MB vs 3.3MB here) and pushes app.json over Athom's ~4MB limit,
      // which surfaces as processing_failed on the build server. app.json is
      // generated (see _comment) — edit .homeycompose/driver.compose.json.
      fs.writeFileSync(manifestPath, JSON.stringify(manifest) + '\n');
      log(`${label}: wrote ${changes} change(s).`);
    }
  } else {
    log(`${label}: manifest already clean — no changes.`);
  }

  // 7) Report suspicious drivers (informational, non-blocking).
  const suspicious = getDrivers(manifest).filter(
    d => d.zigbee && (!d.zigbee.manufacturerName || (Array.isArray(d.zigbee.manufacturerName) && d.zigbee.manufacturerName.length === 0))
  );
  if (suspicious.length > 0) {
    log(`${label}: ${suspicious.length} zigbee driver(s) have no manufacturerName (acceptable for wifi/hybrid fallback, but worth reviewing).`);
  }
  return 0;
}

if (require.main === module) {
  const targets = MANIFEST_PATHS.length > 0 ? MANIFEST_PATHS : [DEFAULT_MANIFEST_PATH];
  let failures = 0;
  for (const manifestPath of targets) failures += sanitizeManifestFile(manifestPath);
  process.exit(failures > 0 ? 1 : 0);
}

module.exports = { sanitizeManifestFile, stripGeneratedButtonOptions, dedupeFlowArgs, stripDeviceTitleFormatted, deviceTitleFormattedValid, normalizeFlowCardIds };

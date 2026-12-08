'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { sanitizeManifestFile } = require('./maintenance/sanitize-manifest.cjs');
const {
  compactManifestFile,
  isSyntheticManufacturer,
} = require('./maintenance/compact-zigbee-identifiers.cjs');

const srcDir = path.join(__dirname, '..', '.homeybuild');
const { stagingDir } = require('./ci/publish-dir.cjs');
const diagnosticCatalogue = String(process.env.PUBLISH_DIAGNOSTIC_CATALOGUE || '') === '1';
const destDir = stagingDir();

// Windows reserved device names — these CANNOT be packed into a tar
// archive: tar-stream hangs and Athom returns "processing_failed".
// fs.unlinkSync / fs.renameSync fail on them with EPERM; only the
// \\?\ extended-length prefix (handled in kill-stray-nulls.cjs) works.
const RESERVED_BASENAMES = new Set([
  'NUL', 'CON', 'PRN', 'AUX',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

function isReservedName(filename) {
  if (!filename) return false;
  const base = String(filename).split('.')[0].toUpperCase();
  return RESERVED_BASENAMES.has(base);
}

function dirStats(dir) {
  let bytes = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else {
        const stat = fs.statSync(full);
        bytes += stat.size;
        files++;
      }
    }
  }
  return { bytes, files };
}

function removeIfExists(file, reason) {
  if (!fs.existsSync(file)) return 0;
  const stat = fs.statSync(file);
  fs.rmSync(file, { force: true });
  console.log(`Publish trim: removed ${path.relative(destDir, file)} (${(stat.size / 1024 / 1024).toFixed(2)} MB) — ${reason}`);
  return stat.size;
}

function trimPublishOnlyFiles() {
  let removed = 0;
  if (process.env.HOMEY_INCLUDE_MFS_DB !== '1') {
    removed += removeIfExists(
      path.join(destDir, 'data', 'mfs_db.json'),
      'offline enrichment cache; static driver fingerprints are already embedded',
    );
  }
  removed += removeIfExists(
    path.join(destDir, 'data', '_used_mfrs.json'),
    'diagnostic manufacturer inventory, not loaded at runtime',
  );
  // Prune dev/backup files that bloat the publish payload
  const BACKUP_REGEX = /\.(bak|backup|tmp|old|orig|swp|swo|rej)(?:\.|$)/i;
  const DEV_FILES = [
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'package-lock.json',
    'yarn.lock',
    'tools/ci/delete-johan-comments.sh',
    'tools/ci/delete-own-upstream-comments.js',
    'tools/ci/delete-johan-comments.js',
    'tools/ci/collect-johan-comments-to-delete.js',
    '.github/state/johan-comments-to-delete.csv',
    '.github/state/johan-comments-to-delete.json',
    '.github/state/johan-comments-deletion-report.json',
  ];
  for (const rel of DEV_FILES) {
    removed += removeIfExists(path.join(destDir, rel), 'dev artifact');
  }
  // Prune large dev diagnostic dumps that bloat publish
  const DEV_DIRS = [
    'tools/ci/diagnostics',
    'tools/ci/.cache',
    'tools/ci/__pycache__',
    'tools/shadow-mode/tickets',
    'tools/shadow-mode/.cache',
    'data/intel-harvest',
    'data/community-sync',
    'data/temp_desktop_cleanup',
    'data/archive',
    'data/forum-cache',
    'data/diagnostics',
    'data/backups',
    // WHY: accidental root backups/ (app.json.backup*) inflate Athom payload → processing_failed
    'backups',
  ];
  for (const rel of DEV_DIRS) {
    const p = path.join(destDir, rel);
    if (fs.existsSync(p)) {
      try {
        const { statSync } = require('fs');
        // Walk and sum size
        const stack = [p];
        let bytes = 0;
        while (stack.length > 0) {
          const cur = stack.pop();
          try {
            const entries = fs.readdirSync(cur, { withFileTypes: true });
            for (const e of entries) {
              const full = path.join(cur, e.name);
              if (e.isDirectory()) stack.push(full);
              else { try { bytes += statSync(full).size; } catch {} }
            }
          } catch {}
        }
        if (bytes > 0) {
          fs.rmSync(p, { recursive: true, force: true });
          removed += bytes;
          console.log(`Publish trim: removed ${rel} (${(bytes / 1024 / 1024).toFixed(2)} MB) — dev diagnostic dir`);
        }
      } catch {}
    }
  }
  // Walk the publish dir and remove any *.bak / *.backup / *.tmp / *.old / *.orig files
  const walkAndPrune = (dir) => {
    let stack = [dir];
    while (stack.length > 0) {
      const current = stack.pop();
      let entries;
      try { entries = fs.readdirSync(current, { withFileTypes: true }); }
      catch { continue; }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          // Don't recurse into node_modules (huge, not relevant)
          if (entry.name === 'node_modules' || entry.name === '.git') continue;
          stack.push(full);
          continue;
        }
        if (!entry.isFile()) continue;
        if (BACKUP_REGEX.test(entry.name) || /^backup-/.test(entry.name) || /\.dedup-backup/.test(entry.name)) {
          try {
            const stat = fs.statSync(full);
            fs.rmSync(full, { force: true });
            removed += stat.size;
            console.log(`Publish trim: removed ${path.relative(destDir, full)} (${(stat.size / 1024 / 1024).toFixed(2)} MB) — backup/temp file`);
          } catch {}
        }
      }
    }
  };
  walkAndPrune(destDir);
  if (removed > 0) {
    console.log(`Publish trim total: ${(removed / 1024 / 1024).toFixed(2)} MB`);
  }
}

function readJson(file) {
  return JSON.parse(Buffer.from(fs.readFileSync(file)).toString('utf8'));
}

// Best-effort sanitization of the source tree before copy. Runs the
// dedicated kill-stray-nulls helper which uses \\?\ to delete reserved
// files that vanilla fs cannot remove.
function sanitizeSourceTree() {
  try {
    const { killStrayNulls } = require(path.join(__dirname, 'maintenance', 'kill-stray-nulls.cjs'));
    const root = path.join(__dirname, '..');
    const res = killStrayNulls(root, { force: true, verbose: false, dirs: ['.homeybuild'] });
    if (res.failed.length > 0) {
      console.error('FATAL: reserved-name files remain in .homeybuild and could not be auto-removed:');
      res.failed.forEach(p => console.error('  - ' + p));
      console.error('Run manually:  node scripts/maintenance/kill-stray-nulls.cjs --force --dir .homeybuild');
      process.exit(2);
    }
    if (res.deleted > 0) {
      console.log(`Sanitized ${res.deleted} reserved-name file(s) from .homeybuild before copy.`);
    }
  } catch (e) {
    // kill-stray-nulls.cjs is a guard, not a hard dependency. If it is
    // missing we still rely on the filter below to skip reserved names.
    console.warn('Warning: kill-stray-nulls helper unavailable, relying on copy filter only:', e.message);
  }

  // P58.8: Strip Homey CLI backup files (.bak.N, .tmp, .old, .bak) from
  // .homeybuild BEFORE the copy, so the size-gate sees the trimmed build.
  // These are leftovers from the build process and add ~19 MB across 6 files.
  // HOMEY_INCLUDE_MFS_DB=1 keeps them (debug use case).
  if (process.env.HOMEY_INCLUDE_MFS_DB !== '1') {
    const BACKUP_FILE_REGEX = /\.(bak|backup|tmp|old|orig|swp|swo|rej)(\.[0-9]+)?$/i;
    let removedBak = 0;
    let removedBytes = 0;
    const stack = [path.join(__dirname, '..', '.homeybuild')];
    while (stack.length) {
      const cur = stack.pop();
      let entries;
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        const full = path.join(cur, e.name);
        if (e.isDirectory()) {
          if (e.name === 'node_modules' || e.name === '.git') continue;
          stack.push(full);
        } else if (e.isFile() && BACKUP_FILE_REGEX.test(e.name)) {
          try {
            const stat = fs.statSync(full);
            fs.rmSync(full, { force: true });
            removedBak++;
            removedBytes += stat.size;
          } catch { /* skip */ }
        }
      }
    }
    if (removedBak > 0) {
      console.log(`Sanitized ${removedBak} backup file(s) from .homeybuild (saved ${(removedBytes / 1024 / 1024).toFixed(2)} MB).`);
    }
  }

  // P58.8: Also trim the same DEV files + mfs_db.json that the destDir
  // trim removes. Without this, the source size-gate trips on the build
  // dir (46+ MB) even though the prepared dir is fine.
  const srcDir = path.join(__dirname, '..', '.homeybuild');
  const trimFromSource = (relPath, reason) => {
    if (process.env.HOMEY_INCLUDE_MFS_DB === '1' && relPath.includes('mfs_db.json')) return 0;
    const full = path.join(srcDir, relPath);
    if (!fs.existsSync(full)) return 0;
    const stat = fs.statSync(full);
    fs.rmSync(full, { force: true });
    console.log(`Source trim: removed ${relPath} (${(stat.size / 1024 / 1024).toFixed(2)} MB) — ${reason}`);
    return stat.size;
  };
  trimFromSource('data/mfs_db.json', 'offline enrichment cache (HOMEY_INCLUDE_MFS_DB=1 to keep)');
  trimFromSource('data/_used_mfrs.json', 'diagnostic manufacturer inventory');
  // Same DEV_FILES as the destDir trim
  for (const f of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package-lock.json', 'yarn.lock']) {
    trimFromSource(f, 'dev artifact');
  }
  // Same DEV_DIRS as the destDir trim
  const devDirs = [
    'tools/ci/diagnostics', 'tools/ci/.cache', 'tools/ci/__pycache__',
    'tools/shadow-mode/tickets', 'tools/shadow-mode/.cache',
    'data/intel-harvest', 'data/community-sync', 'data/temp_desktop_cleanup',
    'data/archive', 'data/forum-cache', 'data/diagnostics', 'data/backups',
    // WHY: root backups/ (app.json.backup*) inflate Athom payload → processing_failed
    'backups',
  ];
  for (const rel of devDirs) {
    const p = path.join(srcDir, rel);
    if (fs.existsSync(p)) {
      try {
        let bytes = 0;
        const stack = [p];
        while (stack.length) {
          const cur = stack.pop();
          try {
            for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
              const full = path.join(cur, e.name);
              if (e.isDirectory()) stack.push(full);
              else { try { bytes += fs.statSync(full).size; } catch {} }
            }
          } catch {}
        }
        if (bytes > 0) {
          fs.rmSync(p, { recursive: true, force: true });
          console.log(`Source trim: removed ${rel} (${(bytes / 1024 / 1024).toFixed(2)} MB) — dev diagnostic dir`);
        }
      } catch {}
    }
  }
}

function validateSacredKeepPins() {
  // WHY(P2495 / P2494 / P2490): refuse prepare when sacred-keep pins are mfr-only
  // or invent-shaped — compact would silently drop real (mfr,pid) couples.
  const keepPath = path.join(__dirname, '..', 'config', 'architecture', 'publish-sacred-keep-couples.json');
  const coupleSsotPath = path.join(__dirname, '..', 'config', 'architecture', 'sacred-couple-ssot.json');
  if (!fs.existsSync(keepPath)) {
    console.error('FATAL: missing config/architecture/publish-sacred-keep-couples.json');
    process.exit(1);
  }
  let keep;
  try {
    keep = JSON.parse(fs.readFileSync(keepPath, 'utf8'));
  } catch (e) {
    console.error(`FATAL: cannot parse sacred-keep list: ${e.message}`);
    process.exit(1);
  }
  const { isValidSacredCouple, normalizeSacredCouple } = require('../tools/ci/sacred-couple-pair');
  const rows = keep.couples || [];
  if (rows.length < 1) {
    console.error('FATAL: sacred-keep couples list empty');
    process.exit(1);
  }
  let bad = 0;
  for (const c of rows) {
    const pid = c && (c.pid || c.productId || c.modelId);
    if (!c || !c.mfr || !pid || !c.driverId) {
      console.error(`FATAL: sacred-keep row missing mfr/pid/driverId: ${JSON.stringify(c)}`);
      bad++;
      continue;
    }
    if (!isValidSacredCouple(c.mfr, pid) && !normalizeSacredCouple(c.mfr, pid)) {
      console.warn(`WARN(P2495): unusual sacred-keep couple ${c.mfr}+${pid} (${c.driverId})`);
    }
  }
  if (bad) process.exit(1);
  const must = [
    // WHY(P2490): Athom compact dropped icka1clh while keeping fodv6bkr — pin BOTH families
    ['_TZE200_icka1clh', 'TS0601', 'curtain_motor'],
    ['_TZE204_icka1clh', 'TS0601', 'curtain_motor'],
    ['_TZE284_fodv6bkr', 'TS0601', 'curtain_motor'],
    ['_TZE200_fodv6bkr', 'TS0601', 'curtain_motor'],
    ['_TZE200_zah67ekd', 'TS0601', 'curtain_motor'],
    // Peter Smartbutton — battery keep through compact
    ['_TZ3000_mrpevh8p', 'TS0041', 'button_wireless_1'],
    // VicHY radar — never lose couple to curtain misroute
    ['_TZE204_clrdrnya', 'TS0601', 'presence_sensor_radar'],
  ];
  for (const [mfr, pid, driverId] of must) {
    const hit = rows.some((c) => (
      String(c.mfr).toLowerCase() === mfr.toLowerCase()
      && String(c.pid || c.productId || c.modelId) === pid
      && c.driverId === driverId
    ));
    if (!hit) {
      console.error(`FATAL(P2495/P2490): missing sacred-keep pin ${mfr}+${pid}→${driverId}`);
      process.exit(1);
    }
  }
  if (fs.existsSync(coupleSsotPath)) {
    console.log('P2495: sacred-keep preflight OK (couple-native pins + sacred-couple-ssot present)');
  } else {
    console.warn('WARN(P2495): sacred-couple-ssot.json missing — continue with pin list only');
  }
}

validateSacredKeepPins();

console.log(`Copying built files from ${srcDir} to ${destDir}...`);

if (!fs.existsSync(srcDir)) {
  console.error(`Error: Source directory ${srcDir} does not exist. Run npm run build first.`);
  process.exit(1);
}

// 1) Sanitize: delete any reserved-name files from .homeybuild.
sanitizeSourceTree();

// 2) Copy with a filter that REJECTS reserved-name entries — a belt-
//    and-suspenders guard in case sanitization missed something (e.g.
//    a NUL created between sanitize and copy, or a non-Windows run that
//    still ends up packaging a reserved name for a Windows-built tar).
let skippedReserved = 0;
let skippedBackup = 0;
const BACKUP_FILE_REGEX = /\.(bak|backup|tmp|old|orig|swp|swo|rej)(\.[0-9]+)?$/i;
const filter = (src, dest) => {
  const name = path.basename(src);
  const { keepStagedEntry } = require('./ci/publish-stage-filter.cjs');
  if (!keepStagedEntry(src, srcDir)) {
    console.log(`Publish trim: excluded ${path.basename(src)} from the staged payload`);
    return false;
  }
  if (isReservedName(name)) {
    skippedReserved++;
    console.error(`REJECTED reserved-name entry from pack: ${src}`);
    return false;
  }
  // P58.7: skip Homey CLI backup files (mfs_db.json.bak.<timestamp>) — they
  // are leftovers from prior builds and add ~19 MB to the publish dir.
  // HOMEY_INCLUDE_MFS_DB=1 keeps them (debug use case).
  if (BACKUP_FILE_REGEX.test(name) && process.env.HOMEY_INCLUDE_MFS_DB !== '1') {
    skippedBackup++;
    return false;
  }
  return true;
};

try {
  // Empty or create destination directory
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  require('./ci/upload-manifest-ceiling.cjs').clearReadyMarker(destDir);
  console.log(`Cleared destination directory: ${destDir}`);

  // Copy everything except reserved-name entries
  fs.cpSync(srcDir, destDir, { recursive: true, filter });
  console.log('Successfully copied all files.');

  // WHY(P2286): Homey CLI ignore `.*` strips .homeychangelog.json from .homeybuild.
  // Force-copy from repo so Athom createBuild gets real release notes.
  {
    const repoChangelog = path.join(__dirname, '..', '.homeychangelog.json');
    const destChangelog = path.join(destDir, '.homeychangelog.json');
    if (!fs.existsSync(repoChangelog)) {
      console.error('FATAL: repo .homeychangelog.json missing — refuse publish without changelog.');
      process.exit(1);
    }
    fs.copyFileSync(repoChangelog, destChangelog);
    console.log('Publish: injected .homeychangelog.json from repo (Homey .* ignore bypass).');
  }

  {
    const repoPackage = path.join(__dirname, '..', 'package.json');
    const destPackage = path.join(destDir, 'package.json');
    if (fs.existsSync(repoPackage)) {
      fs.copyFileSync(repoPackage, destPackage);
      console.log('Publish: injected package.json from repo.');
    }
  }

  if (skippedReserved > 0) {
    console.error(`FATAL: ${skippedReserved} reserved-name file(s) were rejected during copy.`);
    console.error('The source tree is contaminated. Run: node scripts/maintenance/kill-stray-nulls.cjs --force');
    process.exit(2);
  }
  if (skippedBackup > 0) {
    console.log(`Publish trim: skipped ${skippedBackup} backup/temp file(s) (HOMEY_INCLUDE_MFS_DB=1 to keep)`);
  }

  // 3) Validate mandatory manifest files exist in destination.
  const mustExist = ['app.json', 'package.json', '.homeychangelog.json'];
  for (const f of mustExist) {
    const p = path.join(destDir, f);
    if (!fs.existsSync(p)) {
      console.error(`FATAL: ${f} not found in destination directory after copy.`);
      console.error('The build is incomplete — Homey would reject it.');
      process.exit(1);
    }
  }
    console.log('Mandatory manifests present: app.json, package.json, .homeychangelog.json');

  // WHY(P2676 / Bastien diag cb3c0c87): refuse publish without runtime zigbee driver dep.
  // Contre quoi: MODULE_NOT_FOUND → app crash → zero lights/relays.
  {
    const pkgPath = path.join(destDir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const deps = { ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) };
    if (!deps['homey-zigbeedriver']) {
      console.error('FATAL(P2676): package.json missing dependency homey-zigbeedriver');
      process.exit(1);
    }
    const zigPath = path.join(destDir, 'node_modules', 'homey-zigbeedriver');
    if (!fs.existsSync(zigPath)) {
      console.error('FATAL(P2676): node_modules/homey-zigbeedriver missing in publish payload');
      console.error('Run: npm ci && npm run build && npm run prepare-publish');
      process.exit(1);
    }
    console.log('P2676 OK: homey-zigbeedriver present in package.json + node_modules');
  }

  // 4) Refuse stale build output before any upload. A previous local
  // .homeybuild can otherwise publish an older version than source app.json.
  try {
    const sourceApp = readJson(path.join(__dirname, '..', 'app.json'));
    const targetApp = readJson(path.join(destDir, 'app.json'));
    const targetPackage = readJson(path.join(destDir, 'package.json'));
    if (sourceApp.version !== targetApp.version || sourceApp.version !== targetPackage.version) {
      console.error(`FATAL: stale build version mismatch (source=${sourceApp.version}, build=${targetApp.version}, package=${targetPackage.version}).`);
      console.error('Run: npm run build && npm run prepare-publish');
      process.exit(1);
    }
    console.log(`Build version guard: source/build/package all v${sourceApp.version}`);
  } catch (e) {
    console.error('FATAL: could not verify build version consistency:', e.message);
    process.exit(1);
  }

  // 5) Validate app.json size (Athom rejects > 4MB — hard fail, not warning).
  //    Compact whitespace first — the raw file may be prettified.
  const destAppJson = path.join(destDir, 'app.json');
  try {
    const failures = sanitizeManifestFile(destAppJson);
    if (failures > 0) {
      console.error('FATAL: manifest sanitizer failed for publish app.json.');
      process.exit(1);
    }
  } catch (e) {
    console.error('FATAL: manifest sanitizer crashed:', e.message);
    process.exit(1);
  }
  try {
    const raw = JSON.parse(fs.readFileSync(destAppJson));
    const compact = JSON.stringify(raw);
    if (compact.length < fs.statSync(destAppJson).size) {
      fs.writeFileSync(destAppJson, compact);
      console.log(`Compacted app.json: ${(fs.statSync(destAppJson).size/1024/1024).toFixed(2)} MB (was whitespace)`);
    }
  } catch (e) {
    console.warn('Warning: could not compact app.json:', e.message);
  }
  {
    const preMB = fs.statSync(destAppJson).size / (1024 * 1024);
    console.log(`Target app.json size (pre Zigbee matrix compact): ${preMB.toFixed(2)} MB`);
    if (preMB > 4) {
      console.warn('WARN: app.json >4MB before Zigbee identifier compaction — continuing with matrix compact (5a).');
    }
  }

  // 5a) Compact publish-only Zigbee identifier matrices.
  // Athom's build server expands manufacturerName x productId. The source app
  // intentionally carries broad support matrices, but the publish payload must
  // stay small enough for the App Store processor.
  // WHY(P2485): size gate MUST run AFTER this step — early exit blocked publish when
  // prettify-stripped JSON was still ~4.00MB but matrix compact would shrink it.
  // P3036: keep the uncompacted manifest so the TS0601 top-up can put back couples the compaction dropped.
  // P3228/P3229: fold every continuation (driver-continuations.json) into its root BEFORE compaction, so the
  // budget sees the pre-split logical driver and neither a hold nor a release can drop a couple.
  // Held ones are dropped here; released ones are split back right before step 5a2.
  let p3229Splits = [];
  try {
    const { effectiveHoldIds, foldContinuations, resolveReleaseValue } = require('./publish-hold-release');
    const holdFile = path.join(__dirname, '..', 'config', 'publish-hold-drivers.json');
    const holdDoc = fs.existsSync(holdFile) ? readJson(holdFile) : null;
    const { ids } = holdDoc ? effectiveHoldIds(holdDoc, resolveReleaseValue(holdDoc)) : { ids: new Set() };
    const m = readJson(destAppJson);
    const r = foldContinuations(m, require('../lib/drivers/DriverContinuations').load(path.join(__dirname, '..')), ids);
    if (r.folded) { fs.writeFileSync(destAppJson, JSON.stringify(m)); p3229Splits = r.splits; console.log(`   P3229: folded ${r.folded} continuation(s) into their root (${r.splits.length} to split back)`); }
  } catch (e) { console.warn(`   P3229 fold skipped: ${e.message}`); }
  // P3201: uncompacted view for the sourced dedupe/restore pass (payload only, source untouched).
  let p3201Source = null;
  try { p3201Source = process.env.HOMEY_P3201_SOURCED_PASS === '0' ? null : readJson(destAppJson); } catch (_) { p3201Source = null; }
  // P3542: same uncompacted view for the reported-couples publish gate below:
  // "listed in source" must mean the manifest the payload was built from, not a
  // possibly-stale root app.json.
  let p3541SourceManifest = null;
  try { p3541SourceManifest = readJson(destAppJson); } catch (_) { p3541SourceManifest = null; }
  let p3036TopupSource = null;
  try { p3036TopupSource = Number(process.env.HOMEY_ZIGBEE_TOPUP_MAX_TOTAL) > 0 ? readJson(destAppJson) : null; } catch (_) { p3036TopupSource = null; }
  try {
    const compact = compactManifestFile(destAppJson, {
      maxTotalCombos: Number(process.env.HOMEY_ZIGBEE_MAX_TOTAL_COMBOS) || undefined,
      maxDriverCombos: Number(process.env.HOMEY_ZIGBEE_MAX_DRIVER_COMBOS) || undefined,
      pendingSplitIds: p3229Splits.map((s) => s.id),
    });
    if (compact.overTotalLimit) {
      console.error(`FATAL: publish manifest still has ${compact.afterTotal} Zigbee identifier combinations after compaction.`);
      console.error(`Limit: ${compact.maxTotalCombos}. Lower HOMEY_ZIGBEE_MAX_DRIVER_COMBOS or split broad drivers.`);
      process.exit(1);
    }
    if ((compact.sacredMissing || []).length > 0) {
      console.error('FATAL: sacred keep couples missing from publish manifest after compaction:');
      for (const m of compact.sacredMissing.slice(0, 20)) console.error(`  - ${m}`);
      console.error('See config/architecture/publish-sacred-keep-couples.json — raise driver budget or pin list.');
      process.exit(1);
    }
    // WHY(P3024b): a couple of the last Test package that no driver carries any more
    // would vanish from pairing; fail unless exempted with a reason in the baseline file.
    if ((compact.baselineUnresolved || []).length > 0) {
      console.error(`FATAL(P3024b): ${compact.baselineUnresolved.length} couple(s) of Test package ${compact.baselineVersion} are in no driver any more:`);
      for (const m of compact.baselineUnresolved.slice(0, 20)) console.error(`  - ${m}`);
      console.error('Restore them in a driver.compose.json or add an exemption (mfr, pid, driverId, reason) to test/fixtures/athom-last-test-package-couples.json.');
      process.exit(1);
    }
    // P3036: additive TS0601 top-up after the compaction (adds only, same driver set, measured ceiling).
    if (p3036TopupSource) {
      const { topUpFile, ceilingFromEnv } = require('./maintenance/ts0601-topup.cjs');
      const tu = topUpFile(p3036TopupSource, destAppJson, {
        maxTotal: ceilingFromEnv(),
        maxDriver: Number(process.env.HOMEY_ZIGBEE_TOPUP_MAX_DRIVER) || undefined,
        maxCaseForms: Number(process.env.HOMEY_ZIGBEE_MAX_CASE_FORMS) || 2,
      });
      p3036TopupSource = null;
      console.log(`[P3036] TS0601 top-up: +${tu.addedGroups} manufacturer group(s) (+${tu.addedCombos} combos, ${tu.addedObserved} seen in mfs_db), ${tu.beforeTotal} -> ${tu.afterTotal} / ceiling ${tu.maxTotal}; ${tu.stillMissing} group(s) still out (need more room or a TS0601-only driver).`);
      if (tu.driversAfter !== tu.driversBefore || tu.afterTotal > tu.maxTotal) {
        console.error('FATAL(P3036): TS0601 top-up changed the driver set or passed its ceiling.');
        process.exit(1);
      }
    }
    // P3201: drop case/invisible duplicates and parasite rows, re-add source-backed couples, ratchet gate.
    if (p3201Source) {
      const sp = require('./maintenance/publish-sourced-restore.cjs');
      const topupOn = Number(process.env.HOMEY_ZIGBEE_TOPUP_MAX_TOTAL) > 0;
      const maxTotal = topupOn ? require('./maintenance/ts0601-topup.cjs').ceilingFromEnv() : compact.maxTotalCombos;
      const maxDriver = (topupOn && Number(process.env.HOMEY_ZIGBEE_TOPUP_MAX_DRIVER)) || Number(process.env.HOMEY_ZIGBEE_MAX_DRIVER_COMBOS) || 2000;
      const r = sp.sourcedPassFile(p3201Source, destAppJson, { repoRoot: path.join(__dirname, '..'), maxTotal, maxDriver, branch: process.env.P3201_BRANCH || process.env.GITHUB_REF_NAME, pendingSplitIds: p3229Splits.map((s) => s.id) });
      p3201Source = null;
      if (r.sacredDeferred && r.sacredDeferred.length) { console.log(`[P3351] ${r.sacredDeferred.length} sacred pin(s) on held driver(s) deferred until release: ${r.sacredDeferred.slice(0, 5).join(', ')}`); }
      console.log(`[P3201] sourced pass: ${r.before} -> ${r.after} / ${maxTotal}; ${r.deduped} duplicate-form combos freed, ${r.restored} source-backed couples restored, strong sourced in payload ${r.strongIn}/${r.strongInSource}`);
      if (r.after > maxTotal || r.driversAfter !== r.driversBefore || r.sacredMissing.length || r.snapshotMissing.length) {
        console.error('FATAL(P3201): sourced pass broke an invariant (ceiling, driver set, sacred pin or snapshot ratchet).');
        for (const m of [...r.sacredMissing, ...r.snapshotMissing].slice(0, 20)) console.error(`  - ${m}`);
        for (const x of (r.still || []).slice(0, 20)) console.error(`  still out: ${x.key} @ ${x.driver} (${x.why})`);
        process.exit(1);
      }
    }
    if (compact.baselineTotal) {
      console.log(`  - P3024b baseline ${compact.baselineVersion}: ${compact.baselineTotal} couples pinned (${compact.baselineMoved} moved to their current driver, ${compact.baselineRestored} re-pinned on their shipped driver)`);
    }
    console.log(`Zigbee identifier matrix: ${compact.beforeTotal} -> ${compact.afterTotal} combinations across ${(compact.changes || []).length} compacted driver(s), ${compact.pruned || 0} pruned synthetic driver(s).`);
    if (compact.sacredPinned) {
      console.log(`  - sacred keep pins injected: ${compact.sacredPinned}`);
    }
    console.log(`  - mfs_db evidence: ${compact.mfsDbLoaded ? 'loaded (prioritized compaction)' : 'ABSENT — legacy order-based truncation'}`);
    if (compact.mfsDbLoaded) {
      console.log(`  - observed manufacturers preserved: ${compact.observedKept}/${compact.observedBefore}`);
      if ((compact.rescuedDrivers || []).length > 0) {
        console.log(`  - rescued ${compact.rescuedDrivers.length} all-synthetic/empty driver(s) with observed mfs_db manufacturers: ${compact.rescuedDrivers.map(r => r.id).join(', ')}`);
      }
    }
    if ((compact.observedDropped || []).length > 0) {
      console.error(`  - WARNING: budget-forced observed manufacturer drops in ${compact.observedDropped.length} driver(s):`);
      for (const item of compact.observedDropped.slice(0, 12)) {
        console.error(`    - ${item.id}: ${item.manufacturers.length} dropped (${item.manufacturers.slice(0, 5).join(', ')}${item.manufacturers.length > 5 ? ', ...' : ''})`);
      }
    }
    if (process.env.COMPACT_VERBOSE === '1' && Array.isArray(compact.logLines)) {
      for (const line of compact.logLines) {
        console.log(`  ${line}`);
      }
    }
    if (compact.filteredSyntheticManufacturers > 0) {
      console.log(`  - removed ${compact.filteredSyntheticManufacturers} synthetic manufacturer identifier(s) from publish manifest`);
    }
    if (compact.pruned > 0) {
      for (const p of compact.prunedDrivers.slice(0, 12)) {
        console.log(`  - pruned ${p.id}: ${p.reason} (mfr ${p.manufacturers}, product ${p.products})`);
      }
      if (compact.prunedDrivers.length > 12) {
        console.log(`  - ... ${compact.prunedDrivers.length - 12} more synthetic driver(s) pruned`);
      }
    }
    if (compact.changed > 0) {
      for (const c of compact.changes.slice(0, 12)) {
        console.log(`  - ${c.id}: ${c.before} -> ${c.after} combos (mfr ${c.manufacturers}, product ${c.products})`);
      }
      if (compact.changes.length > 12) {
        console.log(`  - ... ${compact.changes.length - 12} more driver(s) compacted`);
      }
    }

    const publishManifest = readJson(destAppJson);
    const syntheticLeft = [];
    for (const d of publishManifest.drivers || []) {
      const names = Array.isArray(d.zigbee && d.zigbee.manufacturerName)
        ? d.zigbee.manufacturerName
        : [];
      const badNames = names.filter(isSyntheticManufacturer);
      if (badNames.length > 0) {
        syntheticLeft.push({ id: d.id, count: badNames.length, samples: badNames.slice(0, 3) });
      }
    }
    if (syntheticLeft.length > 0) {
      console.error(`FATAL: publish manifest still contains synthetic Zigbee manufacturer identifiers in ${syntheticLeft.length} driver(s).`);
      for (const item of syntheticLeft.slice(0, 12)) {
        console.error(`  - ${item.id}: ${item.samples.join(', ')}${item.count > item.samples.length ? ` (+${item.count - item.samples.length})` : ''}`);
      }
      if (syntheticLeft.length > 12) {
        console.error(`  - ... ${syntheticLeft.length - 12} more driver(s)`);
      }
      console.error('These placeholders bloat the publish manifest and must be pruned before upload.');
      process.exit(1);
    }
    console.log('OK: no synthetic Zigbee manufacturer identifiers in publish manifest.');
  } catch (e) {
    console.error('FATAL: Zigbee identifier compaction failed:', e.message);
    process.exit(1);
  }

  // 5a2) Athom hard limit — AFTER Zigbee matrix compact (whitespace-only can still be ~4.00MB)
  {
    try {
      const raw = JSON.parse(fs.readFileSync(destAppJson));
      fs.writeFileSync(destAppJson, JSON.stringify(raw));
    } catch (_) { /* already compact */ }
    // P2830h: lossless shrink: drop titleFormatted that homey-lib ignores (no visible arg, no [[..]]).
    try {
      const { stripFile } = require('./maintenance/strip-redundant-title-formatted.cjs');
      const tf = stripFile(destAppJson);
      console.log(`[P2830h] removed ${tf.removed} redundant titleFormatted (${(tf.bytes / 1048576).toFixed(3)} MB, lossless)`);
    } catch (tfErr) {
      console.warn('[P2830h] titleFormatted strip skipped:', tfErr.message);
    }
    // P3068: shared-text compaction (identical-to-en locales dropped, canonical concise shared hints)
    try {
      const st = require('./maintenance/compact-shared-text.cjs').compactFile(destAppJson);
      console.log(`[P3068] shared-text compaction -${(st.bytes / 1024).toFixed(1)} KB (locales ${st.localeDropped}, hints ${st.hintsCanon}, titles ${st.titlesCanon})`);
    } catch (stErr) {
      console.warn('[P3068] shared-text compaction skipped:', stErr.message);
    }
    // P3342: lossless: drop driver keys Homey ignores (maintenanceActions, capabilityOptions) + locales beyond en/fr/nl/de
    try {
      const si = require('./maintenance/strip-inert-manifest.cjs').stripFile(destAppJson);
      console.log(`[P3342] inert-key/locale strip -${(si.bytes / 1024).toFixed(1)} KB (inert keys ${si.inertDropped}, locales ${si.localeDropped}, default cap options ${si.capOptDropped}, empty/defaults ${si.emptyDropped})`);
    } catch (siErr) {
      console.warn('[P3342] inert-key/locale strip skipped:', siErr.message);
    }
    const sizeMB = fs.statSync(destAppJson).size / (1024 * 1024);
    console.log(`Target app.json size (post Zigbee matrix compact): ${sizeMB.toFixed(2)} MB`);
    if (sizeMB > 4) {
      console.error('FATAL: app.json is larger than 4MB after Zigbee compaction. Athom will reject.');
      console.error('Lower HOMEY_ZIGBEE_MAX_TOTAL_COMBOS / MAX_DRIVER_COMBOS or split broad drivers.');
      process.exit(1);
    }
    console.log('Success: app.json is under the 4MB Athom limit.');

    // WHY(P2471 publish): publish-size-gate also measures ROOT .homeybuild/app.json.
    // Homey validate leaves an uncompacted ~4.00MB build copy; sync the compacted
    // publish manifest so the gate does not fail after a successful compact.
    try {
      const buildAppJson = path.join(__dirname, '..', '.homeybuild', 'app.json');
      if (fs.existsSync(path.dirname(buildAppJson))) {
        fs.copyFileSync(destAppJson, buildAppJson);
        console.log(`[P2471] Synced compacted app.json → .homeybuild/app.json (${sizeMB.toFixed(2)} MB)`);
      }
    } catch (syncErr) {
      console.warn('[P2471] Could not sync .homeybuild/app.json:', syncErr.message);
    }

    // WHY(P2561): point size-gate at compacted publish app.json (not fat root).
    process.env.HOMEY_PUBLISH_APPJSON = destAppJson;
  }

  // P3229: released continuations take back their own makers after compaction (see fold above).
  if (p3229Splits.length) {
    try {
      const m = readJson(destAppJson);
      const n = require('./publish-hold-release').splitContinuations(m, p3229Splits);
      fs.writeFileSync(destAppJson, JSON.stringify(m));
      console.log(`   P3229: split ${n} released continuation(s) back out of their root`);
      // P3360: compaction deferred sacred pins on released continuations; they must be
      // present after the split-back. Held-driver pins stay deferred until the hold step.
      const pending = new Set(p3229Splits.map((s) => s.id));
      const { assertSacredCouplesPresent, loadSacredKeepCouples } = require('./maintenance/compact-zigbee-identifiers.cjs');
      const pins = loadSacredKeepCouples(path.join(__dirname, '..')).filter((c) => pending.has(c.driverId));
      let misses = pins.length ? assertSacredCouplesPresent(m, pins) : [];
      if (misses.length) {
        const { reincludeMissingSacredDrivers } = require('./publish-hold-release');
        const readded = reincludeMissingSacredDrivers(m, misses, p3229Splits);
        if (readded.length) {
          fs.writeFileSync(destAppJson, JSON.stringify(m));
          console.log(`   P3360: re-included sacred continuation(s) after split-back: ${readded.join(', ')}`);
          misses = pins.length ? assertSacredCouplesPresent(m, pins) : [];
        }
      }
      if (misses.length) {
        console.error('FATAL: sacred keep couples missing from publish manifest after P3229 split-back:');
        for (const line of misses.slice(0, 20)) console.error(`  - ${line}`);
        process.exit(1);
      }
    } catch (e) { console.error(`FATAL: P3229 continuation split failed: ${e.message}`); process.exit(1); }
  }
  // P3542: reported couples must survive the REAL publish pipeline, not just the
  // P3200 simulation. The simulation replays compaction + TS0601 top-up in memory;
  // it cannot see drops introduced by the P3201 sourced pass or the P3229
  // split-back. Check the real compacted payload here (before the hold step, so
  // held drivers are still present and cannot false-positive) and fail the
  // publish on any dropped reported couple. Escape hatch for a broken leads
  // file: HOMEY_P3200_PUBLISH_GATE=0.
  if (process.env.HOMEY_P3200_PUBLISH_GATE !== '0') {
    try {
      const gate = require('../tools/ci/reported-couples-publish-survival.js');
      const reportedPath = path.join(__dirname, '..', 'data', 'leads', 'reported-couples.json');
      const reported = fs.existsSync(reportedPath) ? (JSON.parse(fs.readFileSync(reportedPath, 'utf8')).couples || []) : [];
      if (!p3541SourceManifest) {
        console.warn('WARN(P3542): pre-compaction manifest unavailable — reported-couples publish gate skipped.');
      } else if (!reported.length) {
        console.warn('WARN(P3542): data/leads/reported-couples.json empty or missing — reported-couples publish gate skipped.');
      } else {
        const r = gate.check({ root: path.join(__dirname, '..'), manifest: p3541SourceManifest, reported, payload: readJson(destAppJson) });
        for (const s of r.suspect) console.warn(`WARN(P3542): case-suspect reported couple ${s.mfr}|${s.pid} (${s.source}) — only another case in ${s.drivers.join(',')}, verify before pinning.`);
        if (r.dropped.length) {
          console.error(`FATAL(P3542): ${r.dropped.length} reported couple(s) dropped from the real publish payload by compaction/sourced-pass/split-back:`);
          for (const d of r.dropped.slice(0, 20)) console.error(`  - ${d.mfr}|${d.pid} (${d.source}) listed in ${d.drivers.join(',')}`);
          console.error('Add the missing couple(s) to config/architecture/publish-sacred-keep-couples.json or raise the driver budget.');
          process.exit(1);
        }
        console.log(`[P3542] reported couples in real payload: ${r.ok.length}/${reported.length} (dropped 0, case-suspect ${r.suspect.length})`);
      }
    } catch (e) {
      console.error(`FATAL(P3542): reported-couples publish gate failed: ${e.message}`);
      process.exit(1);
    }
  }
  // P3331: held driver folders hosted by a dormant published driver keep their JS in the payload.
  let p3331KeepDirs = new Set();
  // 5a2) Publish hold (config/publish-hold-drivers.json).
  // WHY(Athom AggregateError since 9.0.1331, bisect J3 #3478 / J4 #3479): a driver that
  // breaks Athom processing is kept in source but left out of the upload payload.
  // Only never-published drivers may be listed, so no paired device loses its driver.
  // Runs after compaction + sacred-keep checks so those gates still see the full manifest.
  try {
    const holdFile = path.join(__dirname, '..', 'config', 'publish-hold-drivers.json');
    if (fs.existsSync(holdFile)) {
      const hold = JSON.parse(fs.readFileSync(holdFile, 'utf8'));
      // P2830c: one-shot release of held ids (workflow_dispatch input release_held → PUBLISH_HOLD_RELEASE).
      const { effectiveHoldIds, resolveReleaseValue, resolveSwap } = require('./publish-hold-release');
      const swap = resolveSwap(hold); // P3292: throws on an invalid swap (fail closed)
      const { ids, released } = effectiveHoldIds(hold, resolveReleaseValue(hold), swap.join(','));
      if (released.length) console.log(`[publish-hold] RELEASED for this run only: ${released.join(', ')}`);
      if (swap.length) console.log(`[P3292] diagnostic swap: ${swap.join(', ')} left out of this Draft payload only (source unchanged)`);
      if (ids.size > 0) {
        const manifest = JSON.parse(fs.readFileSync(destAppJson, 'utf8'));
        const before = (manifest.drivers || []).length;
        const heldClasses = Object.fromEntries((manifest.drivers || []).filter((d) => d && ids.has(d.id)).map((d) => [d.id, d.class]));
        const heldEntries = Object.fromEntries((manifest.drivers || []).filter((d) => d && ids.has(d.id)).map((d) => [d.id, d]));
        manifest.drivers = (manifest.drivers || []).filter((d) => !ids.has(d.id));
        // P3330: carry the exact couples of folded held drivers on their published target (payload only).
        const { loadFolds, loadHosts, applyHeldFolds, retargetHostedCards } = require('./maintenance/apply-held-folds.cjs');
        const repo = path.join(__dirname, '..');
        const fr = applyHeldFolds(manifest, ids, loadFolds(repo), heldClasses, { heldEntries, hosts: loadHosts(repo) });
        if (fr.errors.length) { throw new Error(`P3330 held-driver fold: ${fr.errors.join(' | ')}`); }
        fr.applied.forEach((a) => console.log(`[${a.kind === 'host' ? 'P3331' : 'P3330'}] ${a.kind === 'host' ? 'hosted' : 'folded'} ${a.held} -> ${a.into}: ${a.couples} exact couple(s) (+${a.addedMakers} maker(s), +${a.addedPids} pid(s), ${a.parasites} cartesian combo(s) owned by no other driver${a.kind === 'host' ? `, +${a.settings} setting(s)` : ''})`));
        // P3331: hosted held cards keep their ids and now name the host, so they ship instead of being dropped.
        const retargeted = retargetHostedCards(manifest, fr.hostOf);
        if (fr.keepDirs.length) { console.log(`[P3331] ${fr.keepDirs.length} held driver(s) hosted, ${retargeted} flow card(s) re-targeted to their host`); }
        p3331KeepDirs = new Set(fr.keepDirs);
        // P3360 class maps: held JS must also ship under lib/hosted/<id>/ (couples stay on the published host).
        const classMaps = require('../lib/drivers/published-host-class-maps.json');
        for (const m of classMaps.maps || []) { if (m && m.held) p3331KeepDirs.add(m.held); }

        // A card is dropped only when every driver its device filter names is held.
        const cardUsesHeld = (card) => {
          const args = Array.isArray(card && card.args) ? card.args : [];
          return args.some((a) => {
            if (!a || a.type !== 'device' || typeof a.filter !== 'string') return false;
            const m = a.filter.match(/(?:^|&)driver_id=([^&]+)/);
            if (!m) return false;
            const named = m[1].split('|').filter(Boolean);
            return named.length > 0 && named.every((x) => ids.has(x));
          });
        };
        let cards = 0;
        if (manifest.flow) {
          for (const type of Object.keys(manifest.flow)) {
            if (!Array.isArray(manifest.flow[type])) continue;
            const n = manifest.flow[type].length;
            manifest.flow[type] = manifest.flow[type].filter((c) => !cardUsesHeld(c));
            cards += n - manifest.flow[type].length;
          }
        }
        fs.writeFileSync(destAppJson, JSON.stringify(manifest));
        for (const id of ids) {
          const dir = path.join(destDir, 'drivers', id);
          // P3331: a hosted held driver ships only its JS, under lib/hosted/<id>/; every relative require is
          // re-resolved from there and must land inside the payload (fail closed).
          if (p3331KeepDirs.has(id) && fs.existsSync(dir)) {
            const to = path.join(destDir, 'lib', 'hosted', id);
            fs.mkdirSync(to, { recursive: true });
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
              if (!(e.isFile() && e.name.endsWith('.js'))) { continue; }
              const js = fs.readFileSync(path.join(dir, e.name), 'utf8').replace(/require\((['"])(\.\.?\/[^'"]*)\1\)/g, (all, q, rel) => {
                const target = path.posix.join('drivers', id, rel);
                if (target.startsWith('drivers/') && target.split('/')[1] !== id && !manifest.drivers.some((d) => d.id === target.split('/')[1])) {
                  throw new Error(`P3331 ${id}/${e.name} requires ${rel} but that driver is not in the payload`);
                }
                let next = path.posix.relative(path.posix.join('lib', 'hosted', id), target.split('/')[1] === id && target.startsWith('drivers/') ? path.posix.join('lib', 'hosted', id, target.split('/').slice(2).join('/')) : target);
                if (!next.startsWith('.')) { next = `./${next}`; }
                return `require(${q}${next}${q})`;
              });
              fs.writeFileSync(path.join(to, e.name), js);
            }
          }
          fs.rmSync(dir, { recursive: true, force: true });
        }
        const buildAppJson = path.join(__dirname, '..', '.homeybuild', 'app.json');
        if (fs.existsSync(path.dirname(buildAppJson))) fs.copyFileSync(destAppJson, buildAppJson);
        console.log(`[publish-hold] held back ${before - manifest.drivers.length} driver(s) [${[...ids].join(', ')}], ${cards} flow card(s)`);
      }
    }
  } catch (e) {
    console.error('FATAL: publish hold failed:', e.message);
    process.exit(1);
  }

  // 5a2b) P3024b: no couple of the last Athom Test package may disappear (after hold).
  try {
    const { checkBaseline } = require('./maintenance/publish-baseline-gate.cjs');
    const { loadPublishBaseline } = require('./maintenance/compact-zigbee-identifiers.cjs');
    const baseline = loadPublishBaseline(path.join(__dirname, '..'));
    if (!baseline) throw new Error('baseline couples file missing (test/fixtures/athom-last-test-package-couples.json)');
    let swappedOut = new Set();
    try {
      const hf = path.join(__dirname, '..', 'config', 'publish-hold-drivers.json');
      swappedOut = new Set(require('./publish-hold-release').resolveSwap(fs.existsSync(hf) ? readJson(hf) : { drivers: [] }));
    } catch (_) { /* an invalid swap already failed step 5a2 */ }
    const r = checkBaseline(JSON.parse(fs.readFileSync(destAppJson, 'utf8')), baseline, { swappedOut });
    if (r.swappedOut) console.log(`[P3024b] ${r.swappedOut} couple(s) of the swapped-out driver(s) [${[...swappedOut].join(', ')}] are absent from this diagnostic Draft only`);
    if (r.missing.length) {
      console.error(`FATAL(P3024b): ${r.missing.length}/${r.total} couple(s) of Test package ${baseline.version} would disappear from the payload:`);
      for (const m of r.missing.slice(0, 20)) console.error(`  - ${m}`);
      process.exit(1);
    }
    console.log(`[P3024b] all ${r.total} couples of Test package ${baseline.version} present in payload`);
  } catch (e) {
    console.error('FATAL(P3024b): baseline couple gate failed:', e.message);
    process.exit(1);
  }

  // 5a3) P2930: drop flow cards whose device filter names only drivers absent from the payload
  // (compaction pruned 102 synthetic drivers, hold drops more; their cards stayed: ~25 % orphans).
  // Lossless: no Flow can use a card of a driver that is not shipped. Fail closed if any remain.
  try {
    const { pruneOrphanCards, findOrphanCards } = require('./maintenance/prune-orphan-flow-cards.cjs');
    const manifest = JSON.parse(fs.readFileSync(destAppJson, 'utf8'));
    const r = pruneOrphanCards(manifest);
    const left = findOrphanCards(manifest);
    if (left.length) throw new Error(`${left.length} orphan flow card(s) remain: ${left.slice(0, 5).join(', ')}`);
    fs.writeFileSync(destAppJson, JSON.stringify(manifest));
    const buildAppJson = path.join(__dirname, '..', '.homeybuild', 'app.json');
    if (fs.existsSync(path.dirname(buildAppJson))) fs.copyFileSync(destAppJson, buildAppJson);
    console.log(`[P2930] orphan flow cards removed ${r.removed}, filters narrowed ${r.narrowed}`);
    // P2930b: driver folders of drivers absent from the manifest (102 compaction-pruned synthetic
    // drivers on master: 2.78 MB / 682 files) were still shipped. Homey loads only manifest drivers
    // and no shipped file requires these folders, so they are dead payload.
    const keepIds = new Set((manifest.drivers || []).map((d) => d.id));
    const drvRoot = path.join(destDir, 'drivers');
    let deadDirs = 0;
    for (const d of (fs.existsSync(drvRoot) ? fs.readdirSync(drvRoot) : [])) {
      if (!keepIds.has(d) && fs.statSync(path.join(drvRoot, d)).isDirectory()) { fs.rmSync(path.join(drvRoot, d), { recursive: true, force: true }); deadDirs++; }
    }
    console.log(`[P2930b] removed ${deadDirs} driver folder(s) absent from the manifest`);
  } catch (e) {
    console.error('FATAL: orphan flow card prune failed:', e.message);
    process.exit(1);
  }

  // 5b) Remove publish-only caches that are not required for runtime startup.
  // Static app pairing support is already in app.json/driver.compose.json and
  // DeviceFingerprintDB. Keeping the full MFS cache pushes Athom processing over
  // the practical payload limit and surfaces as dashboard AggregateError.
  trimPublishOnlyFiles();

  // 5c) Archive budget guard. Homey may accept the upload but later mark the
  // draft as processing_failed when the packed app is too heavy. Fail before
  // publishing so CI points at the real root cause.
  // v9.0.257 (P62.4): Bumped default 26 -> 30 MB. P58+P59+P60+P61+P62 additions
  // (BatteryCore, SVG optimizer, SmartCapability, SmartFeature, deduplication,
  // fixes, etc.) pushed the publish directory above 26 MB. The HOMEY_PUBLISH_*
  // env vars (workflow-level) override this if set.
  // v9.0.287 (P74): Bumped default 30 -> 50 MB. With .homeyignore pruning
  // (mfs_db.json, dev artifacts, branding assets) the source directory is
  // ~40 MB, but the gzipped tarball is ~18 MB (well under Homey's 7-20 MB tar
  // limit). The 30 MB limit was overly strict for a base app with 431 drivers.
  // The HOMEY_PUBLISH_* env vars still override.
  const publishStats = dirStats(destDir);
  const publishMB = publishStats.bytes / (1024 * 1024);
  const maxPublishMB = Number(process.env.HOMEY_PUBLISH_SOURCE_MAX_MB || process.env.HOMEY_PUBLISH_MAX_UNCOMPRESSED_MB || 50);
  console.log(`Publish directory size: ${publishMB.toFixed(2)} MB across ${publishStats.files} files (limit ${maxPublishMB.toFixed(2)} MB).`);
  if (publishMB > maxPublishMB) {
    console.error(`FATAL: publish directory is ${publishMB.toFixed(2)} MB, above the ${maxPublishMB.toFixed(2)} MB safety limit.`);
    console.error('Run: npm run build && node scripts/maintenance/optimize-build-images.cjs && npm run prepare-publish');
    process.exit(1);
  }
  try {
    const { spawnSync } = require('child_process');
    const gate = spawnSync(process.execPath, [path.join(__dirname, 'ci', 'publish-size-gate.cjs')], {
      cwd: path.join(__dirname, '..'),
      stdio: 'inherit',
      shell: false,
    });
    if (gate.status !== 0) {
      console.error('FATAL: publish payload size gate failed.');
      process.exit(gate.status || 1);
    }
  } catch (e) {
    console.error('FATAL: publish payload size gate crashed:', e.message);
    process.exit(1);
  }

  // 5c) Permanent sdk:3 guard — Athom API REQUIRES this field.
  //     Auto-fix tooling has deleted it 4+ times (commits 160e58b83, b3311caa2, 5449d20f4, etc.)
  try {
    const manifest = JSON.parse(fs.readFileSync(destAppJson));
    if (manifest.sdk !== 3) {
      manifest.sdk = 3;
      fs.writeFileSync(destAppJson, JSON.stringify(manifest));
      console.log('[GUARD] Restored sdk:3 field in app.json (was missing or wrong)');
    } else {
      console.log('[GUARD] sdk:3 field present ✓');
    }
  } catch (e) {
    console.warn('Warning: could not verify sdk field:', e.message);
  }

  // 5) Sanitize drivers: strip empty manufacturerName AND productId arrays.
  // An empty manufacturerName:[] or productId:[] on a zigbee driver triggers
  // an AggregateError during Athom's Zigbee init on the build server → processing_failed.
  try {
    const manifest = JSON.parse(Buffer.from(fs.readFileSync(destAppJson)).toString('utf8'));
    let stripped = 0;
    for (const d of (manifest.drivers || [])) {
      if (d.zigbee) {
        if (Array.isArray(d.zigbee.manufacturerName) && d.zigbee.manufacturerName.length === 0) {
          delete d.zigbee.manufacturerName;
          stripped++;
        }
        if (Array.isArray(d.zigbee.productId) && d.zigbee.productId.length === 0) {
          delete d.zigbee.productId;
          stripped++;
        }
        // WHY(P2651): empty `zigbee: {}` fails Athom publish validate on WiFi drivers
        if (typeof d.zigbee === 'object' && Object.keys(d.zigbee).length === 0) {
          delete d.zigbee;
          stripped++;
        }
      }
    }
    if (stripped > 0) {
      fs.writeFileSync(destAppJson, JSON.stringify(manifest));
      console.log(`Sanitized: stripped ${stripped} empty array(s) from app.json.`);
    } else {
      console.log(`OK: 0 empty arrays across ${(manifest.drivers || []).length} drivers.`);
    }
    // WHY: Homey publish requires zigbee.productId; deleting empty [] then fails
    // with "should have required property 'productId'" (button_wireless_4_ts0041).
    const missingPid = (manifest.drivers || []).filter((d) => {
      if (!d.zigbee) return false;
      const conn = [].concat(d.connectivity || []);
      if (conn.length && !conn.includes('zigbee')) return false;
      const p = d.zigbee.productId;
      return !Array.isArray(p) || p.length === 0;
    }).map((d) => d.id);
    if (missingPid.length) {
      console.error('FATAL: zigbee drivers missing non-empty productId after sanitize:');
      for (const id of missingPid.slice(0, 30)) console.error(`  - ${id}`);
      console.error('Fix driver.compose.json productId before publish (never ship productId: []).');
      process.exit(1);
    }
  } catch (valErr) {
    console.error('FATAL: could not sanitize driver arrays:', valErr.message);
    process.exit(1);
  }

  // P3360: P3229 split-back re-inserts pre-strip continuation entries; rerun the lossless
  // shrinks before the ASCII write and the P3342 byte ceiling.
  try {
    const tf = require('./maintenance/strip-redundant-title-formatted.cjs').stripFile(destAppJson);
    console.log(`[P2830h] post-split removed ${tf.removed} redundant titleFormatted (${(tf.bytes / 1048576).toFixed(3)} MB, lossless)`);
  } catch (tfErr) {
    console.warn('[P2830h] post-split titleFormatted strip skipped:', tfErr.message);
  }
  try {
    const st = require('./maintenance/compact-shared-text.cjs').compactFile(destAppJson);
    console.log(`[P3068] post-split shared-text compaction -${(st.bytes / 1024).toFixed(1)} KB (locales ${st.localeDropped}, hints ${st.hintsCanon}, titles ${st.titlesCanon})`);
  } catch (stErr) {
    console.warn('[P3068] post-split shared-text compaction skipped:', stErr.message);
  }
  try {
    const si = require('./maintenance/strip-inert-manifest.cjs').stripFile(destAppJson);
    console.log(`[P3342] post-split inert-key/locale strip -${(si.bytes / 1024).toFixed(1)} KB (inert keys ${si.inertDropped}, locales ${si.localeDropped}, default cap options ${si.capOptDropped}, empty/defaults ${si.emptyDropped})`);
  } catch (siErr) {
    console.warn('[P3342] post-split inert-key/locale strip skipped:', siErr.message);
  }

  // 5d) P3047: last write of the payload JSON. Every non-ASCII char is written as \uXXXX
  // (lossless, round trip checked), so app.json and the data files load as one-byte V8
  // strings on Homey (half the parse heap; Bastien OOM in JsonParser<unsigned short>).
  // Done here, not in the sources, so CI and enrichment writers keep readable UTF-8.
  try {
    const { asciiPublishPayload } = require('./maintenance/ascii-json.cjs');
    // P3386: above the P3342 goal, app.json keeps Latin-1 raw (wide mode, still one-byte in V8).
    let wideAboveBytes;
    try { wideAboveBytes = require('./ci/upload-manifest-ceiling.cjs').policy().goalBytes; } catch (_) { wideAboveBytes = undefined; }
    const a = asciiPublishPayload(destDir, { wideAboveBytes });
    console.log(`[P3047] ${a.files} JSON file(s) written as ASCII (app.json mode=${a.appJsonMode}, ${(a.appJsonBytes / 1048576).toFixed(2)} MB${a.appJsonMode === 'wide' ? `, full ASCII would be ${a.appJsonAsciiBytes} B` : ''}); parse text heap ${(a.textHeapBefore / 1048576).toFixed(2)} -> ${(a.textHeapAfter / 1048576).toFixed(2)} MB`);
    if (a.appJsonBytes > 4 * 1024 * 1024) {
      console.error('FATAL(P3047): app.json is larger than 4MB after ASCII escaping. Athom will reject.');
      process.exit(1);
    }
  } catch (asciiErr) {
    console.error('FATAL(P3047): ASCII JSON step failed:', asciiErr.message);
    process.exit(1);
  }
  // P3342: block growth of the upload manifest above config/upload-manifest-ceiling.json (Athom work per build).
  {
    const uc = require('./ci/upload-manifest-ceiling.cjs');
    const r = uc.checkUploadManifest(destAppJson);
    if (!r.ok) {
      console.error(`FATAL(P3342): ${uc.describe(r)}. Shrink the manifest before adding (docs/knowledge/athom-driver-ceiling.md).`);
      process.exit(1);
    }
    console.log(`[P3342] ${uc.describe(r)}`);
  }

  // 5e) P3312: payload JavaScript written with every char above U+00FF as \uXXXX. V8 keeps the
  // source text of each loaded module for the life of the app; one emoji or arrow makes the whole
  // file a two-byte string (measured on bastien-home: 692 boot modules, 16.2 MB of source text
  // instead of 8.1 MB). Same values at runtime, every rewritten file must compile, else FATAL.
  try {
    const { latin1JsTree } = require('./maintenance/latin1-js.cjs');
    const j = latin1JsTree(destDir);
    console.log(`[P3312] ${j.files} JS file(s) made Latin-1 (${j.skipped.length} left as is); module source heap ${(j.textHeapBefore / 1048576).toFixed(2)} -> ${(j.textHeapAfter / 1048576).toFixed(2)} MB, bytes ${(j.bytesBefore / 1048576).toFixed(2)} -> ${(j.bytesAfter / 1048576).toFixed(2)} MB`);
    for (const k of j.skipped.slice(0, 20)) {console.log(`  [P3312] left as is: ${path.relative(destDir, k.file)} (${k.skipped})`);}
  } catch (jsErr) {
    console.error('FATAL(P3312): Latin-1 JS step failed:', jsErr.message);
    process.exit(1);
  }

  // WHY(P2323): export absolute publish dir so the next CI step uses the same path
  // (avoids "Prepared publish directory is missing" when TMPDIR / runner env drifts).
  if (process.env.GITHUB_ENV) {
    try {
      fs.appendFileSync(process.env.GITHUB_ENV, `HOMEY_PUBLISH_DIR=${destDir}\n`);
      console.log(`Exported HOMEY_PUBLISH_DIR=${destDir} to GITHUB_ENV`);
    } catch (envErr) {
      console.warn(`Could not write HOMEY_PUBLISH_DIR to GITHUB_ENV: ${envErr.message}`);
    }
  }
  {
    const { problems } = require('./ci/publish-dir-guard.cjs');
    const expectedId = readJson(path.join(__dirname, '..', 'app.json')).id;
    const found = problems(destDir, { appId: expectedId });
    if (found.length) {
      console.error('FATAL: publish directory is not the filtered payload');
      found.forEach((line) => console.error(`  ${line}`));
      process.exit(1);
    }
  }
  if (diagnosticCatalogue) {
    const { assertDiagnosticCatalogue } = require('./publish-hold-release');
    const manifest = readJson(destAppJson);
    const driverCount = Array.isArray(manifest.drivers) ? manifest.drivers.length : 0;
    const floor = Number(process.env.PUBLISH_DIAGNOSTIC_MIN_DRIVERS) || 351;
    const verdict = assertDiagnosticCatalogue({ enabled: true, driverCount, minDrivers: floor });
    const prov = {
      kind: 'diagnostic-catalogue',
      appId: manifest.id,
      name: manifest.name,
      version: manifest.version,
      drivers: driverCount,
      minDrivers: floor,
      sha: process.env.GITHUB_SHA || '',
      destDir,
      composePresent: fs.existsSync(path.join(destDir, '.homeycompose')),
      nestedBuild: fs.existsSync(path.join(destDir, '.homeybuild')),
      channel: 'draft',
      promoteTest: false,
      promoteLive: false,
    };
    fs.writeFileSync(`${destDir}.provenance.json`, `${JSON.stringify(prov, null, 2)}\n`);
    if (!verdict.ok) {
      console.error(`FATAL: ${verdict.reason}`);
      console.error('The hold list was released for this process only. Compaction of synthetic identifiers still applies. The committed hold file is unchanged.');
      process.exit(1);
    }
    console.log(`[diagnostic-catalogue] ${driverCount} real drivers in ${destDir} (floor ${floor}). Provenance ${destDir}.provenance.json. Draft only; Test and Live are not promoted.`);
  }
  require('./ci/upload-manifest-ceiling.cjs').writeReadyMarker(destAppJson);
  console.log(`Publish directory ready: ${destDir}`);

} catch (err) {
  console.error('Error during copy:', err.message);
  process.exit(1);
}

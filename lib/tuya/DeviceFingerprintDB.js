'use strict';

/**
 * ==============================================================================
 * UNIVERSAL ZIGBEE DEVICE FINGERPRINT DATABASE
 * ==============================================================================
 *
 * v8.0.0: Externalized all 59,550+ fingerprints to dynamic JSON storage:
 *         -> data/fingerprints.json
 * v9.8.0: LAZY-LOADING to prevent OOM crash on Homey Pro (Issue #338)
 *         The 11.5MB fingerprints.json is now loaded ONLY on first access,
 *         not at module initialization. This prevents V8 heap exhaustion
 *         during app startup on Homey Pro (64MB heap limit).
 *
 * [ignoring loop detection]
 */

const fs = require('fs');
const path = require('path');
const TU = require('../utils/TuyaNormalizer');
const FingerprintMatcher = require('../utils/fingerprint-matcher'); // P92 heuristic matching

// P92: heuristic fallback can be disabled (TUYA_FP_HEURISTIC=0) to restore
// the pre-P92 exact/case-insensitive-only behavior.
const HEURISTIC_ENABLED = process.env.TUYA_FP_HEURISTIC !== '0';

/**
 * v9.8.0: Lazy-Loading Fingerprint Database
 * Defers JSON parsing until first API call to prevent OOM at startup.
 */
let DEVICE_FINGERPRINTS = null; // null = not loaded yet
let _loaded = false;
let _loadAttempted = false;
let _loading = false;
/** WHY(P2674): first load skipped broad catalog - allow merge when heap recovers */
let _broadSkippedDueToPressure = false;
/** WHY(P2678): shard ids already merged into DEVICE_FINGERPRINTS */
const _loadedShards = new Set();
/** Keys merged from each shard, so eviction can drop them instead of retaining the catalog. */
const _shardKeys = new Map();
const _shardAccessTime = new Map(); // shardId -> timestamp
const MAX_LOADED_SHARDS = 32;
let _shardHigh = 0;

function _noteShardHigh() {
  if (_loadedShards.size > _shardHigh) {_shardHigh = _loadedShards.size;}
}
let _shardManifest = null;

function _recordShardAccess(shardId) {
  if (!shardId) {return 0;}
  _shardAccessTime.set(shardId, Date.now());
  _noteShardHigh();
  if (_loadedShards.size > MAX_LOADED_SHARDS || _isFpLoadPressure()) {
    return evictShardsUnderPressure(shardId);
  }
  return 0;
}

/**
 * Evict oldest shards when Homey 64MB heap is under pressure.
 * @param {string|null} [keepShardId=null]
 * @returns {number} count of evicted shards
 */
function evictShardsUnderPressure(keepShardId = null) {
  if (!_loadedShards.size) {return 0;}
  try {
    const Lazy = require('../performance/IntelligentLazyLoad');
    if (typeof Lazy.evictLruShards === 'function') {
      const savedTime = keepShardId ? _shardAccessTime.get(keepShardId) : null;
      if (keepShardId) {_shardAccessTime.set(keepShardId, Infinity);}

      const evicted = Lazy.evictLruShards(_loadedShards, _shardAccessTime, MAX_LOADED_SHARDS);
      if (keepShardId && savedTime != null) {_shardAccessTime.set(keepShardId, savedTime);}
      // The shard just loaded for this lookup must stay. Evicting the only
      // resident shard under pressure deleted its keys and the next read
      // looked empty (p3015, heap already above 40MB).
      if (keepShardId) {
        const keepAt = evicted.indexOf(keepShardId);
        if (keepAt !== -1) {
          evicted.splice(keepAt, 1);
          _loadedShards.add(keepShardId);
        }
      }

      if (evicted.length && DEVICE_FINGERPRINTS) {
        for (const id of evicted) {
          _shardAccessTime.delete(id);
          const keys = _shardKeys.get(id);
          if (keys) {
            for (const key of keys) {delete DEVICE_FINGERPRINTS[key];}
            _shardKeys.delete(id);
          }
        }
        _buildLowercaseIndex();
        // P3269: drop the heuristic index too, or it keeps the evicted entries alive.
        try { FingerprintMatcher.invalidateIndex(DEVICE_FINGERPRINTS); } catch { /* soft */ }
        try {
          const bb = _bootBudget();
          if (bb && typeof bb.maybeGc === 'function') {bb.maybeGc();}
        } catch { /* soft */ }
        return evicted.length;
      }
    }
  } catch { /* soft */ }
  return 0;
}

// v9.0.35: O(1) lookup cache - maps lowercased manufacturerName -> original key
// Built once after lazy-loading; eliminates O(n) linear scan per getFingerprint() call.
let _lowercaseIndex = null;
let _compoundDb = null;

// v9.8.1: Merged case-insensitive fingerprint cache.
// When the same normalized manufacturer appears with different casing and/or
// divergent data, we merge modelIds / DPs and keep the richest entry rather
// than letting the last key overwrite the first one.
let _mergedFingerprints = null;

// WHY(P2674): curated small paths first - broad lib/tuya/fingerprints.json (~0.9MB)
// tips Homey Pro over 64MB when many drivers already occupy ~63MB (diag 149bc1a5).
const CURATED_FINGERPRINT_PATHS = [
  path.resolve(__dirname, '../../data/fingerprints.json'), // Root curated (~16KB)
  path.resolve(__dirname, '../data/fingerprints.json'),    // Bundled lib/data override
  path.join(process.cwd(), 'data', 'fingerprints.json'),
  '/app/data/fingerprints.json',
];
// WHY(P2678): prefer on-demand shards (~max 63KB) over monolith 0.9MB
const FP_SHARDS_DIR = path.resolve(__dirname, './fp-shards');
const BROAD_FINGERPRINT_PATHS = [
  path.resolve(__dirname, './fingerprints.json'),          // Broad bundled catalog (fallback only)
];
const FINGERPRINT_PATHS = [...CURATED_FINGERPRINT_PATHS, ...BROAD_FINGERPRINT_PATHS];

/** Broad catalog soft size gate under memory pressure (Homey Pro ~64MB). */
const BROAD_MAX_BYTES_UNDER_PRESSURE = 64 * 1024;
/** Single shard max - Contre quoi full-file parse */
const SHARD_MAX_BYTES = 200 * 1024;

function _bootBudget() {
  try {
    return require('../performance/BootBudget');
  } catch {
    return null;
  }
}

function _isFpLoadPressure() {
  try {
    const Lazy = require('../performance/IntelligentLazyLoad');
    if (typeof Lazy.isMemoryPressure === 'function' && Lazy.isMemoryPressure()) {return true;}
  } catch { /* soft */ }
  try {
    const bb = _bootBudget();
    if (bb && typeof bb.isHeapCritical === 'function' && bb.isHeapCritical()) {return true;}
  } catch { /* soft */ }
  return false;
}

function _getCompoundDb() {
  if (_compoundDb !== null) {return _compoundDb;}
  try {
    _compoundDb = require('../DeviceFingerprintDB');
  } catch (err) {
    _compoundDb = false;
  }
  return _compoundDb || null;
}

function _readFingerprintSource(fpath, opts = {}) {
  if (!fs.existsSync(fpath)) {return null;}
  try {
    const st = fs.statSync(fpath);
    const maxBytes = Number(opts.maxBytes);
    if (Number.isFinite(maxBytes) && maxBytes > 0 && st.size > maxBytes) {
      return null;
    }
  } catch { /* soft */ }

  try {
    const Lazy = require('../performance/IntelligentLazyLoad');
    if (typeof Lazy.loadJsonBuffer === 'function') {
      const data = Lazy.loadJsonBuffer(fpath, {
        gc: true,
        maxBytes: opts.maxBytes || (2 * 1024 * 1024),
      });
      if (!data || typeof data !== 'object' || Array.isArray(data)) {return null;}
      return data;
    }
  } catch { /* fall through */ }

  let rawBuffer = fs.readFileSync(fpath);
  try {
    try {
      require('../utils/json-load-note').noteJsonLoad(`fp:${path.basename(fpath)}`, rawBuffer.length);
    } catch (_e) { /* note only */ }
    const fpId = `fp.${path.basename(fpath).replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 40)}`;
    const data = require('../utils/parse-trace').parseJsonBuffer(fpId, rawBuffer);
    rawBuffer = null;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {return null;}
    return data;
  } finally {
    rawBuffer = null;
  }
}

function _shardsAvailable() {
  try {
    return fs.existsSync(path.join(FP_SHARDS_DIR, 'manifest.json'));
  } catch {
    return false;
  }
}

function _getShardManifest() {
  if (_shardManifest !== null) {return _shardManifest;}
  try {
    const p = path.join(FP_SHARDS_DIR, 'manifest.json');
    if (!fs.existsSync(p)) {
      _shardManifest = false;
      return null;
    }
    const Lazy = require('../performance/IntelligentLazyLoad');
    _shardManifest = Lazy.loadJsonBuffer(p, { maxBytes: 512 * 1024 }) || false;
  } catch {
    _shardManifest = false;
  }
  return _shardManifest || null;
}

/**
 * WHY(P2678): load exactly one small shard for this manufacturer (~tens of KB).
 * Merges into DEVICE_FINGERPRINTS and refreshes lowercase index.
 */
function _shardLookupKey(manufacturerName) {
  const raw = String(manufacturerName || '');
  try {
    const normalized = require('../utils/TuyaNormalizer').normalize(raw);
    if (normalized) {return normalized;}
  } catch { /* raw key still buckets */ }
  return raw;
}

/**
 * P3269: lazy shards bucket by prefix, so _TYST11_abc and _TZE200_abc live in
 * different shard files. Before the prefix-variant heuristic runs, load the
 * shards of the interchangeable spellings of the same suffix (at most 4 small
 * shards), otherwise the variant is absent from the db and the lookup returns null.
 */
function _ensureShardsForPrefixVariants(manufacturerName) {
  if (!manufacturerName || !_shardsAvailable()) {return;}
  try {
    const norm = FingerprintMatcher.normalizeMfr(manufacturerName);
    if (!norm || !norm.prefix || !norm.suffix) {return;}
    const group = FingerprintMatcher.PREFIX_GROUPS.find((g) => g.includes(norm.prefix));
    if (!group) {return;}
    for (const prefix of group) {
      if (prefix === norm.prefix) {continue;}
      const candidate = `${prefix.toUpperCase()}_${norm.suffix}`;
      _ensureShardForManufacturer(candidate);
      // Stop at the first spelling that exists: under heap pressure each shard
      // load evicts older ones, so loading further shards could drop this hit.
      if (_lowercaseIndex && _lowercaseIndex.has(TU.normalize(candidate))) {break;}
    }
  } catch { /* heuristic stays best-effort */ }
}

function _ensureShardForManufacturer(manufacturerName) {
  if (!manufacturerName || !_shardsAvailable()) {return false;}
  let shardId;
  try {
    // Bucket the normalized id. A word-joiner or mixed-case report must hit the
    // same shard as the stored key, or the lookup misses and the catalog looks empty.
    shardId = require('./fingerprintShardId').fingerprintShardId(_shardLookupKey(manufacturerName));
  } catch {
    return false;
  }
  if (!shardId || _loadedShards.has(shardId)) {
    if (shardId && _loadedShards.has(shardId)) {_recordShardAccess(shardId);}
    return _loadedShards.has(shardId);
  }

  const shardPath = path.join(FP_SHARDS_DIR, `${shardId}.json`);
  if (!fs.existsSync(shardPath)) {
    _loadedShards.add(shardId); // negative cache - don't retry missing
    _noteShardHigh();
    return false;
  }

  const data = _readFingerprintSource(shardPath, { maxBytes: SHARD_MAX_BYTES });
  if (!data) {
    _loadedShards.add(shardId);
    _noteShardHigh();
    return false;
  }

  if (!DEVICE_FINGERPRINTS || typeof DEVICE_FINGERPRINTS !== 'object') {
    DEVICE_FINGERPRINTS = {};
  }
  const newKeys = Object.keys(data);
  Object.assign(DEVICE_FINGERPRINTS, data);
  _shardKeys.set(shardId, newKeys);
  _loadedShards.add(shardId);
  // P3702: evictShardsUnderPressure() already rebuilds _lowercaseIndex, invalidates
  // FingerprintMatcher's index, and invokes maybeGc() when it evicts >= 1 shard.
  // When no eviction occurred and _lowercaseIndex already exists, index only newKeys.
  const evicted = _recordShardAccess(shardId);
  if (!evicted) {
    if (_lowercaseIndex) {
      _indexFingerprintKeys(newKeys);
    } else {
      _buildLowercaseIndex();
    }
    // P3269: the heuristic index is cached per db object; new shard keys must be visible to it.
    try { FingerprintMatcher.invalidateIndex(DEVICE_FINGERPRINTS); } catch { /* soft */ }
    try {
      const bb = _bootBudget();
      if (bb && typeof bb.maybeGc === 'function') {bb.maybeGc();}
    } catch { /* soft */ }
  }
  return true;
}

/**
 * WHY(P2678): after boot, warm a few shards per tick - never the 0.9MB monolith.
 */
function _tryUpgradeBroadCatalogBatched() {
  if (_loading || _isFpLoadPressure()) {return;}
  if (!_shardsAvailable()) {
    // Legacy fallback: only if no shards (dev without rebuild)
    _tryUpgradeBroadCatalogMonolith();
    return;
  }
  const man = _getShardManifest();
  if (!man || !man.shards) {
    _broadSkippedDueToPressure = false;
    return;
  }
  const pending = Object.keys(man.shards).filter((id) => !_loadedShards.has(id));
  if (!pending.length) {
    _broadSkippedDueToPressure = false;
    return;
  }
  _loading = true;
  try {
    const batch = pending.slice(0, 8).map((id) => path.join(FP_SHARDS_DIR, `${id}.json`));
    const Lazy = require('../performance/IntelligentLazyLoad');
    const { loaded } = Lazy.loadJsonBuffersBatched(batch, {
      into: DEVICE_FINGERPRINTS || (DEVICE_FINGERPRINTS = {}),
      maxBytes: SHARD_MAX_BYTES,
      maxFiles: 8,
      stopOnPressure: true,
    });
    for (const id of pending.slice(0, loaded)) {_loadedShards.add(id);}
    if (loaded > 0) {_buildLowercaseIndex();}
    if (_loadedShards.size >= Object.keys(man.shards).length) {
      _broadSkippedDueToPressure = false;
    }
  } catch { /* soft */ }
  _loading = false;
}

function _tryUpgradeBroadCatalogMonolith() {
  if (!_broadSkippedDueToPressure || _loading || _isFpLoadPressure()) {return;}
  if (!DEVICE_FINGERPRINTS || typeof DEVICE_FINGERPRINTS !== 'object') {return;}
  _loading = true;
  try {
    const seen = new Set(
      CURATED_FINGERPRINT_PATHS.map((p) => {
        try { return path.resolve(p); } catch { return p; }
      }),
    );
    const before = Object.keys(DEVICE_FINGERPRINTS).length;
    _mergePathList(BROAD_FINGERPRINT_PATHS, DEVICE_FINGERPRINTS, seen, {
      maxBytes: 2 * 1024 * 1024,
    });
    if (Object.keys(DEVICE_FINGERPRINTS).length > before) {
      _buildLowercaseIndex();
      _broadSkippedDueToPressure = false;
      try {
        const bb = _bootBudget();
        if (bb && typeof bb.maybeGc === 'function') {bb.maybeGc();}
      } catch { /* soft */ }
    }
  } catch { /* soft - keep curated */ }
  _loading = false;
}

function _mergePathList(paths, merged, seen, opts) {
  for (const fpath of paths) {
    const resolved = path.resolve(fpath);
    if (seen.has(resolved)) {continue;}
    seen.add(resolved);
    try {
      const data = _readFingerprintSource(resolved, opts);
      if (!data) {continue;}
      Object.assign(merged, data);
    } catch (_err) { /* next path */ }
  }
}

/**
 * WHY(P2674/P2678): Under pressure load curated only.
 * With shards present, never merge the 0.9MB monolith at boot - dynamic shards instead.
 */
function _loadMergedFingerprintSources() {
  const merged = {};
  const seen = new Set();
  const pressure = _isFpLoadPressure();
  _broadSkippedDueToPressure = false;

  _mergePathList(CURATED_FINGERPRINT_PATHS, merged, seen, {
    maxBytes: pressure ? 256 * 1024 : 2 * 1024 * 1024,
  });

  if (_shardsAvailable()) {
    // Shards are the catalog on disk. Do not bulk-merge them into the live
    // object: a full retain measured +3.1 MB, one shard +0.03 MB (2026-11-07,
    // node --expose-gc, this tree). Lookups load one shard.
    _broadSkippedDueToPressure = false;
  } else if (!pressure) {
    _mergePathList(BROAD_FINGERPRINT_PATHS, merged, seen, {
      maxBytes: 2 * 1024 * 1024,
    });
  } else {
    const beforeKeys = Object.keys(merged).length;
    _mergePathList(BROAD_FINGERPRINT_PATHS, merged, seen, {
      maxBytes: BROAD_MAX_BYTES_UNDER_PRESSURE,
    });
    if (Object.keys(merged).length === beforeKeys) {
      try {
        const broadPath = BROAD_FINGERPRINT_PATHS[0];
        if (broadPath && fs.existsSync(broadPath)
            && fs.statSync(broadPath).size > BROAD_MAX_BYTES_UNDER_PRESSURE) {
          _broadSkippedDueToPressure = true;
        }
      } catch { _broadSkippedDueToPressure = true; }
    }
  }

  try {
    const bb = _bootBudget();
    if (bb && typeof bb.maybeGc === 'function') {bb.maybeGc();}
  } catch { /* soft */ }

  return merged;
}

/**
 * Lazy-load the fingerprints database on first access.
 * Returns empty object if all paths fail (graceful degradation).
 * WHY(P2674): if broad was skipped under pressure, retry merge once heap recovers.
 */
function _ensureLoaded() {
  if (DEVICE_FINGERPRINTS !== null) {
    if (_broadSkippedDueToPressure && !_loading && !_isFpLoadPressure()) {
      _tryUpgradeBroadCatalogBatched();
    }
    return DEVICE_FINGERPRINTS;
  }
  if (_loading) {return {};} // Prevent re-entrant loading
  _loading = true;
  _loadAttempted = true;

  // Run GC before loading if exposed
  if (typeof global.gc === 'function') {
    try { global.gc(); } catch (e) { /* best-effort GC */ }
  }

  DEVICE_FINGERPRINTS = _loadMergedFingerprintSources();
  if (Object.keys(DEVICE_FINGERPRINTS).length > 0) {
    _buildLowercaseIndex();
    _loaded = true;
    _loading = false;
    return DEVICE_FINGERPRINTS;
  }

  // All paths failed - try require fallback
  try {
    if (typeof global.gc === 'function') {
      try { global.gc(); } catch (e) { /* best-effort GC */ }
    }
    DEVICE_FINGERPRINTS = require('../../data/fingerprints.json');
    _buildLowercaseIndex();
    _loaded = true;
  } catch (e) {
    DEVICE_FINGERPRINTS = {};
  }
  _loading = false;
  return DEVICE_FINGERPRINTS;
}

function _tryUpgradeBroadCatalog() {
  _tryUpgradeBroadCatalogBatched();
}

function _parseCompoundDpMap(dpMap) {
  if (!dpMap || typeof dpMap !== 'object') {return undefined;}
  const dps = {};
  for (const [dpId, value] of Object.entries(dpMap)) {
    if (typeof value !== 'string') {
      dps[dpId] = value;
      continue;
    }
    const [capability, divisorText] = value.split('/');
    const [multCapability, multiplierText] = value.split('*');
    if (divisorText) {
      dps[dpId] = { capability, divisor: Number(divisorText) || 1 };
    } else if (multiplierText) {
      dps[dpId] = { capability: multCapability, multiplier: Number(multiplierText) || 1 };
    } else {
      dps[dpId] = { capability: value };
    }
  }
  return dps;
}

function _lookupCompoundFingerprint(manufacturerName, modelId) {
  if (!manufacturerName || !modelId) {return null;}
  const compoundDb = _getCompoundDb();
  if (!compoundDb) {return null;}

  const profile = typeof compoundDb.lookupExact === 'function'
    ? compoundDb.lookupExact(manufacturerName, modelId)
    : compoundDb.lookup ? compoundDb.lookup(manufacturerName, modelId) : null;
  if (!profile?.driver || !['exact', 'exact_ci'].includes(profile.matchType)) {return null;}

  return {
    driverId: profile.driver,
    type: profile.type || profile.driver,
    powerSource: profile.powerSource || null,
    modelIds: [modelId],
    dps: _parseCompoundDpMap(profile.dp),
    compoundKey: profile.key,
    matchType: profile.matchType,
  };
}

/**
 * Merge two fingerprint entries that resolve to the same normalized
 * manufacturerName. Keeps the richest metadata and unions modelIds / DPs.
 */
function _mergeFingerprintEntries(base, incoming, baseKey, incomingKey) {
  if (!base) {return incoming;}
  if (!incoming) {return base;}

  const merged = { ...base };

  // Union modelIds
  const modelIds = new Set([
    ...Array.isArray(base.modelIds) ? base.modelIds : [],
    ...Array.isArray(incoming.modelIds) ? incoming.modelIds : [],
  ]);
  if (modelIds.size > 0) {merged.modelIds = [...modelIds];}

  // Merge DPs if present
  if (incoming.dps && typeof incoming.dps === 'object') {
    merged.dps = { ...base.dps || {}, ...incoming.dps };
  }

  // Prefer the more informative powerSource
  const powerRank = { battery: 3, mains: 2, unknown: 1 };
  const baseRank = powerRank[base.powerSource] || 0;
  const incomingRank = powerRank[incoming.powerSource] || 0;
  if (incomingRank > baseRank) {merged.powerSource = incoming.powerSource;}

  // Prefer a concrete type over a generic/needs-assignment placeholder
  if (incoming.type && incoming.type.includes('needs_device_assignment') === false
      && (!merged.type || merged.type.includes('needs_device_assignment'))) {
    merged.type = incoming.type;
  }

  // Track merge provenance
  merged._mergeSources = Array.from(new Set([
    ...base._mergeSources || [baseKey],
    incomingKey,
  ]));

  return merged;
}

/**
 * v9.0.35: Build lowercase -> original key index for O(1) lookups.
 * v9.8.1: Also build a merged case-insensitive fingerprint cache so that
 * divergent casing (e.g. _TZE284_hodyryli vs _TZE284_HODYRYLI) does not
 * silently overwrite data.
 * Called once after lazy-loading; replaces O(n) linear scan.
 * P89: Use TuyaNormalizer (NFKD + accents + lowercase + snake-case).
 */
function _indexFingerprintKeys(keys) {
  if (!_lowercaseIndex || !DEVICE_FINGERPRINTS) {return;}
  for (const key of keys) {
    const normalized = TU.normalize(key);
    const existingKey = _lowercaseIndex.get(normalized);
    if (existingKey && existingKey !== key) {
      _mergedFingerprints[normalized] = _mergeFingerprintEntries(
        _mergedFingerprints[normalized] || DEVICE_FINGERPRINTS[existingKey],
        DEVICE_FINGERPRINTS[key],
        existingKey,
        key,
      );
    } else if (!existingKey) {
      _lowercaseIndex.set(normalized, key);
    }
  }
}

function _buildLowercaseIndex() {
  _lowercaseIndex = new Map();
  _mergedFingerprints = {};
  if (DEVICE_FINGERPRINTS && typeof DEVICE_FINGERPRINTS === 'object') {
    _indexFingerprintKeys(Object.keys(DEVICE_FINGERPRINTS));
  }
}

// ===========================================================================
// UTILITY FUNCTIONS
// ===========================================================================

function getFingerprint(manufacturerName, modelId) {
  try {
    require('../utils/parse-trace').traceDevice('lookup', null, {
      driver: 'fingerprint', mfr: manufacturerName, pid: modelId, dir: 'lookup',
    });
  } catch (_) { /* trace only */ }
  const compound = _lookupCompoundFingerprint(manufacturerName, modelId);
  if (compound) {
    // WHY(P2674 / diag 149bc1a5): exact compound hit must NOT force-load the
    // broad fingerprints JSON during device-storm boot (JsonParse OOM @ ~63MB).
    // Enrich from mfr catalog only when heap is healthy and DB already warm.
    if (DEVICE_FINGERPRINTS !== null && !_isFpLoadPressure()) {
      const fallback = getFingerprint(manufacturerName);
      return { ...fallback || {}, ...compound };
    }
    return compound;
  }

  const db = _ensureLoaded();
  // WHY(P2678): on miss / before heuristic, pull only the mfr's shard (~tens of KB)
  if (manufacturerName) {
    _ensureShardForManufacturer(manufacturerName);
  }
  const mfrLower = TU.normalize(manufacturerName || '');

  // v9.8.1: Use merged fingerprint when divergent case variants exist.
  if (_mergedFingerprints && _mergedFingerprints[mfrLower]) {
    const canonicalKey = _lowercaseIndex.get(mfrLower);
    const base = canonicalKey ? db[canonicalKey] : {};
    return { ...base, ..._mergedFingerprints[mfrLower] };
  }

  // O(1) lookup via pre-built index (v9.0.35)
  if (_lowercaseIndex) {
    const originalKey = _lowercaseIndex.get(mfrLower);
    if (originalKey) {return db[originalKey] || DEVICE_FINGERPRINTS[originalKey];}

    // v9.9.0 (P92): Heuristic fallback - interchangeable TZE prefixes,
    // parasite-tolerant normalization, fuzzy suffix (edit distance <= 2).
    // Runs only after every exact / case-insensitive path missed.
    if (HEURISTIC_ENABLED) {
      _ensureShardsForPrefixVariants(manufacturerName);
      const match = FingerprintMatcher.matchFingerprint(manufacturerName, modelId, db);
      if (match && match.entry) {
        return {
          ...match.entry,
          matchType: match.matchType,
          _matchScore: match.score,
          _matchedKey: match.key,
        };
      }
    }
    return null;
  }
  // Fallback: O(n) scan if index not built (should not happen)
  for (const [key, fp] of Object.entries(db)) {
    if (TU.normalize(key) === mfrLower) {
      return fp;
    }
  }
  return null;
}

function getDriverId(manufacturerName, modelId) {
  // Sacred couple: compound (mfr|pid) always wins when present.
  const compound = _lookupCompoundFingerprint(manufacturerName, modelId);
  if (compound?.driverId) {return compound.driverId;}

  // Mfr-only catalog is ambiguous - one manufacturer can ship many productIds /
  // device names / variants. Only accept when pid is absent OR listed in modelIds.
  const fp = getFingerprint(manufacturerName);
  if (!fp?.driverId) {return null;}
  if (modelId && Array.isArray(fp.modelIds) && fp.modelIds.length > 0) {
    const modelLower = TU.normalize(modelId);
    const listed = fp.modelIds.some((m) => TU.normalize(m) === modelLower);
    if (!listed) {return null;}
  }
  return fp.driverId;
}

function getDPMapping(manufacturerName, modelId) {
  const fp = getFingerprint(manufacturerName, modelId);
  if (!fp || !fp.dps) {return {};}
  const simplified = {};
  for (const [dp, config] of Object.entries(fp.dps)) {
    if (typeof config === 'object' && config.capability) {
      simplified[dp] = config.capability;
    } else if (typeof config === 'string') {
      simplified[dp] = config;
    } else if (typeof config === 'object' && config.name) {
      simplified[dp] = config.name;
    }
  }
  return simplified;
}

function getEnrichedDPMapping(manufacturerName, modelId) {
  const fp = getFingerprint(manufacturerName, modelId);
  return fp ? fp.dps : {};
}

function isBatteryPowered(manufacturerName, modelId) {
  const fp = getFingerprint(manufacturerName, modelId);
  return fp ? fp.powerSource === 'battery' : null;
}

function _eachShardRecord(visit) {
  const db = _ensureLoaded();
  for (const [mfr, fp] of Object.entries(db)) {visit(mfr, fp);}
  if (_isFpLoadPressure() || !_shardsAvailable()) {return;}
  const man = _getShardManifest();
  if (!man || !man.shards) {return;}
  for (const id of Object.keys(man.shards)) {
    if (_loadedShards.has(id)) {continue;}
    const data = _readFingerprintSource(path.join(FP_SHARDS_DIR, `${id}.json`), { maxBytes: SHARD_MAX_BYTES });
    if (!data) {continue;}
    for (const [mfr, fp] of Object.entries(data)) {visit(mfr, fp);}
  }
}

function getFingerprintsForDriver(driverId) {
  const result = [];
  _eachShardRecord((mfr, fp) => {
    if (fp && fp.driverId === driverId) {result.push({ manufacturerName: mfr, ...fp });}
  });
  return result;
}

function getAllManufacturerNames() {
  const names = [];
  _eachShardRecord((mfr) => { names.push(mfr); });
  return names;
}

function setFingerprint(manufacturerName, fingerprint) {
  _ensureLoaded(); // Ensure initialized before mutation
  DEVICE_FINGERPRINTS[manufacturerName] = fingerprint;
  // Rebuild index to include new entry
  if (_lowercaseIndex) {
    _lowercaseIndex.set(TU.normalize(manufacturerName), manufacturerName);
  }
  // P92: drop the heuristic matcher's cached index for this db object
  FingerprintMatcher.invalidateIndex(DEVICE_FINGERPRINTS);
}

function getCapabilities(manufacturerName, modelId) {
  const fp = getFingerprint(manufacturerName, modelId);
  return fp ? fp.capabilities : [];
}

function getClusters(manufacturerName, modelId) {
  const fp = getFingerprint(manufacturerName, modelId);
  return fp ? fp.clusters : [];
}

function getPowerInfo(manufacturerName, modelId) {
  const fp = getFingerprint(manufacturerName, modelId);
  if (!fp) {return null;}
  return { powerSource: fp.powerSource, batteryType: fp.batteryType || null };
}

function getZigbeeReporting(manufacturerName, modelId) {
  const fp = getFingerprint(manufacturerName, modelId);
  return fp ? fp.zigbeeReporting : null;
}

function findByModelId(modelId) {
  const modelLower = TU.normalize(modelId || '');
  const results = [];
  _eachShardRecord((mfr, fp) => {
    if (fp && fp.modelIds && fp.modelIds.some((m) => TU.normalize(m) === modelLower)) {
      results.push({ manufacturerName: mfr, ...fp });
    }
  });
  return results;
}

function convertDPValue(manufacturerName, dpId, rawValue, modelId) {
  const fp = getFingerprint(manufacturerName, modelId);
  if (!fp || !fp.dps || !fp.dps[dpId]) {return rawValue;}
  const dpConfig = fp.dps[dpId];
  if (typeof dpConfig !== 'object') {return rawValue;}
  switch (dpConfig.converter) {
  case 'divideBy10': return typeof rawValue === 'number' ? rawValue / 10 : rawValue;
  case 'divideBy100': return typeof rawValue === 'number' ? rawValue / 100 : rawValue;
  case 'boolean': return Boolean(rawValue);
  case 'raw': default: return rawValue;
  }
}

function getStatistics() {
  const db = _ensureLoaded();
  const stats = { total: 0, byType: {}, byPowerSource: {}, byDriver: {} };
  for (const [mfr, fp] of Object.entries(db)) {
    stats.total++;
    stats.byType[fp.type] = (stats.byType[fp.type] || 0) + 1;
    stats.byPowerSource[fp.powerSource] = (stats.byPowerSource[fp.powerSource] || 0) + 1;
    stats.byDriver[fp.driverId] = (stats.byDriver[fp.driverId] || 0) + 1;
  }
  return stats;
}

module.exports = {
  get DEVICE_FINGERPRINTS() { return _ensureLoaded(); },
  _ensureLoaded,
  getFingerprint,
  getDriverId,
  getDPMapping,
  getEnrichedDPMapping,
  isBatteryPowered,
  getFingerprintsForDriver,
  getAllManufacturerNames,
  setFingerprint,
  getCapabilities,
  getClusters,
  getPowerInfo,
  getZigbeeReporting,
  findByModelId,
  convertDPValue,
  getStatistics,
  // P2678 test/CI hooks
  _ensureShardForManufacturer,
  _shardsAvailable,
  evictShardsUnderPressure,
  runtimeBudgetSnapshot,
  FP_SHARDS_DIR,
};

function runtimeBudgetSnapshot() {
  let cache = { size: 0, high: 0, cap: 0, evict: 0 };
  try { cache = require('../performance/IntelligentLazyLoad').lazyCacheStats(); } catch (_) { /* counters stay zero */ }
  return {
    shards: _loadedShards.size,
    shardHigh: _shardHigh,
    shardCap: MAX_LOADED_SHARDS,
    cache: cache.size | 0,
    cacheHigh: cache.high | 0,
    cacheCap: cache.cap | 0,
    cacheEvict: cache.evict | 0,
  };
}

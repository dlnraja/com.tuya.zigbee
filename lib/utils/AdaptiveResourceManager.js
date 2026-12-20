'use strict';

const os = require('os');
const { nativeSetInterval, nativeClearInterval } = require('./nativeTimer'); // P3068
const { safeMemoryUsage } = require('./safeMemoryUsage');

/**
 * P3650: Adaptive CPU, memory, and event-loop resource manager with Homey Pro mini profile.
 *
 * Detects constrained hardware (Homey Pro mini: 1 GB RAM / <= 1.5 GiB totalmem, <= 2 CPUs,
 * or HOMEY_MINI=1), listens for Homey `cpuwarn` events, monitors event-loop lag and RSS/heap
 * pressure, scales throttle/poll/cache parameters dynamically, and invokes registered cache
 * pruners before Homey kills the app.
 */

const LEVELS = Object.freeze(['normal', 'elevated', 'high', 'critical']);
const MINI_TOTALMEM_BYTES = 1.5 * 1024 * 1024 * 1024; // 1.5 GiB catches 1 GB Homey Pro mini

const MINI_THRESHOLDS = Object.freeze({
  rssMB: Object.freeze({ elevated: 50, high: 62, critical: 75 }),
  heapMB: Object.freeze({ elevated: 30, high: 42, critical: 55 }),
});

const STANDARD_THRESHOLDS = Object.freeze({
  rssMB: Object.freeze({ elevated: 90, high: 120, critical: 145 }),
  heapMB: Object.freeze({ elevated: 45, high: 60, critical: 75 }),
});

const DEFAULT_LAG_INTERVAL_MS = 5000;
const LAG_ELEVATED_MS = 150;
const LAG_CRITICAL_MS = 400;
const DEFAULT_CPUWARN_COOLDOWN_MS = 5 * 60 * 1000; // 5 min
const LAG_ELEVATED_COOLDOWN_MS = 60 * 1000;        // 1 min hysteresis
const LAG_CRITICAL_COOLDOWN_MS = 120 * 1000;       // 2 min hysteresis
const DEFAULT_PRUNE_COOLDOWN_MS = 15 * 1000;       // at most once per 15s unless forced
const MAX_PRUNERS = 32;

function levelRank(lvl) {
  const idx = LEVELS.indexOf(lvl);
  return idx >= 0 ? idx : 0;
}

function maxLevel(a, b) {
  return levelRank(a) >= levelRank(b) ? a : b;
}

function gradeMetric(val, t) {
  if (!Number.isFinite(val) || val <= 0 || !t) { return 'normal'; }
  if (val >= t.critical) { return 'critical'; }
  if (val >= t.high) { return 'high'; }
  if (val >= t.elevated) { return 'elevated'; }
  return 'normal';
}

class AdaptiveResourceManager {
  constructor(opts = {}) {
    this._totalMemBytesOpt = Number.isFinite(opts.totalMemBytes) ? opts.totalMemBytes : null;
    this._cpuCountOpt = Number.isFinite(opts.cpuCount) ? opts.cpuCount : null;
    this._memoryUsageFn = typeof opts.memoryUsageFn === 'function' ? opts.memoryUsageFn : safeMemoryUsage;
    this._nowFn = typeof opts.nowFn === 'function' ? opts.nowFn : Date.now;
    this._env = opts.env || null;
    this._lagIntervalMs = Number(opts.lagIntervalMs) > 0 ? Number(opts.lagIntervalMs) : DEFAULT_LAG_INTERVAL_MS;
    this._cpuwarnCooldownMs = Number(opts.cpuwarnCooldownMs) > 0 ? Number(opts.cpuwarnCooldownMs) : DEFAULT_CPUWARN_COOLDOWN_MS;
    this._pruneCooldownMs = Number(opts.pruneCooldownMs) >= 0 ? Number(opts.pruneCooldownMs) : DEFAULT_PRUNE_COOLDOWN_MS;

    this._homey = null;
    this._log = null;
    this._lagTimer = null;
    this._lastTickAt = 0;
    this._lastLagMs = 0;
    this._onCpuWarnBound = null;

    this._pressureLevel = 'normal';
    this._cpuWarnUntil = 0;
    this._lagElevatedUntil = 0;
    this._lagCriticalUntil = 0;
    this._lastPruneAt = 0;
    this._lastSample = null;

    this._pruners = []; // { name, fn }
    this.stats = {
      samples: 0,
      cpuwarns: 0,
      lagSpikes: 0,
      prunes: 0,
      pruneErrors: 0,
    };
  }

  _getTotalMemBytes() {
    if (this._totalMemBytesOpt !== null) { return this._totalMemBytesOpt; }
    try { return os.totalmem(); } catch (_e) { return 2 * 1024 * 1024 * 1024; }
  }

  _getCpuCount() {
    if (this._cpuCountOpt !== null) { return this._cpuCountOpt; }
    try {
      const list = os.cpus();
      return Array.isArray(list) && list.length > 0 ? list.length : 4;
    } catch (_e) {
      return 4;
    }
  }

  isConstrainedHardware() {
    const envObj = this._env || process.env;
    if (envObj && envObj.HOMEY_MINI === '1') { return true; }
    if (envObj && envObj.HOMEY_MINI === '0') { return false; }
    if (this._getTotalMemBytes() <= MINI_TOTALMEM_BYTES) { return true; }
    if (this._getCpuCount() <= 2) { return true; }
    return false;
  }

  get isHomeyMini() {
    return this.isConstrainedHardware();
  }

  getThresholds() {
    return this.isConstrainedHardware() ? MINI_THRESHOLDS : STANDARD_THRESHOLDS;
  }

  attach(homey, opts = {}) {
    this.destroy();
    this._homey = homey || null;
    this._log = typeof opts.log === 'function' ? opts.log : null;

    if (this._homey && typeof this._homey.on === 'function') {
      this._onCpuWarnBound = () => this.onCpuWarn();
      try { this._homey.on('cpuwarn', this._onCpuWarnBound); } catch (_e) { /* soft */ }
    }

    this._lastTickAt = this._nowFn();
    const tick = () => this._onLagTick();
    try {
      if (this._homey && typeof this._homey.setInterval === 'function') {
        this._lagTimer = this._homey.setInterval(tick, this._lagIntervalMs);
      } else {
        this._lagTimer = nativeSetInterval(tick, this._lagIntervalMs);
      }
      if (this._lagTimer && typeof this._lagTimer.unref === 'function') {
        this._lagTimer.unref();
      }
    } catch (_e) {
      this._lagTimer = null;
    }

    this.sample();
    if (this._log) {
      try {
        const prof = this.getProfile();
        this._log(`[ARM] Attached (profile=${prof.isHomeyMini ? 'homey-pro-mini' : 'standard'}, totalMem=${prof.totalMemMB}MB, cpus=${prof.cpuCount}, pressure=${prof.pressureLevel})`);
      } catch (_e) { /* soft */ }
    }
    return this;
  }

  destroy() {
    const t = this._lagTimer;
    this._lagTimer = null;
    if (t) {
      try { if (this._homey && typeof this._homey.clearInterval === 'function') { this._homey.clearInterval(t); } } catch (_e) { /* soft */ }
      try { nativeClearInterval(t); } catch (_e) { /* soft */ }
    }
    if (this._homey && this._onCpuWarnBound) {
      try {
        if (typeof this._homey.removeListener === 'function') {
          this._homey.removeListener('cpuwarn', this._onCpuWarnBound);
        } else if (typeof this._homey.off === 'function') {
          this._homey.off('cpuwarn', this._onCpuWarnBound);
        }
      } catch (_e) { /* soft */ }
    }
    this._onCpuWarnBound = null;
    this._homey = null;
  }

  _onLagTick() {
    const now = this._nowFn();
    const drift = Math.max(0, (now - this._lastTickAt) - this._lagIntervalMs);
    this._lastTickAt = now;
    this._lastLagMs = drift;
    this.recordEventLoopLag(drift, now);
    this.sample();
  }

  recordEventLoopLag(driftMs, nowOverride) {
    const now = Number.isFinite(nowOverride) ? nowOverride : this._nowFn();
    if (!Number.isFinite(driftMs) || driftMs < 0) { return this._pressureLevel; }
    this._lastLagMs = driftMs;
    if (driftMs > LAG_CRITICAL_MS) {
      this.stats.lagSpikes++;
      this._lagCriticalUntil = Math.max(this._lagCriticalUntil, now + LAG_CRITICAL_COOLDOWN_MS);
    } else if (driftMs > LAG_ELEVATED_MS) {
      this.stats.lagSpikes++;
      this._lagElevatedUntil = Math.max(this._lagElevatedUntil, now + LAG_ELEVATED_COOLDOWN_MS);
    }
    return this._evaluateLevel(now, this._lastSample);
  }

  onCpuWarn() {
    const now = this._nowFn();
    this.stats.cpuwarns++;
    this._cpuWarnUntil = now + this._cpuwarnCooldownMs;
    this._pressureLevel = 'critical';
    if (this._log) {
      try { this._log('[ARM] Homey cpuwarn received -> critical pressure for 5m + pruning caches'); } catch (_e) { /* soft */ }
    }
    this.triggerPrune('cpuwarn', true);
    return this._pressureLevel;
  }

  sample() {
    try {
      const now = this._nowFn();
      this.stats.samples++;
      let mem = null;
      try { mem = this._memoryUsageFn(); } catch (_e) { mem = null; }
      const heapMB = mem && Number.isFinite(mem.heapUsed) ? mem.heapUsed / 1048576 : 0;
      const rssMB = mem && Number.isFinite(mem.rss) ? mem.rss / 1048576 : 0;
      this._lastSample = {
        at: now,
        heapMB: Math.round(heapMB * 10) / 10,
        rssMB: Math.round(rssMB * 10) / 10,
      };
      const prev = this._pressureLevel;
      const next = this._evaluateLevel(now, this._lastSample);
      if (levelRank(next) >= levelRank('high')) {
        const escalated = levelRank(next) > levelRank(prev);
        this.triggerPrune(next, escalated);
      }
      return this._pressureLevel;
    } catch (_e) {
      return this._pressureLevel;
    }
  }

  _evaluateLevel(now, sample) {
    const thresholds = this.getThresholds();
    let lvl = 'normal';
    if (sample) {
      lvl = maxLevel(lvl, gradeMetric(sample.rssMB, thresholds.rssMB));
      lvl = maxLevel(lvl, gradeMetric(sample.heapMB, thresholds.heapMB));
    }
    if (now < this._cpuWarnUntil || now < this._lagCriticalUntil) {
      lvl = maxLevel(lvl, 'critical');
    } else if (now < this._lagElevatedUntil) {
      lvl = maxLevel(lvl, 'elevated');
    }
    this._pressureLevel = lvl;
    return lvl;
  }

  getPressureLevel() {
    const now = this._nowFn();
    return this._evaluateLevel(now, this._lastSample);
  }

  getThrottleMultiplier() {
    const lvl = this.getPressureLevel();
    if (lvl === 'critical') { return 4; }
    if (lvl === 'high') { return 3; }
    if (lvl === 'elevated') { return 2; }
    return this.isConstrainedHardware() ? 1.5 : 1;
  }

  getMaxBootConcurrency() {
    if (this.isConstrainedHardware()) { return 1; }
    return this.getPressureLevel() === 'normal' ? 2 : 1;
  }

  getCacheCap(baseCap) {
    const cap = Number(baseCap);
    if (!Number.isFinite(cap) || cap <= 0) { return 16; }
    const lvl = this.getPressureLevel();
    let factor = 1;
    if (lvl === 'critical') {
      factor = 0.25;
    } else if (lvl === 'high' || lvl === 'elevated') {
      factor = 0.4;
    } else if (this.isConstrainedHardware()) {
      factor = 0.6;
    }
    return Math.max(16, Math.floor(cap * factor));
  }

  getPollInterval(baseMs) {
    const ms = Number(baseMs);
    if (!Number.isFinite(ms) || ms <= 0) { return 0; }
    return Math.round(ms * this.getThrottleMultiplier());
  }

  registerCachePruner(name, fn) {
    if (typeof fn !== 'function' || !name) { return false; }
    const key = String(name).slice(0, 48);
    const existing = this._pruners.find((p) => p.name === key);
    if (existing) {
      existing.fn = fn;
      return true;
    }
    if (this._pruners.length >= MAX_PRUNERS) { return false; }
    this._pruners.push({ name: key, fn });
    return true;
  }

  unregisterCachePruner(name) {
    const key = String(name || '');
    const before = this._pruners.length;
    this._pruners = this._pruners.filter((p) => p.name !== key);
    return this._pruners.length !== before;
  }

  triggerPrune(reason = 'manual', force = false) {
    const now = this._nowFn();
    if (!force && this._lastPruneAt && (now - this._lastPruneAt) < this._pruneCooldownMs) {
      return { ran: 0, errors: 0, skipped: true };
    }
    this._lastPruneAt = now;
    let ran = 0;
    let errors = 0;
    for (const p of this._pruners) {
      try {
        p.fn(reason);
        ran++;
        this.stats.prunes++;
      } catch (_e) {
        errors++;
        this.stats.pruneErrors++;
      }
    }
    return { ran, errors, skipped: false };
  }

  getProfile() {
    const constrained = this.isConstrainedHardware();
    const pressureLevel = this.getPressureLevel();
    return {
      isHomeyMini: constrained,
      constrained,
      totalMemMB: Math.round(this._getTotalMemBytes() / 1048576),
      cpuCount: this._getCpuCount(),
      pressureLevel,
      throttleMultiplier: this.getThrottleMultiplier(),
      maxBootConcurrency: this.getMaxBootConcurrency(),
      thresholds: this.getThresholds(),
      lastSample: this._lastSample,
      lastLagMs: this._lastLagMs,
      prunerCount: this._pruners.length,
      stats: Object.assign({}, this.stats),
    };
  }
}

let _shared = null;
function shared() {
  if (!_shared) { _shared = new AdaptiveResourceManager(); }
  return _shared;
}

function _resetShared() {
  if (_shared) { _shared.destroy(); }
  _shared = null;
}

module.exports = {
  AdaptiveResourceManager,
  shared,
  _resetShared,
  MINI_TOTALMEM_BYTES,
  MINI_THRESHOLDS,
  STANDARD_THRESHOLDS,
  attach: (homey, opts) => shared().attach(homey, opts),
  destroy: () => shared().destroy(),
  sample: () => shared().sample(),
  onCpuWarn: () => shared().onCpuWarn(),
  getProfile: () => shared().getProfile(),
  isConstrainedHardware: () => shared().isConstrainedHardware(),
  getPressureLevel: () => shared().getPressureLevel(),
  getThrottleMultiplier: () => shared().getThrottleMultiplier(),
  getMaxBootConcurrency: () => shared().getMaxBootConcurrency(),
  getCacheCap: (baseCap) => shared().getCacheCap(baseCap),
  getPollInterval: (baseMs) => shared().getPollInterval(baseMs),
  registerCachePruner: (name, fn) => shared().registerCachePruner(name, fn),
  unregisterCachePruner: (name) => shared().unregisterCachePruner(name),
  triggerPrune: (reason, force) => shared().triggerPrune(reason, force),
};

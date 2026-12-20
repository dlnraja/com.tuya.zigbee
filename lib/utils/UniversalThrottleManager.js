'use strict';
const { nativeSetInterval, nativeClearInterval } = require('./nativeTimer'); // P3068 / P3650

/**
 * UniversalThrottleManager - v5.7.36
 * 
 * Provides consistent throttling, debouncing, and deduplication
 * across all device handlers to prevent log flooding and duplicate triggers.
 * 
 * Features:
 * - Per-capability value deduplication (same value won't trigger twice)
 * - Configurable throttle windows per capability type
 * - Global log throttling to prevent console spam
 * - Flow trigger deduplication
 */

// Singleton instance for global throttle state
const globalState = {
  // Per-device capability value cache: { deviceId: { capabilityId: { value, timestamp } } }
  capabilityCache: new Map(),
  
  // Per-device flow trigger cache: { deviceId: { flowId: timestamp } }
  flowTriggerCache: new Map(),
  
  // Log throttle cache: { logKey: timestamp }
  logCache: new Map(),
  
  // v5.13.1: TX/RX tracking for flood prevention
  // Per-device TX counter: { deviceId: { count, windowStart, blocked } }
  txTracker: new Map(),
  
  // Per-device RX counter: { deviceId: { count, windowStart } }
  rxTracker: new Map(),
  
  // Cleanup interval
  cleanupInterval: null,
};

// v5.13.1: TX/RX limits per time window (prevent Zigbee flooding)
// v5.14.0: Per-device-type limits - battery devices get stricter caps
const TX_RX_LIMITS = {
  mains: { txPerMinute: 30, rxPerMinute: 120 },   // Mains-powered switches/plugs
  battery: { txPerMinute: 10, rxPerMinute: 30 },   // Battery sensors - conserve airtime
  router: { txPerMinute: 30, rxPerMinute: 120 },   // Zigbee routers (repeaters)
  // WHY(P2389): Tuya mmWave/presence radars firmware-spam ~150-200 msg/min (Z2M#14742).
  // Higher RX budget avoids false "flooding" Homey alerts while DP coalesce still protects CPU.
  radar: { txPerMinute: 20, rxPerMinute: 250 },
  burstWindow: 5000,    // Burst detection window (5 seconds)
  burstLimit: 10,       // Max commands in burst window
  cooldownMs: 30000,    // Cooldown when limit exceeded
};

// Default throttle windows (ms)
const THROTTLE_WINDOWS = {
  // Sensor values - allow updates every 5 seconds
  measure_temperature: 5000,
  measure_humidity: 5000,
  // WHY(P3649 / forum #2343): sound sensors stream 3-4 Hz dB updates on DP1
  measure_noise: 4000,
  // WHY(P2740 / GH#550): was 5000 - light-off lux + walk-away distance felt laggy
  measure_luminance: 400,
  measure_battery: 60000,  // Battery only every minute
  measure_power: 2000,
  measure_voltage: 5000,
  measure_current: 5000,
  // P3650: explicit throttle windows for analog sensor capabilities
  measure_co2: 5000,
  measure_pm25: 5000,
  measure_pm10: 5000,
  measure_voc: 5000,
  measure_pressure: 5000,
  measure_distance: 3000,
  meter_power: 5000,
  measure_ultraviolet: 5000,
  measure_water: 3000,
  measure_wind_strength: 3000,
  measure_rain: 5000,
  // WHY(P2389): clrdrnya/MTG distance DP spam - coalesce harder than generic sensors
  // WHY(P2740): ceiling gkfbdvyx needs snappy distance (was 5000)
  'measure_luminance.distance': 200,
  
  // Alarms - immediate but dedupe same value
  alarm_motion: 500,
  alarm_contact: 500,
  alarm_water: 500,
  alarm_smoke: 500,
  alarm_generic: 500,
  
  // Switch states - fast response
  onoff: 300,
  dim: 500,
  
  // Default for unknown capabilities
  default: 1000,
};

// Log throttle - same log message limited to once per interval
const LOG_THROTTLE_MS = 5000;

/**
 * Get throttle window for a capability
 */
function _getPressureMultiplier() {
  try {
    const mult = require('./AdaptiveResourceManager').getThrottleMultiplier();
    return Number.isFinite(mult) && mult >= 1 ? mult : 1;
  } catch (_e) {
    return 1;
  }
}

function getThrottleWindow(capabilityId) {
  let base = THROTTLE_WINDOWS.default;
  // Check exact match first
  if (THROTTLE_WINDOWS[capabilityId]) {
    base = THROTTLE_WINDOWS[capabilityId];
  } else {
    // Check prefix matches
    for (const [prefix, window] of Object.entries(THROTTLE_WINDOWS)) {
      if (capabilityId.startsWith(prefix)) {
        base = window;
        break;
      }
    }
  }
  return Math.round(base * _getPressureMultiplier());
}

/**
 * Check if capability value should be updated (not duplicate or throttled)
 * 
 * @param {string} deviceId - Unique device identifier
 * @param {string} capabilityId - Capability ID
 * @param {any} value - New value to set
 * @param {Object} options - Options
 * @param {number} options.throttleMs - Override throttle window
 * @param {boolean} options.forceDedupe - Only dedupe, don't throttle
 * @returns {{ shouldUpdate: boolean, reason: string }}
 */
function shouldUpdateCapability(deviceId, capabilityId, value, options = {}) {
  const now = Date.now();
  const throttleMs = options.throttleMs || getThrottleWindow(capabilityId);
  
  // Get or create device cache
  if (!globalState.capabilityCache.has(deviceId)) {
    globalState.capabilityCache.set(deviceId, new Map());
  }
  const deviceCache = globalState.capabilityCache.get(deviceId);
  
  // Get last value/time for this capability
  const lastEntry = deviceCache.get(capabilityId);
  
  if (lastEntry) {
    const timeSinceLastUpdate = now - lastEntry.timestamp;
    
    // Value deduplication - same value within throttle window
    if (lastEntry.value === value && timeSinceLastUpdate < throttleMs) {
      return { 
        shouldUpdate: false, 
        reason: `duplicate_value (${value}, ${timeSinceLastUpdate}ms ago)` 
      };
    }
    
    // Time throttle (unless forceDedupe which only checks value)
    if (!options.forceDedupe && timeSinceLastUpdate < throttleMs) {
      // Allow if value changed significantly for numeric values
      if (typeof value === 'number' && typeof lastEntry.value === 'number') {
        const percentChange = Math.abs((value - lastEntry.value) / (lastEntry.value || 1)) * 100;
        // Allow >5% change even within throttle window
        if (percentChange < 5) {
          return { 
            shouldUpdate: false, 
            reason: `throttled (${timeSinceLastUpdate}ms < ${throttleMs}ms, change=${percentChange.toFixed(1)}%)` 
          };
        }
      } else {
        return { 
          shouldUpdate: false, 
          reason: `throttled (${timeSinceLastUpdate}ms < ${throttleMs}ms)` 
        };
      }
    }
  }
  
  // Update cache
  deviceCache.set(capabilityId, { value, timestamp: now });
  
  return { shouldUpdate: true, reason: 'ok' };
}

/**
 * Check if flow trigger should fire (not duplicate)
 * 
 * @param {string} deviceId - Unique device identifier
 * @param {string} flowId - Flow card ID
 * @param {number} dedupeMs - Deduplication window (default 500ms)
 * @returns {boolean} - True if should trigger
 */
function shouldTriggerFlow(deviceId, flowId, dedupeMs = 500) {
  const now = Date.now();
  
  // Get or create device cache
  if (!globalState.flowTriggerCache.has(deviceId)) {
    globalState.flowTriggerCache.set(deviceId, new Map());
  }
  const deviceCache = globalState.flowTriggerCache.get(deviceId);
  
  const lastTrigger = deviceCache.get(flowId);
  
  if (lastTrigger && (now - lastTrigger) < dedupeMs) {
    return false; // Duplicate trigger
  }
  
  deviceCache.set(flowId, now);
  return true;
}

/**
 * Check if log should be shown (not spamming)
 * 
 * @param {string} logKey - Unique key for this log type
 * @param {number} throttleMs - Throttle window (default 5000ms)
 * @returns {boolean} - True if should log
 */
function shouldLog(logKey, throttleMs = LOG_THROTTLE_MS) {
  const now = Date.now();
  const lastLog = globalState.logCache.get(logKey);
  
  if (lastLog && (now - lastLog) < throttleMs) {
    return false;
  }
  
  globalState.logCache.set(logKey, now);
  return true;
}

/**
 * Clear cache for a device (call on device delete)
 */
function clearDeviceCache(deviceId) {
  globalState.capabilityCache.delete(deviceId);
  globalState.flowTriggerCache.delete(deviceId);
}

/**
 * Cleanup old entries (run periodically)
 */
function cleanup() {
  const now = Date.now();
  const maxAge = 300000; // 5 minutes
  
  // Clean capability cache
  for (const [deviceId, deviceCache] of globalState.capabilityCache.entries()) {
    for (const [capId, entry] of deviceCache.entries()) {
      if (now - entry.timestamp > maxAge) {
        deviceCache.delete(capId);
      }
    }
    if (deviceCache.size === 0) {
      globalState.capabilityCache.delete(deviceId);
    }
  }
  
  // Clean flow trigger cache
  for (const [deviceId, deviceCache] of globalState.flowTriggerCache.entries()) {
    for (const [flowId, timestamp] of deviceCache.entries()) {
      if (now - timestamp > maxAge) {
        deviceCache.delete(flowId);
      }
    }
    if (deviceCache.size === 0) {
      globalState.flowTriggerCache.delete(deviceId);
    }
  }
  
  // Clean log cache
  for (const [logKey, timestamp] of globalState.logCache.entries()) {
    if (now - timestamp > maxAge) {
      globalState.logCache.delete(logKey);
    }
  }

  // P3389: TX/RX trackers are keyed by device id and were never pruned. Above TRACKER_SOFT_CAP
  // ids (far more than one home has), drop entries idle for maxAge and not in a TX cooldown;
  // their 60 s window had expired anyway, so no rate decision changes.
  pruneIdleTrackers(globalState.txTracker, now, maxAge);
  pruneIdleTrackers(globalState.rxTracker, now, maxAge);
}

const TRACKER_SOFT_CAP = 256;
function pruneIdleTrackers(map, now, maxAge, cap = TRACKER_SOFT_CAP) {
  if (!map || map.size <= cap) { return 0; }
  let dropped = 0;
  for (const [id, t] of map.entries()) {
    if (map.size <= cap) { break; }
    const cooling = t && t.blocked && now < t.blockedUntil;
    if (!cooling && t && now - t.windowStart > maxAge) { map.delete(id); dropped++; }
  }
  return dropped;
}

// Start cleanup interval if not already running
// v9.0.77 / P3650: unref'd module-level interval with explicit stopCleanup() teardown.
function startCleanup() {
  if (!globalState.cleanupInterval) {
    globalState.cleanupInterval = nativeSetInterval(cleanup, 60000); // Every minute
    if (globalState.cleanupInterval && globalState.cleanupInterval.unref) {
      globalState.cleanupInterval.unref();
    }
  }
  return globalState.cleanupInterval;
}

function stopCleanup() {
  if (globalState.cleanupInterval) {
    try { nativeClearInterval(globalState.cleanupInterval); } catch (_e) { /* soft */ }
    globalState.cleanupInterval = null;
  }
}

startCleanup();

// P3650: register cache pruner with AdaptiveResourceManager (safe lazy hook).
try {
  const arm = require('./AdaptiveResourceManager');
  if (arm && typeof arm.registerCachePruner === 'function') {
    arm.registerCachePruner('universal-throttle-manager', (reason) => {
      cleanup();
      if (reason === 'cpuwarn' || reason === 'critical') {
        globalState.logCache.clear();
        globalState.flowTriggerCache.clear();
      }
    });
  }
} catch (_e) { /* soft */ }

/**
 * Create a throttled version of a function
 * 
 * @param {Function} fn - Function to throttle
 * @param {number} wait - Throttle window in ms
 * @returns {Function} - Throttled function
 */
function throttle(fn, wait) {
  let lastCall = 0;
  let lastResult;
  
  return function throttled(...args) {
    const now = Date.now();
    if (now - lastCall >= wait) {
      lastCall = now;
      lastResult = fn.apply(this, args);
    }
    return lastResult;
  };
}

/**
 * Create a debounced version of a function
 * 
 * @param {Function} fn - Function to debounce
 * @param {number} wait - Debounce window in ms
 * @returns {Function} - Debounced function
 */
function debounce(fn, wait) {
  let timeout;
  
  return function debounced(...args) {
    clearTimeout(timeout);
    timeout = this.homey.setTimeout(() => {
      if (this._destroyed) {return;}
      fn.apply(this, args);
    }, wait);
  };
}

/**
 * Get limits for a device type
 * @param {string} deviceType - 'mains', 'battery', 'router', or 'radar'
 * @returns {{ txPerMinute: number, rxPerMinute: number }}
 */
function getLimitsForType(deviceType) {
  return TX_RX_LIMITS[deviceType] || TX_RX_LIMITS.mains;
}

/**
 * WHY(P2389): mmWave/presence radar drivers are a known Tuya firmware flood class.
 * @param {string} driverId
 * @returns {boolean}
 */
function isRadarFloodDriver(driverId) {
  const id = String(driverId || '').toLowerCase();
  return /presence_sensor_radar|sensor_presence_radar|motion_sensor_radar|pir_mmwave|sensor_illuminance_presence/.test(id);
}

/**
 * WHY(P2401 / VicHY #2224-#2226): after app update, driver.id can lag while mmWave
 * already floods (~200 msg/min). Also match mfr / distance cap / floodCalm flag.
 * @param {{ driverId?: string, manufacturerName?: string, hasDistanceCap?: boolean, floodCalm?: boolean }} [hints]
 * @returns {boolean}
 */
function isRadarFloodContext(hints = {}) {
  if (isRadarFloodDriver(hints.driverId)) {return true;}
  if (hints.floodCalm === true) {return true;}
  if (hints.hasDistanceCap === true) {return true;}
  const mfr = String(hints.manufacturerName || '').toLowerCase();
  // Chatty Tuya mmWave families (Z2M#14742 / clrdrnya MTG235)
  return /clrdrnya|sbyx0lm6|gkfbdvyx|laokfqwu|qasjif9e|ijx3oktb|ztq6wn4r|sxm7l9ub/.test(mfr);
}

// v5.14.0: Per-device concurrency semaphore - limits concurrent TX commands
const _semaphoreState = new Map(); // deviceId -> { active: number, queue: Array }

/**
 * v5.14.0: Acquire a TX concurrency slot for a device (max 2 concurrent)
 * @param {string} deviceId
 * @returns {boolean} true if acquired, false if limit reached
 */
function acquireTxSemaphore(deviceId) {
  if (!_semaphoreState.has(deviceId)) {
    _semaphoreState.set(deviceId, { active: 0 });
  }
  const s = _semaphoreState.get(deviceId);
  if (s.active >= 2) {
    return false;
  }
  s.active++;
  return true;
}

/**
 * v5.14.0: Release a TX concurrency slot for a device
 * @param {string} deviceId
 */
function releaseTxSemaphore(deviceId) {
  const s = _semaphoreState.get(deviceId);
  if (s && s.active > 0) {
    s.active--;
  }
  // P3389: an idle slot holds no state; dropping it keeps the map at in-flight devices only
  // (deleted / re-paired device ids no longer accumulate for the life of the app).
  if (s && s.active === 0) { _semaphoreState.delete(deviceId); }
}

/**
 * v5.14.0: Get current concurrency count for a device
 * @param {string} deviceId
 * @returns {number}
 */
function getTxConcurrency(deviceId) {
  const s = _semaphoreState.get(deviceId);
  return s ? s.active : 0;
}

/**
 * Get statistics for debugging
 */
function trackTx(deviceId, deviceType) {
  const now = Date.now();
  const limits = getLimitsForType(deviceType);
  if (!globalState.txTracker.has(deviceId)) {
    globalState.txTracker.set(deviceId, { count: 0, windowStart: now, blocked: false, blockedUntil: 0, deviceType: deviceType || 'mains' });
  }
  const t = globalState.txTracker.get(deviceId);
  // Update deviceType if provided (may change after first detection)
  if (deviceType) { t.deviceType = deviceType; }
  if (t.blocked && now < t.blockedUntil) {return { allowed: false, reason: 'cooldown' };}
  if (t.blocked) { t.blocked = false; t.count = 0; t.windowStart = now; }
  if (now - t.windowStart > 60000) { t.count = 0; t.windowStart = now; }
  t.count++;
  if (t.count > limits.txPerMinute) {
    t.blocked = true; t.blockedUntil = now + TX_RX_LIMITS.cooldownMs;
    return { allowed: false, reason: 'rate_limit' };
  }
  return { allowed: true, count: t.count };
}

function trackRx(deviceId, deviceType) {
  const now = Date.now();
  const limits = getLimitsForType(deviceType);
  if (!globalState.rxTracker.has(deviceId)) {
    globalState.rxTracker.set(deviceId, { count: 0, windowStart: now, deviceType: deviceType || 'mains' });
  }
  const t = globalState.rxTracker.get(deviceId);
  if (deviceType) { t.deviceType = deviceType; }
  if (now - t.windowStart > 60000) { t.count = 0; t.windowStart = now; }
  t.count++;
  return { count: t.count, exceeded: t.count > limits.rxPerMinute };
}

function getStats() {
  return {
    deviceCount: globalState.capabilityCache.size,
    flowCacheCount: globalState.flowTriggerCache.size,
    logCacheCount: globalState.logCache.size,
    txTrackerCount: globalState.txTracker.size,
    rxTrackerCount: globalState.rxTracker.size,
    semaphoreActiveCount: _semaphoreState.size,
  };
}

module.exports = {
  shouldUpdateCapability,
  shouldTriggerFlow,
  shouldLog,
  clearDeviceCache,
  cleanup,
  startCleanup,
  stopCleanup,
  throttle,
  trackTx,
  trackRx,
  isRadarFloodDriver,
  isRadarFloodContext,
  TX_RX_LIMITS,
  debounce,
  getStats,
  getThrottleWindow,
  THROTTLE_WINDOWS,
  getLimitsForType,
  acquireTxSemaphore,
  releaseTxSemaphore,
  getTxConcurrency,
  pruneIdleTrackers,
};

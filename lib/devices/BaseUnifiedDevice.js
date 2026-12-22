'use strict';

const { safeFlowCard } = require('../flow/FlowCardPresence');
const { lazy } = require('../utils/lazyRequire');

const TuyaZigbeeDevice = require('../tuya/TuyaZigbeeDevice');
const { CLUSTER } = require('zigbee-clusters');
const { assertZCLNode } = require('../util/index');
const { configureReportingWithRetry } = require('../utils/ZigbeeRetry');
const { CONFIGS: REPORTING } = require('../constants/REPORTING_CONFIGS');
const { safeReadCluster, safeConfigureReporting, safeBindCluster, getCluster } = require('../utils/clusterUtils');
const { safeSetTimeout, safeClearTimeout, isDestroyed } = require('../utils/safe-timers');
const DiagnosticEngine = require('../DiagnosticEngine');
const BatteryManager = require('../battery/BatteryManager');
const BatteryReportingManager = require('../utils/battery-reporting-manager');
const PowerManager = require('../managers/PowerManager');
const ZigbeeHelpers = require('../zigbee/ZigbeeHelpers');
const ZigbeeTimeout = require('../zigbee/ZigbeeTimeout');
const { isSleepyBattery } = require('../zigbee/sleepyBattery'); // P3668
const ReportingConfig = require('../utils/ReportingConfig');
const IASZoneManager = require('../managers/IASZoneManager');
const MultiEndpointManager = require('../managers/MultiEndpointManager');
const TuyaEF00Manager = lazy(() => require('../tuya/TuyaEF00Manager'), { name: 'TuyaEF00Manager' }); // P2931 lazy
const { applyTS0601EmergencyFix } = require('../tuya/TS0601_EMERGENCY_FIX');
const { ensureManufacturerSettings, getManufacturerName, getModelId } = require('../helpers/ManufacturerNameHelper');
const IntelligentProtocolRouter = lazy(() => require('../protocol/IntelligentProtocolRouter'), { name: 'IntelligentProtocolRouter' }); // P2931 lazy
const TuyaSyncManager = lazy(() => require('../tuya/TuyaSyncManager'), { name: 'TuyaSyncManager' }); // P2931 lazy
const MultiEndpointCommandListener = lazy(() => require('../zigbee/MultiEndpointCommandListener'), { name: 'MultiEndpointCommandListener' }); // P2931 lazy
const DynamicCapabilityManager = lazy(() => require('../managers/DynamicCapabilityManager'), { name: 'DynamicCapabilityManager' }); // P2931 lazy
const UniversalVariantManager = require('../managers/UniversalVariantManager');
const FlowTriggerHelpers = require('../flow/FlowTriggerHelpers');
const HardwareDetectionShim = require('../protocol/HardwareDetectionShim');
const TitleSanitizer = require('../utils/TitleSanitizer');
const { removeBatteryFromACDevices, ensureSingleBatteryCapability } = require('../helpers/powerUtils');
const IntelligentDataManager = lazy(() => require('../managers/IntelligentDataManager'), { name: 'IntelligentDataManager' }); // P2931 lazy
const AutonomousMigrationManager = lazy(() => require('../managers/AutonomousMigrationManager'), { name: 'AutonomousMigrationManager' }); // P2931 lazy
const { cleanupCapabilities, needsCleanup } = require('../helpers/CapabilityCleanup');
const SDK3BestPractices = require('../SDK3BestPractices');
const PeriodicAutoEnricherMixin = require('../mixins/PeriodicAutoEnricherMixin');
const { PROTOCOL, detectProtocol, initZCL, initTuyaDP, sendTuyaDP } = require('../helpers/UniversalDriverInit');
const CapabilityFallbackManager = require('../managers/CapabilityFallbackManager');
const { BATTERY, THROTTLE, DETECTION, BUTTON_KEYWORDS, TIMER_NAMES, POWER, TUYA_SKIP_CLUSTERS } = require('../constants/DeviceConstants');
const { removeClusterListeners, safeCleanupManager, clearTimers, clearIntervals } = require('../utils/LifecycleCleanup');
const CapabilityMapCache = require('../utils/CapabilityMapCache');
const DeviceTelemetryEstimator = require('../utils/DeviceTelemetryEstimator');
const { equalsCI, startsWithCI } = require('../utils/CaseInsensitiveMatcher');
const { resolve: resolvePressType } = require('../utils/TuyaPressTypeMap');

// v5.8.36: Custom Cluster Manager - discovers skipped clusters (0xFC00-0xFFFF, Tuya on alt EPs)
let CustomClusterManager;
try {
  CustomClusterManager = require('../clusters/CustomClusterManager');
} catch (e) {
  CustomClusterManager = null;
}

// v5.11.23: Raw Cluster Fallback - captures ALL unhandled standard ZCL clusters
let RawClusterFallback;
try {
  RawClusterFallback = require('../clusters/RawClusterFallback');
} catch (e) {
  RawClusterFallback = null;
}

// v5.7.36: Universal Throttle Manager for deduplication and anti-flooding
let UniversalThrottleManager;
try {
  UniversalThrottleManager = require('../utils/UniversalThrottleManager');
} catch (e) {
  UniversalThrottleManager = null;
}

// v5.5.672: Permissive Pairing + Global TimeSync + Arbitration
let TwoPhaseEnrichment, EventDeduplicator, PermissiveMatchingEngine, EnrichmentScheduler;
let GlobalTimeSyncEngine,ProtocolArbitrator;
try {
  const pairingModule = require('../pairing');
  TwoPhaseEnrichment = pairingModule.TwoPhaseEnrichment;
  EventDeduplicator = pairingModule.EventDeduplicator;
  PermissiveMatchingEngine = pairingModule.PermissiveMatchingEngine;
  EnrichmentScheduler = pairingModule.EnrichmentScheduler;
} catch (e) {
  TwoPhaseEnrichment = null;
  EventDeduplicator = null;
  PermissiveMatchingEngine = null;
  EnrichmentScheduler = null;
}
try {
  GlobalTimeSyncEngine = require('../tuya/GlobalTimeSyncEngine');
 ProtocolArbitrator = require('../protocol/HybridProtocolArbitrator');
} catch (e) {
  GlobalTimeSyncEngine = null;
 ProtocolArbitrator = null;
}

// v5.5.649: Universal Zigbee Protocol Handler for all profiles and manufacturer clusters
let UniversalZigbeeProtocol;
try {
  const uzpModule = require('../UniversalZigbeeProtocol');
  UniversalZigbeeProtocol = uzpModule.UniversalZigbeeProtocol;
} catch (e) {
  UniversalZigbeeProtocol = null;
}

// v5.5.373: Intelligent Device Adapter - Auto-learns and adapts capabilities
let IntelligentDeviceAdapter, IntelligentBatteryManager, IntelligentPowerManager;
try {
  const intelligentModule = require('../intelligent/IntelligentDeviceAdapter');
  IntelligentDeviceAdapter = intelligentModule.IntelligentDeviceAdapter;
  IntelligentBatteryManager = intelligentModule.IntelligentBatteryManager;
  IntelligentPowerManager = intelligentModule.IntelligentPowerManager;
} catch (e) {
  IntelligentDeviceAdapter = null;
  IntelligentBatteryManager = null;
  IntelligentPowerManager = null;
}

// v5.6.0: ZigbeeProtocolPatchManager - known bug patches for all Zigbee ecosystems
let ZigbeeProtocolPatchManager;
try {
  ZigbeeProtocolPatchManager = require('../zigbee/ZigbeeProtocolPatchManager');
} catch (e) {
  ZigbeeProtocolPatchManager = null;
}

// v5.5.32: DataRecoveryManager for automatic data recovery on ALL devices
let DataRecoveryManager;
try {
  DataRecoveryManager = lazy(() => require('../tuya/DataRecoveryManager').DataRecoveryManager, { name: 'DataRecoveryManager', optional: true, resolve: () => require.resolve('../tuya/DataRecoveryManager') }); // P2931 lazy
} catch (e) {
  DataRecoveryManager = null;
}

// v5.5.33:DataQuery for TRUE HYBRID (ZCL + Tuya DP) queries
let DataQuery, ZigbeeDataQuery;
try {
  const zigbeeQueryModule = require('../zigbee/ZigbeeDataQuery');
  DataQuery = zigbeeQueryModule.DataQuery;
  ZigbeeDataQuery = zigbeeQueryModule.ZigbeeDataQuery;
} catch (e) {
  DataQuery = null;
  ZigbeeDataQuery = null;
}

// v5.3.30: Import new helpers from JohanBendz analysis
let BatteryRouter;
try {
  BatteryRouter = lazy(() => require('../helpers/BatteryRouter'), { name: 'BatteryRouter', optional: true, resolve: () => require.resolve('../helpers/BatteryRouter') }); // P2931 lazy
} catch (e) {
  BatteryRouter = null;
}

let IASZoneEnhanced;
try {
  IASZoneEnhanced = require('../managers/IASZoneEnhanced');
} catch (e) {
  IASZoneEnhanced = null;
}

// v5.3.62: Import adaptive data parser for universal data handling
let AdaptiveDataParser;
try {
  AdaptiveDataParser = require('../utils/AdaptiveDataParser');
} catch (e) {
  AdaptiveDataParser = null;
}

// v5.2.9: Import diagnostics tool
let DeviceDiagnostics;
try {
  DeviceDiagnostics = lazy(() => require('../diagnostics/DeviceDiagnostics'), { name: 'DeviceDiagnostics', optional: true, resolve: () => require.resolve('../diagnostics/DeviceDiagnostics') }); // P2931 lazy
} catch (e) {
  DeviceDiagnostics = null;
}

// v5.8.80: DeviceProfileRegistry - centralized per-fingerprint config
let deviceProfileRegistry;
try {
  deviceProfileRegistry = lazy(() => require('../registry').registry, { name: 'deviceProfileRegistry', optional: true, resolve: () => require.resolve('../registry') }); // P2931 lazy
} catch (e) {
  deviceProfileRegistry = null;
}

/**
 * BaseUnifiedDevice - Universal base class for power devices
 * Supports AC, DC, and Battery power sources with auto-detection
 * SDK3 Compliant - NO alarm_battery, uses measure_battery only
 * Enhanced with intelligent battery management and accurate calculations
 */
class BaseUnifiedDevice extends TuyaZigbeeDevice {

  constructor(...args) {
    super(...args);

    // v5.8.1: SDK3 battery threshold (Athom best practice)
    this.batteryThreshold = BATTERY.LOW_THRESHOLD;

    // v5.2.86: Early Tuya DP detection to prevent ZCL timeouts
    this._isPureTuyaDP = this._detectPureTuyaDP();
    if (this._isPureTuyaDP) {
      this.log('[TUYA-EARLY] Pure Tuya DP device detected in constructor');
    }

    // Robust promise initialisation to avoid "reading 'resolve' of undefined"
    // Use named fields so drivers can call this._setAvailableResolve safely.
    this._availability = {
      promise: new Promise((resolve, reject) => {
        this._availabilityResolve = resolve;
        this._availabilityReject = reject;
      }),
      resolved: false,
    };

    // Helper: safe set available
    this._safeResolveAvailable = (value) => {
      try {
        if (typeof this._availabilityResolve === 'function' && !this._availability.resolved) {
          this._availabilityResolve(value);
          this._availability.resolved = true;
        }
      } catch (err) {
        this.log('[ERROR] safeResolveAvailable failed:', err);
      }
    };

    // Inverse: safe reject
    this._safeRejectAvailable = (err) => {
      try {
        if (typeof this._availabilityReject === 'function' && !this._availability.resolved) {
          this._availabilityReject(err);
          this._availability.resolved = true;
        }
      } catch (e) {
        this.log('[ERROR] safeRejectAvailable failed:', e);
      }
    };

    /**
     * v5.12.0: [SKY] ANTIGRAVITY FAULT ISOLATOR
     * Proactively mutes non-fatal device retrieval failures.
     * Logs to DiagnosticAPI instead of crashing or spamming main logs.
     */
    this._antigravityIsolator = {
      mutedErrors: new Set([
        'TIMEOUT', 'MAC_NO_ACK', 'NWK_INVALID_REQUEST', 'APS_NOT_REGISTERED',
        'ZCL_STATUS_NOT_FOUND', 'UNSUPPORTED_ATTRIBUTE', 'INVALID_VALUE'
      ]),
      stats: { isolations: 0, lastIsolation: null }
    };

    // v5.12.0: Capability Fallback Manager Injection
    // Shields the Homey SDK from out-of-bounds Zigbee values
    CapabilityFallbackManager.inject(this);
  }

  /**
   * [SKY] Antigravity Safe Invoke
   * Wraps an async call with fault isolation.
   */
  async _safeInvoke(fn, context = 'unknown', fallback = null) {
    try {
      return await fn();
    } catch (err) {
      const errorMsg = err.message || String(err);
      const isMuted = [...this._antigravityIsolator.mutedErrors].some(m => errorMsg.includes(m));

      if (isMuted) {
        this._antigravityIsolator.stats.isolations++;
        this._antigravityIsolator.stats.lastIsolation = new Date().toISOString();
        
        // Log to DiagnosticAPI for analysis but keep main logs clean
        if (this.safeApp?.diagnosticAPI) {
          this.safeApp?.diagnosticAPI.addLog('DEBUG', 'ANTIGRAVITY', `Isolated ${context}: ${errorMsg}`, this.getName());
        }
        return fallback;
      }

      // Non-muted error - log to main
      this.error(`[ANTIGRAVITY-BREAK] [ALERT] Non-isolated error in ${context}:`, errorMsg);
      return fallback;
    }
  }

  /**
   * [SKY] Antigravity Guard for listeners
   * Returns an async function that wraps the provided handler.
   */
  _antigravityGuard(handler, context = 'listener') {
    return async (...args) => {
      try {
        return await handler(...args);
      } catch (err) {
        this._antigravityIsolator.stats.isolations++;
        const errorMsg = err.message || String(err);
        if (this.safeApp?.diagnosticAPI) {
          this.safeApp?.diagnosticAPI.addLog('WARN', 'ANTIGRAVITY', `Guarded ${context} caught error: ${errorMsg}`, this.getName());
        }
      }
    };
  }

  /** v5.8.80: Resolve device profile from registry */
  _resolveDeviceProfile(zclNode) {
    try {
      if (!deviceProfileRegistry) {return null;}
      const s = this.getSettings?.() || {};
      const st = this.getStore?.() || {};
      const mfr = s.zb_manufacturer_name || s.zb_manufacturerName || st.manufacturerName || '';
      const pid = s.zb_model_id || s.zb_modelId || st.modelId || '';
      let p = deviceProfileRegistry.getProfile(mfr, pid);
      if (!p && zclNode) {p = deviceProfileRegistry.buildDynamicProfile(this, zclNode);}
      if (p) {this.log(`[PROFILE] id=${p.id} proto=${p.protocol} type=${p.deviceType}`);}
      return p || null;
    } catch (e) { this.log(`[PROFILE] Error: ${e.message}`); return null; }
  }

  /**
   * v5.8.80 / P2681: Get resolved profile.
   * WHY(P2681 / Bastien f37e8a91+8f0915fa): subclass used to return only
   * `this._deviceProfile` and swallow PhysicalButtonMixin DEVICE_PROFILES ->
   * "Using undefined device profile" + 200ms debounce -> random Homey Flows.
   * Registry (_deviceProfile) = DP/capability map; mixin = button timing/protocol.
   */
  getDeviceProfile(overrides = null) {
    const registry = this._deviceProfile || null;
    let mixinProfile = null;
    try {
      if (typeof super.getDeviceProfile === 'function') {
        mixinProfile = super.getDeviceProfile(overrides);
      }
    } catch (_e) { /* soft */ }
    if (mixinProfile && typeof mixinProfile === 'object'
      && (mixinProfile.brand || mixinProfile.source || mixinProfile.debounceMs
        || mixinProfile.productId || mixinProfile.skip8004 || mixinProfile.protocol)) {
      if (!registry) {return mixinProfile;}
      return {
        ...mixinProfile,
        ...registry,
        brand: mixinProfile.brand || registry.brand,
        manufacturerName: mixinProfile.manufacturerName || registry.manufacturerName,
        detectedName: mixinProfile.detectedName || registry.detectedName,
        protocol: mixinProfile.protocol || registry.protocol,
        debounceMs: mixinProfile.debounceMs ?? registry.debounceMs,
        crossPathDedupMs: mixinProfile.crossPathDedupMs ?? registry.crossPathDedupMs,
        skip8004: mixinProfile.skip8004 ?? registry.skip8004,
        writeSceneAttr: mixinProfile.writeSceneAttr ?? registry.writeSceneAttr,
        buttonCount: mixinProfile.buttonCount ?? registry.buttonCount,
        source: mixinProfile.source || registry.source,
      };
    }
    return registry || mixinProfile || null;
  }

  /** v5.8.80: Check profile quirk */
  hasProfileQuirk(q) { return !!this._deviceProfile?.quirks?.[q]; }

  /** v5.8.80: Get DP mapping from profile */
  getProfileDPMapping(dpId) { return this._deviceProfile?.dpMappings?.[dpId] || null; }

  /**
   * v9.0.40: Cached capability map - maps capabilities to DPs and transforms.
   * Uses CapabilityMapCache (WeakMap) to avoid recomputing closures on every
   * _onData() / command processing call. Invalidated on capability changes.
   *
   * @returns {Array<{capability, dp, toDevice, fromDevice}>}
   */
  get capabilityMap() {
    const cached = CapabilityMapCache.get(this);
    if (cached) {return cached;}

    const map = [];
    const dpMappings = this._deviceProfile?.dpMappings;

    if (dpMappings) {
      for (const [dp, cfg] of Object.entries(dpMappings)) {
        if (cfg && cfg.capability) {
          map.push({
            capability: cfg.capability,
            dp: isNaN(dp) ? dp : parseInt(dp, 10),
            toDevice: cfg.reverseTransform || ((v) => {
              if (cfg.divisor) {return v * cfg.divisor;}
              if (cfg.multiplier) {return v / cfg.multiplier;}
              return v;
            }),
            fromDevice: cfg.transform || ((v) => {
              if (cfg.divisor) {return v / cfg.divisor;}
              if (cfg.multiplier) {return v * cfg.multiplier;}
              return v;
            }),
          });
        }
      }
    }

    // Only cache non-empty maps (empty means no profile dpMappings yet)
    if (map.length > 0) {
      CapabilityMapCache.set(this, map);
    }
    return map;
  }

  /**
   * v9.0.40: Invalidate cached capability map.
   * Call after addCapability/removeCapability or dpMappings changes.
   */
  _invalidateCapabilityMap() {
    CapabilityMapCache.invalidate(this);
  }

  /**
   * v5.8.1: Get swBuildId from Basic cluster (Athom SDK3)
   */
  async getSwBuildId({ endpointId = 1, skipCache = false } = {}) {
    const cached = this.getStoreValue('swBuildId');
    if (!skipCache && cached) {return cached;}
    try {
      const basic = this.zclNode?.endpoints?.[endpointId]?.clusters?.basic;
      if (basic?.readAttributes) {
        const attrs = await basic.readAttributes(['swBuildId']);
        if (attrs?.swBuildId) {
          await this.setStoreValue('swBuildId', attrs.swBuildId);
          return attrs.swBuildId;
        }
      }
    } catch (e) { this.log(`[SDK3] getSwBuildId error: ${e.message}`); }
    return null;
  }

  /**
   * v5.8.1: Read Basic cluster info (Athom SDK3 pattern)
   */
  async readBasicClusterInfo(endpointId = 1) {
    try {
      const basic = this.zclNode?.endpoints?.[endpointId]?.clusters?.basic;
      if (basic?.readAttributes) {
        const attrs = await basic.readAttributes([
          'manufacturerName', 'modelId', 'dateCode', 'swBuildId', 'hwVersion'
        ]);
        this.log('[SDK3] Basic info:', JSON.stringify(attrs));
        return attrs;
      }
    } catch (e) { this.log(`[SDK3] readBasicClusterInfo error: ${e.message}`); }
    return {};
  }

  /**
   * SDK Best Practice: Set capability value and update lastSeenAt
   *
   * "setLastSeenAt - Set a device's lastSeenAt property. This method should be
   * called if the device is known to be alive and responding."
   * Note: Available since Homey v12.6.1
   *
   * @param {string} capabilityId - Capability ID
   * @param {any} value - Value to set
   * @returns {Promise}
   */
  _isExpectedCapabilitySetFailure(err) {
    const message = String(err?.message || err || '').toLowerCase();
    // WHY(P2714 / Bastien e1654535): Athom "Invalid Capability: measure_battery" after
    // strip/rehydrate race - expected soft, never CPU-storm log spam.
    return this._destroyed
      || this.destroyed
      || !this.homey
      || /destroy|delete|deleted|removed|unavailable|not available|not found|no longer|invalid capability/.test(message);
  }

  async safeSetCapabilityValue(capabilityId, value, options = {}) {
    try {
      // v5.5.313: Check if device is still available (not deleted)
      if (this._destroyed || !this.homey) {
        return false; // Device deleted, silently ignore
      }

      // P116: EnergyJumpGuard on all BaseUnifiedDevice paths (Z2M-style
      // defensive divisor correction - forum #2092/#2093 ×660 kWh).
      if (typeof capabilityId === 'string' && capabilityId.startsWith('meter_power')) {
        try {
          const EnergyJumpGuard = require('../tuya/EnergyJumpGuard');
          value = EnergyJumpGuard.check(this, value);
        } catch (_e) { /* optional */ }
      }
      // WHY(P3021c / forum #2092): power-vs-energy physics cross-check (see lib/energy/PowerEnergySanity).
      if (capabilityId === 'measure_power' || capabilityId === 'meter_power') {
        try {
          const PowerEnergySanity = require('../energy/PowerEnergySanity');
          if (capabilityId === 'measure_power') {PowerEnergySanity.observePower(this, value);}
          else {value = PowerEnergySanity.checkEnergy(this, value);}
        } catch (_e) { /* fail-open */ }
      }

      // WHY(P2470 / Peter diag 8afffc76 @9.0.882): Homey UI stayed `?` while logs
      // showed battery 100% - throttle cached the value before the UI paint landed
      // (`duplicate_value` 12ms later). Never throttle measure_battery while UI is null.
      let skipThrottle = options.skipThrottle === true;
      if (!skipThrottle && capabilityId === 'measure_battery' && this.hasCapability?.('measure_battery')) {
        try {
          const cur = this.getCapabilityValue('measure_battery');
          if (cur == null || cur === undefined) {skipThrottle = true;}
        } catch (_e) { /* soft */ }
      }

      // P2771: opt-in periodic alarm-pulse guard (pair-scoped firmware quirk, store-persisted)
      if (typeof capabilityId === 'string' && capabilityId.startsWith('alarm_') && value === true) {
        try {
          if (require('../quirks/FirmwareQuirks').shouldSuppressAlarmPulse(this, capabilityId, value)) {
            return false;
          }
        } catch (_e) { /* soft */ }
      }

      // Spec 003 T3 (opt-in): cross-channel sequence dedupe when the caller knows the
      // frame seq (ZCL transaction / Tuya seq). Without options.seq this is a no-op.
      if (options.seq !== undefined && options.seq !== null && !skipThrottle) {
        try {
          const coord = require('../coordinator/attach').getCoordinator(this);
          if (coord && !coord.ingest(String(options.channel || 'any'), capabilityId, value, { seq: options.seq }).apply) {
            return false;
          }
        } catch (_c) { /* soft */ }
      }

      // v5.7.36: Deduplication and throttling to prevent flooding
      if (UniversalThrottleManager && !skipThrottle) {
        const deviceId = this.getData?.()?.id || this.__id || 'unknown';
        const { shouldUpdate, reason } = UniversalThrottleManager.shouldUpdateCapability(
          deviceId, capabilityId, value, { forceDedupe: options.forceDedupe }
        );
        if (!shouldUpdate) {
          // Only log throttle reason occasionally to avoid log spam
          if (UniversalThrottleManager.shouldLog(`throttle_${deviceId}_${capabilityId}`, 30000)) {
            this.log(`[THROTTLE] ${capabilityId}=${value} skipped: ${reason}`);
          }
          return false;
        }
      }

      // v5.3.61: Try to add capability if missing (auto-migration)
      if (!this.hasCapability(capabilityId)) {
        // Check if this capability is in the driver manifest
        const manifestCaps = this.driver?.manifest?.capabilities || [];
        if (manifestCaps.includes(capabilityId)) {
          try {
            await this.addCapability(capabilityId);
            this._invalidateCapabilityMap(); // v9.0.40: capability list changed
            this.log(`[SAFE-SET] + Auto-added missing capability: ${capabilityId}`);
          } catch (addErr) {
            this.log(`[SAFE-SET] [WARN] Could not add ${capabilityId}: ${addErr.message}`);
            return false;
          }
        } else {
          return false; // Not in manifest, don't add
        }
      }

      // WHY(P2747): capture previous BEFORE paint - tagged *_changed Flows need delta
      let previousValue;
      try { previousValue = this.getCapabilityValue(capabilityId); } catch (_e) { previousValue = null; }

      // v9.0.77/v9.0.148: Call SDK setCapabilityValue directly, bypassing TuyaZigbeeDevice.setCapabilityValue.
      const sdkSetCapabilityValue = Object.getPrototypeOf(TuyaZigbeeDevice.prototype)?.setCapabilityValue;
      const setOk = await sdkSetCapabilityValue.call(this, capabilityId, value).then(
        () => true,
        err => {
          if (!this._isExpectedCapabilitySetFailure(err)) {
            this.error(`[SET-CAP] Failed to set ${capabilityId}:`, err.message);
          }
          return false;
        }
      );
      if (!setOk) {return false;}

      // WHY(P2747): BaseUnifiedDevice bypasses TuyaZigbeeDevice.setCapabilityValue -
      // still emit tagged *_changed Flow cards when value paints.
      try {
        const { emitCapabilityChangedFlows } = require('../flow/CapabilityChangedFlowEmitter');
        void emitCapabilityChangedFlows(this, capabilityId, value, previousValue).catch(() => {});
      } catch (_e) { /* soft */ }

      await DeviceTelemetryEstimator.record(this, capabilityId, value, { options }).catch(() => {});

      // v5.5.373: Record data point for intelligent adapter
      if (this.intelligentAdapter && typeof this.intelligentAdapter.recordDataPoint === 'function') {
        this.intelligentAdapter.recordDataPoint(capabilityId, value, 'setCapabilityValue');
      }

      // SDK v12.6.1+: Update lastSeenAt when device communicates
      if (typeof this.setLastSeenAt === 'function') {
        this.setLastSeenAt();
      }

      return true;
    } catch (err) {
      if (!this._isExpectedCapabilitySetFailure(err)) {
        this.error(`[SDK] Failed to set ${capabilityId}:`, err.message);
      }
      return false;
    }
  }

  // ============================================================================
  // v5.3.62: ADAPTIVE DATA PARSING METHODS (available to ALL drivers)
  // ============================================================================

  /**
   * Parse any raw data using AdaptiveDataParser
   * @param {any} data - Raw data in any format
   * @param {string} context - Context hint (e.g., 'temperature', 'humidity')
   * @returns {Object} Parsed data { value, type, raw, parsed }
   */
  parseData(data, context = 'unknown') {
    if (AdaptiveDataParser) {
      return AdaptiveDataParser.parse(data, context);
    }
    // Fallback
    return { value: data, type: typeof data, raw: data, parsed: false };
  }

  /**
   * Convert raw value to temperature (°C)
   * Works with: raw numbers, buffers, strings, Tuya DP values
   */
  parseTemperature(value, options = {}) {
    if (AdaptiveDataParser) {
      return AdaptiveDataParser.toTemperature(value, options);
    }
    // Fallback
    let temp = typeof value === 'number' ? value : parseFloat(value);
    if (Math.abs(temp) > 100) {temp = temp / 10;}
    if (Math.abs(temp) > 100) {temp = temp / 10;}
    return Math.round(temp * 10) / 10;
  }

  /**
   * Convert raw value to humidity (%)
   * Works with: raw numbers, buffers, strings, Tuya DP values
   */
  parseHumidity(value, options = {}) {
    if (AdaptiveDataParser) {
      return AdaptiveDataParser.toHumidity(value, options);
    }
    // Fallback
    let humidity = typeof value === 'number' ? value : parseFloat(value);
    if (humidity > 100) {humidity = humidity / 10;}
    return Math.max(0, Math.min(100, Math.round(humidity)));
  }

  /**
   * Convert raw value to battery percentage (%)
   * Works with: ZCL format (0-200), percentage, voltage
   */
  parseBattery(value, options = {}) {
    if (AdaptiveDataParser) {
      return AdaptiveDataParser.toBattery(value, options);
    }
    // Fallback - v9.0.79: Fix halving bug (same as normalizeZigbeeValue fix)
    // ZCL uses 0-200 (200=100%), Tuya devices report 0-100 directly
    let battery = typeof value === 'number' ? value : parseFloat(value);
    if (battery > 100 && battery <= 200) { battery = battery / 2; }  // ZCL 0-200 -> 0-100
    // Values 0-100 are already percentages - do NOT halve
    return Math.max(0, Math.min(100, Math.round(battery)));
  }

  /**
   * v9.0.88: Sentinel-safe ZCL battery percentage conversion.
   * SINGLE source of truth for all batteryPercentageRemaining -> % conversions.
   * Filters ZCL sentinels (255=unknown, 200=not available) before dividing by 2.
   *
   * @param {number} rawValue - Raw ZCL batteryPercentageRemaining (0-200 scale)
   * @returns {number|null} Battery percentage 0-100, or null if sentinel/invalid
   */
  /**
   * WHY: ZCL Power Config 0x0021 is spec'd as 0.5% units (0-200 -> 0-100%).
   * Tuya/IKEA often already send 0-100. Blind `/2` turns a full battery into 50%
   * (Homey T140352 p15 SOS, SmartThings #2679, Z2M dontDividePercentage).
   * Never divide when raw <= 100; 200 -> 100%; 255 -> unknown.
   */
  static _safeBatteryPercent(rawValue, deviceOrMfr) {
    const { normalizeZclBatteryPercent, manufacturerOf } = require('../battery/zcl-percent');
    let manufacturer = '';
    if (typeof deviceOrMfr === 'string') {
      manufacturer = deviceOrMfr;
    } else if (deviceOrMfr) {
      manufacturer = manufacturerOf(deviceOrMfr);
    }
    return normalizeZclBatteryPercent(rawValue, { manufacturer });
  }

  /**
   * Convert raw value to illuminance (lux)
   * Works with: ZCL log scale, raw lux values
   */
  parseIlluminance(value, options = {}) {
    if (AdaptiveDataParser) {
      return AdaptiveDataParser.toIlluminance(value, options);
    }
    // Fallback
    let lux = typeof value === 'number' ? value : parseFloat(value);
    if (lux > 10000) {lux = Math.pow(10, (lux - 1) / 10000);}
    return Math.max(0, Math.round(lux));
  }

  /**
   * Smart capability setter with auto-parsing
   * Automatically detects value type and converts appropriately
   */
  async smartSetCapability(capabilityId, rawValue) {
    let value = rawValue;

    // Auto-detect and convert based on capability type
    if (capabilityId.includes('temperature')) {
      value = this.parseTemperature(rawValue);
    } else if (capabilityId.includes('humidity')) {
      value = this.parseHumidity(rawValue);
    } else if (capabilityId.includes('battery')) {
      value = this.parseBattery(rawValue);
    } else if (capabilityId.includes('illuminance') || capabilityId.includes('luminance')) {
      value = this.parseIlluminance(rawValue);
    } else if (capabilityId.includes('alarm') || capabilityId.includes('onoff')) {
      // Boolean conversion
      const parsed = this.parseData(rawValue, 'boolean');
      value = Boolean(parsed.value);
    } else {
      // Generic parsing
      const parsed = this.parseData(rawValue, capabilityId);
      value = parsed.value;
    }

    this.log(`[SMART-SET] ${capabilityId}: raw=${JSON.stringify(rawValue)} -> ${value}`);
    return this.safeSetCapabilityValue(capabilityId, value);
  }

  /**
   * v5.2.86: Early detection of pure Tuya DP devices (before ZCL operations)
   * v5.2.89: Enhanced detection with multiple fallback sources
   */
  _detectPureTuyaDP() {
    try {
      // Check ALL possible sources for model/manufacturer data
      const store = this.getStore?.() || {};
      const settings = this.getSettings?.() || {};
      const data = this.getData?.() || {};

      // v5.6.0: FIX - Use correct settings keys (zb_model_id NOT zb_modelId)
      // Try multiple possible keys for model ID
      const modelId = settings.zb_model_id
        || settings.zb_modelId
        || store.modelId
        || data.modelId
        || settings.modelId
        || '';

      // Try multiple possible keys for manufacturer
      const mfr = settings.zb_manufacturer_name
        || settings.zb_manufacturerName
        || store.manufacturerName
        || data.manufacturerName
        || settings.manufacturerName
        || '';

      // v5.2.89: Log detection for debugging
      this.log(`[TUYA-DETECT] Constructor detection: model="${modelId}" mfr="${mfr}"`);

      // v5.8.76: Cache constructor-detected values for ensureManufacturerSettings
      // Fixes blank manufacturer bug (_TZ3000_5bpeda8u etc) where getData() has mfr
      // at construction time but zclNode isn't ready during onNodeInit
      if (mfr) {this._cachedManufacturerName = mfr;}
      if (modelId) {this._cachedModelId = modelId;}

      // TS0601 or _TZE manufacturer = Pure Tuya DP
      if (equalsCI(modelId, 'TS0601') || startsWithCI(mfr, '_TZE')) {
        this.log('[TUYA-DETECT] Pure Tuya DP device detected');
        return true;
      }

      // v5.2.89: Also check driver ID as fallback
      const driverId = this.driver?.id || '';
      if (driverId === 'climate_sensor' || driverId === 'soil_sensor') {
        // These drivers are primarily for Tuya DP devices
        // We'll verify later, but assume Tuya DP to prevent timeouts
        this.log(`[TUYA-DETECT] Driver ${driverId} - assuming Tuya DP (will verify later)`);
        return true;
      }

      return false;
    } catch (err) {
      this.error('[TUYA-DETECT] Detection error:', err.message);
      return false;
    }
  }

  /**
   * v5.2.86: Override registerCapability to skip ZCL for Tuya DP devices
   */
  async registerCapability(capabilityId, cluster, opts) {
    // Skip ZCL cluster registration for pure Tuya DP devices
    if (this._isPureTuyaDP) {
      // Only skip if this is a ZCL cluster registration (not just capability listener)
      if (cluster && typeof cluster === 'object' && cluster.ID !== undefined) {
        this.log(`[TUYA-SKIP] Skipping ZCL registerCapability for ${capabilityId} (Tuya DP device)`);
        return;
      }
      if (typeof cluster === 'string' && cluster !== 'onoff') {
        // Allow onoff for switches, skip others for Tuya DP
        if (TUYA_SKIP_CLUSTERS.includes(cluster)) {
          this.log(`[TUYA-SKIP] Skipping ZCL registerCapability for ${capabilityId} cluster ${cluster} (Tuya DP device)`);
          return;
        }
      }
    }

    // Call parent method for non-Tuya devices
    return super.registerCapability(capabilityId, cluster, opts);
  }

  /**
   * Initialize device with power detection
   * @param {Object} params - Homey passes { zclNode, firstInit }
   * @param {ZCLNode} params.zclNode - The Zigbee node (ALREADY INITIALIZED by Homey)
   */
  
  /** Safe app getter to prevent proxy crash */
  get safeApp() {
    try { if (!this.homey || this.homey.isDestroyed) {return null;} return this.homey.app; } catch(e) { return null; }
  }

  async onNodeInit({ zclNode }) {
    // P2770: init moment for the "changed" baseline guard (first value after init does not fire)
    try { require('../flow/TriggerGuards').markInit(this); } catch (_e) { /* non-critical */ }
    // Assert zclNode is valid
    assertZCLNode(zclNode);

    // WHY (f647d35b): assign zclNode BEFORE ensureManufacturerSettings - otherwise
    // getManufacturerName/readManufacturerFromCluster see empty node -> false D101/D102.
    this.zclNode = zclNode;

    // v5.2.94: Guard against double initialization
    if (this._baseHybridInitialized) {
      this.log('[HYBRID] [WARN] Already initialized (onNodeInit), skipping second init');
      return;
    }
    this._baseHybridInitialized = true;
    // Zigbee resilience (docs/knowledge/HOMEY_FIRMWARE.md): silent-device re-bind, single jittered
    // retry, sleepy write queue, N-missed-interval availability. Additive, soft.
    // P2914: a second node init (re-interview / zclNode re-delivery) used to leave the old entry in the
    // module-level registry, ticking every interval and pinning the old device object. Detach first.
    try {
      const zbr = require('../reliability/ZigbeeResilience');
      if (this._zbResilience) { zbr.detach(this._zbResilience); }
      this._zbResilience = zbr.attach(this);
    } catch (_e) { /* soft */ }

    // v5.9.24: Per-device diagnostic engine
    this._diag = new DiagnosticEngine(this);

    // v5.8.57: Ensure zb_manufacturer_name / zb_model_id settings populated
    await ensureManufacturerSettings(this, zclNode).catch(() => {});
    // P3039d / t524u: per-couple guard (exact mfr+pid), soft warning only, never throws
    try { require('../utils/CoupleGuard').guard(this); } catch (_e) { /* optional */ }

    // v5.6.0: Apply known Zigbee protocol bug patches for all ecosystems
    if (ZigbeeProtocolPatchManager) {
      try {
        this._patchManager = new ZigbeeProtocolPatchManager(this);
        await this._patchManager.applyPatches();
      } catch (e) {
        this.log('[PATCH] Non-critical patch error:', e.message);
      }
    }

    this.log('[ZCLNODE] zclNode received from Homey');

    // [AC] P102 Phase 1: light I/O façade + protocol pick (bases consume this.io / ioChannels)
    if (typeof this._initDeviceIO === 'function') {
      await this._initDeviceIO(zclNode).catch((err) => {
        this.log(`[IO] [WARN] _initDeviceIO failed: ${err?.message || err}`);
      });
    }

    // v9.0.40: Defer heavy cluster scanning to avoid blocking device startup
    safeSetTimeout(this, async () => {
      if (this._destroyed) {return;}
      try {
        // [LINK] SCAN AND BIND UNKNOWN CLUSTERS
        // v9.2.0: Ensure non-standard clusters are handled for BaseUnifiedDevice
        await this.scanUnknownClusters().catch(err => this.error(`[INIT] [WARN] scanUnknownClusters failed:`, err?.message || err));
      } catch (err) {
        this.error('[DEFERRED-INIT] scanUnknownClusters error:', err?.message || err);
      }
    }, 1000);

    // v5.3.61: Increase maxListeners on all endpoints to prevent warnings
    try {
      if (zclNode?.endpoints) {
        for (const endpointId of Object.keys(zclNode.endpoints)) {
          const endpoint = zclNode.endpoints[endpointId];
          if (endpoint && typeof endpoint.setMaxListeners === 'function') {
            endpoint.setMaxListeners(50);
          }
          // Also set on clusters
          if (endpoint?.clusters) {
            for (const cluster of Object.values(endpoint.clusters)) {
              if (cluster && typeof cluster.setMaxListeners === 'function') {
                cluster.setMaxListeners(50);
              }
            }
          }
        }
        this.log('[INIT] [OK] MaxListeners increased on all endpoints/clusters');
      }
    } catch (err) {
      // Non-critical
    }

    // [ALERT] EMERGENCY LOG: This should ALWAYS appear if device initializes
    try {
      const name = this.getName ? this.getName() : 'unknown';
      const data = this.getData ? this.getData() : {};
      const id = data.id || data.ieee || 'no-id';
      this.log('[DEVICE START]', name, '|', id);
    } catch (err) {
      this.error('[DEVICE START] Error getting info:', err.message);
    }

    // CRITICAL: Store zclNode FIRST
    this.zclNode = zclNode;

    try {
      this.log('================================================================================');
      this.log('[FIX] DIAGNOSTIC MODE - Detailed Device Information');
      this.log('================================================================================');
      this.log('BaseUnifiedDevice initializing...');

      // Log device identity FIRST for diagnostics
      await this.logDeviceIdentity();

      // v5.2.89: LATE VERIFICATION of Tuya DP detection
      // Constructor might not have had access to all data - re-check now
      // v5.6.0: FIX - Use correct settings keys (zb_model_id NOT zb_modelId)
      if (!this._isPureTuyaDP) {
        const settings = this.getSettings?.() || {};
        const store = this.getStore?.() || {};
        // WHY (f647d35b): use ManufacturerNameHelper - settings alone are often blank on sleepy buttons
        const modelId = getModelId(this)
          || settings.zb_model_id || settings.zb_modelId || store.modelId || '';
        const mfr = getManufacturerName(this)
          || settings.zb_manufacturer_name || settings.zb_manufacturerName || store.manufacturerName || '';

        // v5.9.24: DiagnosticEngine driver match check
        this._diag.checkDriverMatch(mfr, modelId);

        if (equalsCI(modelId, 'TS0601') || startsWithCI(mfr, '_TZE')) {
          this.log('[TUYA-LATE] [WARN] Re-detecting as Pure Tuya DP device!');
          this.log(`[TUYA-LATE] Model: ${modelId}, Manufacturer: ${mfr}`);
          this._isPureTuyaDP = true;
        }
      }

      this.log(`[INIT] _isPureTuyaDP = ${this._isPureTuyaDP}`);

      // v5.8.80: DeviceProfileRegistry lookup
      this._deviceProfile = this._resolveDeviceProfile(zclNode);

      // v9.0.40: Warm up capability map cache after profile is resolved
      CapabilityMapCache.warmup(this);

      // v5.5.649: Initialize Universal Zigbee Protocol analyzer
      if (UniversalZigbeeProtocol) {
        try {
          this._universalProtocol = new UniversalZigbeeProtocol(this);
          const profile = this._universalProtocol.detectProfile(zclNode);
          this.log(`[ZIGBEE] Detected profile: ${profile}`);
        } catch (e) {
          this.log('[ZIGBEE] Protocol analyzer init error:', e.message);
        }
      }

      // CRITICAL: Migrate missing capabilities for existing devices
      await this.migrateCapabilities();

      this.telemetryEstimator = DeviceTelemetryEstimator.attach(this);
      await this.telemetryEstimator?.refresh?.('base-unified-init').catch(err => this.log(`[TELEMETRY] init refresh failed: ${err.message}`));

      // v9.8.0: Ensure all physical button UI capabilities have a listener to prevent "Missing capacity listener" crashes
      this._registerDynamicButtonListeners();

      this.log('[INIT] Defaults set: { powerType: \'BATTERY\', batteryType: \'CR2032\' }');

    } catch (err) {
      this.error('[IDENTITY] Could not log device identity:', err.message);
    }

    // Initialize with safe defaults FIRST
    try {
      this.powerType = 'BATTERY'; // Safe default
      this.batteryType = 'CR2032'; // Safe default
      this._initializationComplete = false;

      // Initialize managers (CRITICAL fixes from forum feedback)
      this.iasZoneManager = new IASZoneManager(this);
      this.multiEndpointManager = new MultiEndpointManager(this);
      // WHY(P2486): do not stomp a manager already attached by UniversalLayerBootstrap
      if (!this.tuyaEF00Manager) {
        this.tuyaEF00Manager = new TuyaEF00Manager(this);
      }
      this.protocolRouter = new IntelligentProtocolRouter(this);
      this.syncManager = new TuyaSyncManager(this);
      this.commandListener = new MultiEndpointCommandListener(this);
      this.flowTriggers = new FlowTriggerHelpers(this);

      // [SMART] Initialize INTELLIGENT managers for enhanced functionality
      this.batteryManager = new BatteryManager();
      this.batteryReportingManager = new BatteryReportingManager(this);
      this.powerManager = new PowerManager();
      this.intelligentDataManager = new IntelligentDataManager(this);
      this.dynamicCapabilityManager = new DynamicCapabilityManager(this);
      
      // v5.12.0: Advanced Intelligent Capability Management
      this.dynamicCapabilityManager.initialize().catch((e) => {
        try { this.log(`[DCM] Init error: ${e && e.message}`); } catch (_e) { /* readonly */ }
      });
      // Guard: AutoAdaptiveDevice (and others) may replace this.dynamicCapabilityManager
      // with lib/dynamic/DynamicCapabilityManager which historically lacked
      // auditCapabilities - bare call crashed Homey (Gmail 2026-08-14).
      safeSetTimeout(this, () => {
        if (this._destroyed) {return;}
        const dcm = this.dynamicCapabilityManager;
        if (dcm && typeof dcm.auditCapabilities === 'function') {
          Promise.resolve(dcm.auditCapabilities()).catch((e) => {
            try { this.log(`[DCM-AUDIT] ${e && e.message}`); } catch (_e) { /* readonly error */ }
          });
        }
      }, 5 * 60 * 1000); // Audit 5 minutes after pairing
      
      // v5.5.927: Universal Variant Manager - dynamic capability detection for manufacturer variants
      this.variantManager = new UniversalVariantManager(this);
      this.variantManager.init().catch((e) => {
        try { this.log(`[VARIANT] Init error: ${e && e.message}`); } catch (_e) { /* readonly */ }
      });

      // v5.3.30: Initialize JohanBendz analysis helpers
      if (IASZoneEnhanced) {
        this.iasZoneEnhanced = new IASZoneEnhanced(this);
        this.log('[INIT] [OK] IASZoneEnhanced manager initialized');
      }

      // v5.5.671: Initialize Permissive Matching Engine (CRITICAL - admit first, enrich later)
      if (PermissiveMatchingEngine) {
        this.permissiveMatching = new PermissiveMatchingEngine(this);
        this.log('[INIT] [OK] PermissiveMatchingEngine initialized');
      }

      // v5.5.671: Initialize Enrichment Scheduler (retry-based post-pairing)
      if (EnrichmentScheduler) {
        this.enrichmentScheduler = new EnrichmentScheduler(this);
        this.log('[INIT] [OK] EnrichmentScheduler initialized');
      }

      // v5.5.670: Initialize 2-Phase Enrichment System (CRITICAL for pairing)
      if (TwoPhaseEnrichment) {
        this.twoPhaseEnrichment = new TwoPhaseEnrichment(this);
        this.log('[INIT] [OK] TwoPhaseEnrichment system initialized');
      }
      
      // v5.5.670: Initialize Event Deduplicator (prevents double flow triggers)
      if (EventDeduplicator) {
        this.eventDeduplicator = new EventDeduplicator(this, 300);
        this.log('[INIT] [OK] EventDeduplicator initialized (300ms window)');
      }

      // v5.5.672: Initialize Global TimeSync Engine (CRITICAL for Tuya sensors)
      if (GlobalTimeSyncEngine) {
        this.globalTimeSync = new GlobalTimeSyncEngine(this);
        this.log('[INIT] [OK] GlobalTimeSyncEngine initialized');
      }

      // v5.5.672: Initialize Protocol Arbitrator (ZCL vs Tuya DP)
      if (ProtocolArbitrator) {
        this.protocolArbitrator = new ProtocolArbitrator(this);
        this.log('[INIT] [OK] ProtocolArbitrator initialized');
      }

      this.log('[INIT] [OK] Intelligent managers initialized: Battery, Power, Data, Capability');

      this.log('[INIT] Defaults set:', { powerType: this.powerType, batteryType: this.batteryType });
    } catch (err) {
      this.error('[INIT] Error setting defaults:', err.message);
    }

    // CRITICAL FIX: Mark device as available IMMEDIATELY with safe defaults
    // This prevents hanging and allows device to work while detection runs in background
    try {
      this.log('[AVAILABILITY] Setting device available...');
      await Promise.resolve(this.setAvailable()).catch(err => {
        this.error('[AVAILABILITY] setAvailable failed:', err.message);
      });

      // Safe resolve availability promise
      this._safeResolveAvailable(true);

      this.log('[OK] [OK] Device available (using safe defaults, background init starting...)');
      this.log('[AVAILABILITY] Device marked available');
    } catch (err) {
      this.error('[AVAILABILITY] Failed to set available:', err.message);
      this._safeRejectAvailable(err);
    }

    // Run power detection and configuration in BACKGROUND (non-blocking)
    // This prevents any slow/hanging operation from blocking device initialization
    try {
      this.log('\n[PWR] POWER DETECTION (Background):');
      this.log('[BACKGROUND] Starting background initialization...');
      Promise.resolve(this._runBackgroundInitialization()).catch(err => {
        this.error('[BACKGROUND] Background init failed:', err.message);
        this.log('[WARN] Device will use safe defaults (Battery/CR2032)');
      });
    } catch (err) {
      this.error('[BACKGROUND] Failed to start background init:', err.message);
    }

    try {
      this.log('BaseUnifiedDevice initialized immediately with safe defaults');
      this.log('Background detection started for intelligent power management');
      this.log('[COMPLETE] onNodeInit complete - device ready');

      // v5.3.21: Hint for battery indicator
      if (this.hasCapability('measure_battery')) {
        this.log('');
        this.log('[HINT] TIP: To show battery % on device tile:');
        this.log('   Device Settings -> Status Indicator -> Select "Battery"');
        this.log('');
      }
    } catch (err) {
      this.error('[WARN] [COMPLETE] Error logging completion:', err.message);
    }
  }

  /**
   * v9.8.0: Register dummy or functional listeners for all `button.X` capabilities
   * This prevents "Missing capability listener" crashes when a user clicks the hidden UI buttons
   * or uses them in flows.
   */
  _registerDynamicButtonListeners() {
    try {
      const caps = this.getCapabilities();
      for (const cap of caps) {
        if (cap.startsWith('button.')) {
          this.registerCapabilityListener(cap, async (value) => {
            this.log(`[BUTTON-UI] Capability ${cap} pressed via UI or Flow`);
            
            // Extract gang number if any
            const match = cap.match(/button\.(\d+)/);
            const gang = match ? parseInt(match[1], 10) : 1;

            // Trigger physical flow if PhysicalButtonMixin is available
            if (typeof this._triggerPhysicalFlow === 'function') {
              this._triggerPhysicalFlow(gang, 'single');
            }

            // Optional: If it's a switch, toggle the corresponding relay
            if (typeof this._setGangOnOff === 'function') {
              const onoffCap = gang === 1 ? 'onoff' : `onoff.gang${gang}`;
              if (this.hasCapability(onoffCap)) {
                const currentVal = this.getCapabilityValue(onoffCap);
                await this._setGangOnOff(gang, !currentVal);
              }
            }

            return true;
          });
          this.log(`[INIT] [OK] Registered dynamic listener for ${cap}`);
        }
      }
    } catch (err) {
      this.error(`[INIT] [WARN] Failed to register dynamic button listeners: ${err.message}`);
    }
  }

  /**
   * Run power detection and configuration in background
   * Non-blocking, won't prevent device from working
   *
   * HOMEY BEST PRACTICE: Use isFirstInit() for actions only needed once
   */
  async _runBackgroundInitialization() {
    try {
      // Step 1: Detect power source (with timeout)
      this.log('[BACKGROUND] Step 1/3: Detecting power source...');
      await this.detectPowerSource();
      this.log(`[BACKGROUND] Power source detected: ${this.powerType}`);

      // HOMEY BEST PRACTICE: Only do heavy init on first pairing
      const isFirst = this.isFirstInit();
      if (isFirst) {
        this.log('[BACKGROUND] [NEW] First initialization detected - full setup');
        
        // v5.5.670: CRITICAL - Run 2-Phase Enrichment for new devices
        if (this.twoPhaseEnrichment && this.zclNode) {
          this.log('[BACKGROUND] [SYNC] Starting 2-Phase Enrichment (Phase 1)...');
          try {
            const enrichResult = await this.twoPhaseEnrichment.phase1(this.zclNode);
            this.log(`[BACKGROUND] [OK] Phase 1 complete: EP=${enrichResult.endpoint}, Protocol=${enrichResult.protocol}`);
          } catch (enrichErr) {
            this.log('[BACKGROUND] [WARN] Phase 1 enrichment failed (non-critical):', enrichErr.message);
          }
        }
      } else {
        this.log('[BACKGROUND] [SYNC] Re-initialization - skip one-time actions');
      }

      // Step 1.5: Apply powerUtils corrections (NEW - based on official docs)
      this.log('[BACKGROUND] Step 1.5/3: Applying battery best practices...');
      await removeBatteryFromACDevices(this);
      await ensureSingleBatteryCapability(this);

      // Step 1.6: CRITICAL - Register ALL capabilities with reporting
      this.log('[BACKGROUND] Step 1.6/3: Registering ALL capabilities with reporting...');

      // [WAIT] CRITICAL: Wait for Zigbee stack to be ready
      // Prevents "Zigbee est en cours de démarrage" errors
      // v5.5.824: CRITICAL FIX - Always configure reporting, not just on first init!
      // This was causing "devices not working after update" because reporting was never re-configured
      const needsReportingConfig = this._shouldConfigureReporting();
      
      if (needsReportingConfig) {
        this.log('[BACKGROUND] [WAIT] Waiting 2s for Zigbee stack to be ready...');
        await new Promise(resolve => safeSetTimeout(this, resolve, 2000));

        try {
          await this.registerAllCapabilitiesWithReporting();
          this.log('[BACKGROUND] [OK] Capability registration complete');
          
          // v5.5.824 / P3668: Store actual app version to detect future updates
          await this.setStoreValue('lastConfiguredVersion', this._getCurrentAppVersion()).catch(() => {});
        } catch (regErr) {
          this.error('[BACKGROUND] [ERR] Capability registration failed:', regErr.message);
          // v5.5.824: Don't give up - try basic binding at least
          this.log('[BACKGROUND] [SYNC] Attempting fallback cluster binding...');
          await this._fallbackClusterBinding().catch(() => {});
        }
      } else {
        this.log('[BACKGROUND] [SKIP]  Reporting already configured for this version');
      }

      // Step 2: Configure power capabilities based on detected power
      this.log('[BACKGROUND] Step 2/3: Configuring power capabilities...');
      this.log('   Configuring power-specific capabilities with intelligent detection...');
      // Remove battery from AC/DC devices
      await this.removeBatteryFromACDevices();

      this.log('[OK] Power capabilities configured intelligently');
      this.log('[BACKGROUND] Power capabilities configured');

      // Step 2b: Hardware detection shim (auto-correct capabilities)
      this.log('[BACKGROUND] Step 2b/8: Hardware detection & auto-correction...');
      try {
        const shim = new HardwareDetectionShim(this);
        const corrected = await shim.detectAndCorrect(this.zclNode);
        if (corrected) {
          this.log('[BACKGROUND] [OK] Hardware corrections applied automatically');
        }
      } catch (err) {
        this.error('[BACKGROUND] Hardware shim failed (non-critical):', err);
      }

      // Step 2c: AUTONOMOUS DRIVER ADAPTATION (NEW!)
      // Auto-detects correct driver and adapts capabilities + data routing
      this.log('[BACKGROUND] Step 2c/8: Autonomous driver adaptation...');
      try {
        this.autonomousMigration = new AutonomousMigrationManager(this);
        const adaptResult = await this.autonomousMigration.autoAdapt();
        if (adaptResult.adapted) {
          this.log(`[BACKGROUND] [OK] Driver adapted: ${adaptResult.adaptations.length} changes`);
        } else {
          this.log('[BACKGROUND] [INFO] No adaptation needed');
        }
      } catch (err) {
        this.error('[BACKGROUND] Autonomous adaptation failed (non-critical):', err.message);
      }

      // Step 2d: CAPABILITY CLEANUP (v5.2.1)
      // Remove wrong capabilities (dim from switches, onoff from sensors, etc.)
      this.log('[BACKGROUND] Step 2d/8: Capability cleanup...');
      try {
        if (needsCleanup(this)) {
          const cleanupResult = await cleanupCapabilities(this);
          if (cleanupResult.removed.length > 0) {
            this.log(`[BACKGROUND] [OK] Removed ${cleanupResult.removed.length} wrong capabilities: ${cleanupResult.removed.join(', ')}`);
          }
        } else {
          this.log('[BACKGROUND] [INFO] No capability cleanup needed');
        }
      } catch (err) {
        this.error('[BACKGROUND] Capability cleanup failed (non-critical):', err.message);
      }

      // Step 3: CRITICAL - IAS Zone + Multi-Endpoint FIRST
      this.log('[BACKGROUND] Step 3a/4: IAS Zone + Multi-Endpoint setup...');

      // CRITICAL: IAS Zone enrollment (sensors / SOS) - NOT wireless scene remotes
      // WHY(P2729): Bastien diag ed627371 @ 1.0.93 - button_wireless_* hit enroll storm
      if (this.zclNode?.endpoints?.[1]?.clusters?.iasZone) {
        const IASZoneManager = require('../managers/IASZoneManager');
        if (IASZoneManager.isWirelessButtonRemoteNotIas(this)) {
          this.log('[CRITICAL] Skip IAS enroll for wireless button/remote (P2729)');
        } else {
          this.log('[CRITICAL] [LOCK] IAS Zone detected - enrolling...');
          await this.iasZoneManager.enrollIASZone();

          // v5.3.30: Enhanced IAS Zone handler (SDK-compliant)
          if (this.iasZoneEnhanced) {
            await this.iasZoneEnhanced.initialize(this.zclNode).catch(err => {
              this.log('[IAS-ENHANCED] Init error:', err.message);
            });
          }
        }
      }

      // v5.3.30: Smart battery source detection (JohanBendz)
      // WHY(P2729): remotes with skipBatteryReporting must not get BatteryRouter TX storm
      const _battProfile = this._tuyaProfile || this.getDeviceProfile?.() || {};
      const _skipBattTx = !!(
        _battProfile.skipBatteryReporting
        || _battProfile.noEf00Tx
        || this.homey?.settings?.get?.('bastien_skip_battery_tx') === true
      );
      if (BatteryRouter && this.hasCapability('measure_battery') && !_skipBattTx) {
        try {
          const batteryInfo = await BatteryRouter.resolveBatterySource(this);
          this.log(`[BATTERY-ROUTER] Source: ${batteryInfo.source}, Method: ${batteryInfo.method}`);
          await BatteryRouter.configureBatteryReporting(this, batteryInfo);
        } catch (err) {
          this.log('[BATTERY-ROUTER] Error:', err.message);
        }
      } else if (_skipBattTx) {
        this.log('[BATTERY-ROUTER] Skip configure (P2729 skipBatteryReporting / Bastien gate)');
      }

      // CRITICAL: Multi-endpoint configuration (switches)
      if (Object.keys(this.zclNode?.endpoints || {}).length > 2) {
        this.log('[CRITICAL] [AC] Multi-endpoint device detected');
        await this.multiEndpointManager.configureAllEndpoints();
      }

      // Step 3b: DYNAMIC CAPABILITY MANAGER
      // v5.8.44: Rewritten - now safe for ALL drivers
      // SAFE mode: only adds read-only measurement caps (temp, humidity, lux, battery, power)
      // FULL mode: also adds controllable caps (only for universal_fallback)
      try {
        // P2915: onNodeInit already created one; a second instance orphaned the first one's 2 h interval
        // (never cleaned, pins the device). Reuse it; initialize() is idempotent.
        if (!this.dynamicCapabilityManager) {this.dynamicCapabilityManager = new DynamicCapabilityManager(this);}
        await this.dynamicCapabilityManager.initialize();
        this.log('[BACKGROUND] Step 3b/8: DynamicCapabilityManager active');
      } catch (dcmErr) {
        this.log('[BACKGROUND] Step 3b/8: DCM init error:', dcmErr.message);
      }

      // Step 4: Initialize Tuya EF00 (if applicable)
      this.log('[BACKGROUND] Step 3c/7: Checking Tuya EF00 support...');

      // [ALERT] EMERGENCY FIX for TS0601 sensors not reporting data
      this.log('[BACKGROUND] Step 3c.0/7: Applying TS0601 emergency fix...');
      const emergencyFixApplied = await applyTS0601EmergencyFix(this, this.zclNode);
      if (emergencyFixApplied) {
        this.log('[BACKGROUND] [ALERT] TS0601 EMERGENCY FIX APPLIED!');
      }

      const hasTuyaEF00 = await this.tuyaEF00Manager.initialize(this.zclNode);
      if (hasTuyaEF00) {
        this.log('[BACKGROUND] [OK] Tuya EF00 manager initialized');

        // WHY(P2472b): attach MCU pipeline (format guess + soft 0/5/60s re-sync) after EF00 ready
        try {
          const TuyaMCUManager = require('../tuya/TuyaMCUManager');
          this.tuyaMcuManager = this.tuyaMcuManager || this._tuyaMcuManager || new TuyaMCUManager(this);
          this._tuyaMcuManager = this.tuyaMcuManager;
          if (typeof this.tuyaMcuManager.attach === 'function') {
            await this.tuyaMcuManager.attach({ force: false }).catch(() => {});
            this.log('[BACKGROUND] [OK] P2472b TuyaMCUManager attached');
          }
        } catch (mcuErr) {
          this.log('[BACKGROUND] [WARN] MCU attach soft-fail:', mcuErr.message);
        }

        // v5.2.11: Initialize DP Data Logger for comprehensive data tracking
        try {
          const TuyaDPDataLogger = require('../tuya/TuyaDPDataLogger');
          // P3541: reuse the existing logger (P2915 pattern) - a second
          // instance would attach 202 more listeners to the same manager.
          if (!this.dpLogger) { this.dpLogger = new TuyaDPDataLogger(this); }
          await this.dpLogger.initialize();
          this.log('[BACKGROUND] [OK] Tuya DP Data Logger initialized');

          // Log status after 10 seconds to show what's being received
          this._dpLoggerStatusTimer = safeSetTimeout(this, () => { if (this._destroyed) {return;} if (this.dpLogger) {
              this.dpLogger.logStatus();
            } }, 10000);
        } catch (loggerErr) {
          this.log('[BACKGROUND] [WARN] DP Logger failed:', loggerErr.message);
        }
      } else {
        this.log('[BACKGROUND] [OK] Standard Zigbee device (Tuya EF00 not needed)');
      }

      // Step 4b: INTELLIGENT PROTOCOL DETECTION (NEW)
      this.log('[BACKGROUND] Step 3c.1/7: Detecting optimal protocol...');
      try {
        const deviceData = this.getData();
        const manufacturerName = deviceData.manufacturerName || '';
        const protocol = await this.protocolRouter.detectProtocol(this.zclNode, manufacturerName);
        this.log(`[PROTOCOL] [OK] Selected protocol: ${protocol}`);

        // Log diagnostics
        const diagnostics = this.protocolRouter.getDiagnostics();
        this.log('[PROTOCOL] Diagnostics:', JSON.stringify(diagnostics, null, 2));

        // Store for later use
        this.selectedProtocol = protocol;
      } catch (err) {
        this.error('[PROTOCOL] Detection failed:', err);
        this.selectedProtocol = 'ZIGBEE_NATIVE'; // Safe fallback
      }

      // v5.5.929: UNIVERSAL PROTOCOL INIT - ZCL/Tuya/Hybrid detection & setup
      this.log('[BACKGROUND] Step 3c.2/7: Universal protocol initialization...');
      await this._initUniversalProtocol();
      
      // v5.2.82: UNIVERSAL HYBRID MODE - Setup standard clusters for ALL devices
      this.log('[BACKGROUND] Step 3c.3/7: Universal HYBRID mode setup...');
      await this._setupUniversalHybridMode();

      // v5.8.36: Custom Cluster Discovery - scan ALL EPs for skipped clusters
      this.log('[BACKGROUND] Step 3c.4/7: Custom cluster discovery...');
      try {
        if (CustomClusterManager) {
          this._customClusterManager = new CustomClusterManager(this);
          const ccmCount = await this._customClusterManager.initialize(this.zclNode);
          if (ccmCount > 0) {
            this.log(`[CCM] [OK] Discovered ${ccmCount} custom clusters`);
          } else {
            this.log('[CCM] No custom clusters found');
          }
        }
      } catch (ccmErr) {
        this.log('[CCM] Init error (non-critical):', ccmErr.message);
      }

      // v5.11.23: Raw Cluster Fallback - capture ALL unhandled standard ZCL clusters
      this.log('[BACKGROUND] Step 3c.5/7: Raw cluster fallback...');
      try {
        if (RawClusterFallback) {
          this._rawClusterFallback = new RawClusterFallback(this);
          const rcfCount = await this._rawClusterFallback.initialize(this.zclNode);
          if (rcfCount > 0) {
            this.log(`[RAW-FALLBACK] [OK] Watching ${rcfCount} unhandled standard clusters`);
          } else {
            this.log('[RAW-FALLBACK] All clusters handled by driver');
          }
        }
      } catch (rcfErr) {
        this.log('[RAW-FALLBACK] Init error (non-critical):', rcfErr.message);
      }

      // v9.2.0: Universal Cluster Binder - bind specific manufacturer clusters (0xE001-E003, Zosung)
      this.log('[BACKGROUND] Step 3c.6/7: Universal cluster binder...');
      try {
        const UniversalClusterBinder = require('../clusters/UniversalClusterBinder');
        this._universalClusterBinder = new UniversalClusterBinder(this, this.zclNode);
        await this._universalClusterBinder._bindManufacturerClusters();
        this.log('[UCB] [OK] Manufacturer clusters bound');
      } catch (ucbErr) {
        this.log('[UCB] Init error (non-critical):', ucbErr.message);
      }

      // Step 5: Setup command listeners on ALL endpoints
      this.log('[BACKGROUND] Step 3d/7: Setting up command listeners...');
      try {
        // GUARD: Ensure commandListener exists and handleEndpointCommand is defined
        if (!this.commandListener || typeof this.commandListener.setupListeners !== 'function') {
          this.log('[BACKGROUND] [WARN]  commandListener not available, skipping');
        } else if (!this.handleEndpointCommand || typeof this.handleEndpointCommand !== 'function') {
          this.log('[BACKGROUND] [WARN]  handleEndpointCommand not defined, skipping');
        } else {
          await this.commandListener.setupListeners(this.zclNode, {
            clusters: ['onOff', 'levelControl', 'scenes', 'multistateInput'],
            onCommand: this.handleEndpointCommand.bind(this)
          });
          this.log('[BACKGROUND] [OK] Command listeners configured');
        }
      } catch (err) {
        this.log('[BACKGROUND] [WARN]  Command listener setup failed:', err.message);
        this.log('[BACKGROUND] Continuing with initialization...');
      }

      // Step 6: Configure battery reporting (NEW v4.9.340 + v4.9.342 + P2756 battery drain elimination)
      this.log('[BACKGROUND] Step 3e/7: Configuring battery reporting...');
      let isSleepyRemoteBatt = false;
      try {
        const { shouldSkipSleepyRemoteBatteryTx } = require('../zigbee/PowerClusterPolicy');
        const p = this._tuyaProfile || (typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null);
        isSleepyRemoteBatt = shouldSkipSleepyRemoteBatteryTx(p, { device: this, homey: this.homey });
      } catch (_e) { /* soft */ }

      if (this.hasCapability('measure_battery')) {
        if (isSleepyRemoteBatt) {
          this.log('[BATTERY-REPORTING] [INFO] Sleepy remote/button detected - passive reporting only, skipping active TX to preserve CR2032 life');
          try {
            const endpoint = this.zclNode?.endpoints?.[1];
            const pCfg = endpoint?.clusters?.powerConfiguration || endpoint?.clusters?.genPowerCfg;
            if (pCfg && typeof pCfg.on === 'function') {
              pCfg.on('attr.batteryPercentageRemaining', async (val) => {
                const percent = BaseUnifiedDevice._safeBatteryPercent(val);
                if (percent !== null && !this._shouldThrottleBattery(percent)) {
                  await this.safeSetCapabilityValue('measure_battery', parseFloat(percent)).catch(() => {});
                }
              });
            }
          } catch (_e) { /* soft */ }
        } else {
          this.log('[BATTERY-REPORTING] [BAT] Device has measure_battery capability');
          try {
            // NEW v4.9.342: Direct standard Zigbee battery reporting
            this._batteryConfigTimer = safeSetTimeout(this, async () => { if (this._destroyed) {return;} await this.configureStandardBatteryReporting(); }, 3000);

            // BatteryReportingManager (v4.9.341)
            this._batteryInitTimer = safeSetTimeout(this, async () => { if (this._destroyed) {return;} await this.batteryReportingManager.initialize(this.zclNode); }, 5000);
            this.log('[BATTERY-REPORTING] [OK] Battery reporting scheduled');
          } catch (err) {
            this.error('[BATTERY-REPORTING] Failed to initialize:', err.message);
          }
        }
      }

      // Step 6b: Force read battery value NOW (SIMPLE & DIRECT) - skip on sleepy remotes/buttons
      if (!isSleepyRemoteBatt) {
        this.log('[BACKGROUND] Step 3e.1/7: Force initial read + schedule polling...');
        await this.forceInitialRead();
        await this.scheduleAttributePolling();
        this.log('[BACKGROUND] Initial read + polling configured');

        this.log('[BACKGROUND] Step 3f/7: Reading battery value...');
        if (this.powerType === 'BATTERY' && this.hasCapability('measure_battery')) {
          // Use retry logic to handle timing issues
          await this.retryBatteryRead(3);
        }
      } else {
        this.log('[BACKGROUND] Step 3e.1/7: Skipping forceInitialRead, polling, and retryBatteryRead for sleepy remote (battery preservation)');
      }

      // Step 7: Force read temperature/humidity if present
      this.log('[BACKGROUND] Step 3f/7: Reading sensor values...');
      try {
        const endpoint = this.zclNode?.endpoints?.[1];

        // Temperature
        if (this.hasCapability('measure_temperature')) {
          const tempCluster = endpoint?.clusters?.msTemperatureMeasurement;
          if (tempCluster) {
            try {
              const { measuredValue } = await tempCluster.readAttributes(['measuredValue']);
              const temp = measuredValue / 100;
              this.log('[TEMP] [OK] Initial temperature:', temp, '°C');
              await this.safeSetCapabilityValue('measure_temperature', parseFloat(temp)).catch(() => {});

              // CRITICAL FIX: Register capability listener for future updates!
              this.log('[TEMP] [BELL] Registering temperature listener...');
              await this.registerTemperatureCapability();
            } catch (err) {
              this.log('[TEMP] [WARN]  Temperature read failed:', err.message);
            }
          }
        }

        // Humidity
        if (this.hasCapability('measure_humidity')) {
          const humidCluster = endpoint?.clusters?.msRelativeHumidity;
          if (humidCluster) {
            try {
              const { measuredValue } = await humidCluster.readAttributes(['measuredValue']);
              const humidity = measuredValue / 100;
              this.log('[HUMID] [OK] Initial humidity:', humidity, '%');
              await this.safeSetCapabilityValue('measure_humidity', parseFloat(humidity)).catch(() => {});

              // CRITICAL FIX: Register capability listener for future updates!
              this.log('[HUMID] [BELL] Registering humidity listener...');
              await this.registerHumidityCapability();
            } catch (err) {
              this.log('[HUMID] [WARN]  Humidity read failed:', err.message);
            }
          }
        }
      } catch (err) {
        this.log('[SENSORS] [WARN]  Sensor read failed:', err.message);
      }

      // Step 3g: CRITICAL - Re-read manufacturer/model for Smart-Adapt
      this.log('[BACKGROUND] Step 3g/7: Re-reading manufacturer/model for Smart-Adapt...');
      const firstInit = typeof this.isFirstInit === 'function' ? this.isFirstInit() : false;
      const knownMfr = this.zclNode?.manufacturerName || this.getSetting?.('zb_manufacturer_name') || this.getData?.()?.manufacturerName;
      const knownModel = this.zclNode?.modelId || this.getSetting?.('zb_model_id') || this.getData?.()?.modelId;
      if (this.zclNode?.endpoints?.[1]?.clusters?.basic && (firstInit || !isSleepyBattery(this) || (!knownMfr && !knownModel))) {
        try {
          const deviceInfo = await this.zclNode?.endpoints?.[1]?.clusters?.basic?.readAttributes(['manufacturerName', 'modelId']);
          if (deviceInfo) {
            if (deviceInfo.manufacturerName) {this.zclNode.manufacturerName = deviceInfo.manufacturerName;}
            if (deviceInfo.modelId) {this.zclNode.modelId = deviceInfo.modelId;}
            this.log(`[BACKGROUND] [OK] Manufacturer: ${deviceInfo.manufacturerName || 'Unknown'}`);
            this.log(`[BACKGROUND] [OK] Model: ${deviceInfo.modelId || 'Unknown'}`);
          }
        } catch (err) {
          this.log(`[BACKGROUND] [WARN]  Could not re-read device info: ${err.message}`);
        }
      }

      // Step 3h: INTELLIGENT DEVICE ADAPTER (v5.5.373)
      // Auto-learns capabilities over 15min-1H, removes unused, adds detected
      this.log('[BACKGROUND] Step 3h/8: Initializing Intelligent Device Adapter...');
      try {
        if (IntelligentDeviceAdapter) {
          this.intelligentAdapter = new IntelligentDeviceAdapter(this);
          await this.intelligentAdapter.initialize();
          this.log('[INTELLIGENT] [OK] Device adapter initialized - learning phase started');

          // Also initialize intelligent battery manager
          if (IntelligentBatteryManager && this.hasCapability('measure_battery')) {
            this.intelligentBattery = new IntelligentBatteryManager(this);
            await this.intelligentBattery.initialize();
            this.log('[INTELLIGENT] [OK] Battery manager initialized');
          }

          // Initialize intelligent power manager for plugs/switches
          if (IntelligentPowerManager && (this.hasCapability('measure_power') || this.hasCapability('meter_power'))) {
            this.intelligentPower = new IntelligentPowerManager(this);
            await this.intelligentPower.initialize();
            this.log('[INTELLIGENT] [OK] Power manager initialized');
          }
        } else {
          this.log('[INTELLIGENT] [WARN] Intelligent adapter not available');
        }
      } catch (err) {
        this.error('[INTELLIGENT] Initialization failed (non-critical):', err.message);
      }

      // Step FINAL: Smart Driver Adaptation & Migration Check
      this.log('[BACKGROUND] Step FINAL: Smart driver adaptation & migration check...');
      try {
        const identificationDatabase = this.safeApp?.identificationDatabase || null;
        const SmartDriverAdaptation = require('../managers/SmartDriverAdaptation');
        const smartAdaptation = new SmartDriverAdaptation(this, identificationDatabase);
        const adaptResult = await smartAdaptation.analyzeAndAdapt();

        if (adaptResult.success && adaptResult.deviceInfo) {
          this.log('[SMART ADAPT] [OK] Analysis complete');

          // Check if migration is needed
          const DriverMigrationManager = require('../managers/DriverMigrationManager');
          const migrationManager = new DriverMigrationManager(this.homey, identificationDatabase);
          const bestDriver = migrationManager.determineBestDriver(
            adaptResult.deviceInfo,
            adaptResult.clusterAnalysis || {}
          );

          if (bestDriver && bestDriver.driverId !== this.driver.id && bestDriver.confidence > 0.5) {
            const listed = (this.driver?.manifest?.zigbee?.manufacturerName || [])
              .map((x) => String(x).toLowerCase());
            const mfr = String(this.getData?.()?.manufacturerName || this.getSetting?.('zb_manufacturer_name') || '').toLowerCase();
            const pid = String(this.getData?.()?.productId || this.getSetting?.('zb_model_id') || '').toUpperCase();
            let skipNag = false;
            if (mfr && listed.includes(mfr)) {
              skipNag = true;
              this.log('[MIGRATION] Current driver already lists this manufacturer - skip nag');
            }
            // P2794: entries removed from this driver by the dual-couple resolution - devices paired
            // before keep this driver and are not nagged
            if (!skipNag && mfr) {
              try {
                const legacy = (require('../data/dual-couple-legacy.json').drivers || {})[this.driver.id];
                if (legacy && ((legacy.manufacturerName || []).some((x) => String(x).toLowerCase() === mfr)
                  || (legacy.productId || []).some((x) => String(x).toUpperCase() === pid))) {
                  skipNag = true;
                  this.log('[MIGRATION] Paired before the dual-couple resolution - keep current driver');
                }
              } catch (_legacy) { /* optional */ }
            }
            // WHY(P2338): sacred couple + registry beat endpoint heuristics (meter91 TS0044 toast)
            if (!skipNag && mfr && pid) {
              try {
                const FPDB = require('../DeviceFingerprintDB');
                const locked = FPDB.lookup?.(mfr, pid);
                if (locked?.driver && locked.driver === this.driver.id) {
                  skipNag = true;
                  this.log('[MIGRATION] Sacred couple lock matches current driver - skip nag');
                }
              } catch (_fpdb) { /* optional */ }
              if (!skipNag) {
                try {
                  const Misattrib = require('../pairing/UserMisattributionRegistry');
                  const reg = Misattrib.lookup?.(mfr, pid);
                  if (reg?.canonicalDriver === this.driver.id) {
                    skipNag = true;
                    this.log('[MIGRATION] Misattribution registry canonical matches current - skip nag');
                  }
                } catch (_reg) { /* optional */ }
              }
              if (!skipNag) {
                try {
                  const MVM = require('../ManufacturerVariationManager');
                  const resolved = MVM.resolveDriverType?.(mfr, pid);
                  if (resolved && resolved === this.driver.id) {
                    skipNag = true;
                    this.log('[MIGRATION] resolveDriverType matches current driver - skip nag');
                  }
                } catch (_mvm) { /* optional */ }
              }
            }
            if (!skipNag) {
            this.log('[MIGRATION] [WARN]  Wrong driver detected!');
            this.log(`[MIGRATION] Current: ${this.driver.id}`);
            this.log(`[MIGRATION] Recommended: ${bestDriver.driverId} (confidence: ${bestDriver.confidence})`);
            this.log(`[MIGRATION] Reason: ${bestDriver.reason.join(', ')}`);

            // Notify user via Homey notification
            try {
              await this.homey.notifications.createNotification({
                excerpt: `[WARN] Device "${this.getName()}" needs driver change!\n\nCurrent: ${this.driver.id}\nRecommended: ${bestDriver.driverId}\n\nPlease re-pair with the correct driver for full functionality.`
              });
              this.log('[MIGRATION] [OK] User notified');
            } catch (notifErr) {
              this.log('[MIGRATION] [WARN]  Could not send notification:', notifErr.message);
            }
            }
          } else {
            this.log('[MIGRATION] [OK] Driver is correct');
          }
        }
      } catch (adaptErr) {
        this.log('[SMART ADAPT] [WARN]  Adaptation failed:', adaptErr.message);
      }

      // v5.5.32: Initialize DataRecoveryManager for automatic data recovery
      await this._initDataRecoveryManager();

      // v5.5.33: InitializeDataQuery for TRUE HYBRID (ZCL + Tuya)
      await this._initHybridDataQuery();

      // v5.5.453: Apply SDK3 Best Practices (battery, IAS, capabilities)
      await SDK3BestPractices.applyAllBestPractices(this, this.zclNode, {
        hasIASZone: !!this.zclNode?.endpoints?.[1]?.clusters?.iasZone,
        iasEndpoint: 1
      });

      this._initializationComplete = true;
      this.log('[OK] [OK] Background initialization complete!');
      this.log(`   Final power type: ${this.powerType}`);
      this.log(`   Battery type: ${this.batteryType || 'N/A'}`);

      // v5.9.24: Diagnostic summary
      if (this._diag) {
        const rpt = this._diag.getReport();
        if (rpt.count > 0) {
          this.log(`[DIAG] ${rpt.count} issue(s):`);
          rpt.issues.forEach(i => this.log(`[DIAG]  ${i.code}: ${i.msg}`));
        } else {
          this.log('[DIAG] No issues detected');
        }
      }

      // v5.5.855: Start periodic auto-enrichment (15min + hourly scans)
      if (typeof this.initPeriodicAutoEnricher === 'function') {
        this.initPeriodicAutoEnricher();
      }

    } catch (err) {
      this.error('[BACKGROUND] Initialization failed:', err.message);
      this.log('[WARN] Device continues with safe defaults');
    }
  }

  /**
   * v5.8.32: Override setCapabilityValue to feed ALL data into IntelligentDeviceAdapter
   * This is the universal choke point - ALL data (ZCL, Tuya DP, manual) flows through here
   */
  async setCapabilityValue(capabilityId, value) {
    // Feed data to intelligent adapter for learning (non-blocking)
    if (this.intelligentAdapter && typeof this.intelligentAdapter.recordDataPoint === 'function') {
      try {
        this.intelligentAdapter.recordDataPoint(capabilityId, value, 'capability_update');
      } catch (e) { /* non-critical */ }
    }
    // Call parent implementation
    return super.setCapabilityValue(capabilityId, value);
  }

  /**
   * v5.5.32: Initialize DataRecoveryManager for comprehensive data recovery
   * Applies to ALL device types, not just sensors
   */
  async _initDataRecoveryManager() {
    // Skip if already initialized (child class may have done this)
    if (this._dataRecoveryManager) {
      this.log('[DATA-RECOVERY] Already initialized, skipping');
      return;
    }

    // Skip if DataRecoveryManager not available
    if (!DataRecoveryManager) {
      this.log('[DATA-RECOVERY] Module not available');
      return;
    }

    // P2184: Peter overnight OOM - defer recovery engine when heap is critical
    try {
      const BootBudget = require('../performance/BootBudget');
      if (BootBudget.isHeapCritical()) {
        this.log('[DATA-RECOVERY] Skipped init (heap critical - retry on wake)');
        this._deferDataRecoveryInit = true;
        return;
      }
    } catch (_e) { /* BootBudget optional in tests */ }

    try {
      this._dataRecoveryManager = new DataRecoveryManager(this, {
        maxRetries: 5,
        verbose: true,
        injectDefaults: false, // Only inject defaults for sensors
      });
      // v7.5.39: Guard triggerRecovery to prevent crashes if class definition is cached/mismatched
      if (this._dataRecoveryManager && typeof this._dataRecoveryManager.triggerRecovery !== 'function') {
        this._dataRecoveryManager.triggerRecovery = async () => {
          if (typeof this._dataRecoveryManager.forceRecovery === 'function') {
            return this._dataRecoveryManager.forceRecovery();
          }
        };
      }
      await this._dataRecoveryManager.initialize();
      this.log('[DATA-RECOVERY] [OK] DataRecoveryManager initialized for ALL devices');
    } catch (err) {
      this.log('[DATA-RECOVERY] Init failed:', err.message);
    }
  }

  /**
   * v5.5.33: InitializeDataQuery for BOTH ZCL and Tuya queries
   * Applies to ALL device types
   */
  async _initHybridDataQuery() {
    // Skip if already initialized (child class may have done this)
    if (this.DataQuery) {
      this.log('[HYBRID-QUERY] Already initialized, skipping');
      return;
    }

    // Skip if DataQuery not available
    if (!DataQuery) {
      this.log('[HYBRID-QUERY] Module not available');
      return;
    }

    try {
      this.DataQuery = new DataQuery(this);
      await this.DataQuery.initialize();
      this.log('[HYBRID-QUERY] [OK]DataQuery initialized for ALL devices');
    } catch (err) {
      this.log('[HYBRID-QUERY] Init failed:', err.message);
    }
  }

  /**
   * v5.5.929: Universal Protocol Initialization
   * Detects and initializes ZCL, Tuya DP, or protocols
   * Based on Z2M/Hubitat patterns
   */
  async _initUniversalProtocol() {
    try {
      // Detect protocol type
      this._detectedProtocol = detectProtocol(this, this.zclNode);
      this.log(`[UNIVERSAL-INIT] Detected protocol: ${this._detectedProtocol}`);

      // Initialize based on protocol
      switch (this._detectedProtocol) {
      case PROTOCOL.ZCL:
        this.log('[UNIVERSAL-INIT] Initializing ZCL-only mode...');
        await initZCL(this, this.zclNode, this._getZCLClusters());
        break;

      case PROTOCOL.TUYA:
        this.log('[UNIVERSAL-INIT] Initializing Tuya DP mode...');
        await initTuyaDP(this, this.zclNode);
        this._setupTuyaDPHandler();
        break;

      case PROTOCOL.HYBRID:
        this.log('[UNIVERSAL-INIT] Initializing HYBRID mode (ZCL + Tuya)...');
        await initZCL(this, this.zclNode, this._getZCLClusters());
        await initTuyaDP(this, this.zclNode);
        this._setupTuyaDPHandler();
        break;

      default:
        this.log('[UNIVERSAL-INIT] Unknown protocol, trying both...');
        await initZCL(this, this.zclNode, ['onOff']).catch(e => this.warn('[UNIVERSAL-INIT] ZCL fallback failed:', e.message));
        await initTuyaDP(this, this.zclNode).catch(e => this.warn('[UNIVERSAL-INIT] TuyaDP fallback failed:', e.message));
      }

      this.log('[UNIVERSAL-INIT] [OK] Protocol initialization complete');
    } catch (err) {
      this.error('[UNIVERSAL-INIT] Failed:', err.message);
    }
  }

  /**
   * Get ZCL clusters to initialize based on device capabilities
   */
  _getZCLClusters() {
    const clusters = [];
    if (this.hasCapability('onoff')) {clusters.push('onOff');}
    if (this.hasCapability('dim')) {clusters.push('levelControl');}
    if (this.hasCapability('light_hue') || this.hasCapability('light_saturation')) {clusters.push('colorControl');}
    if (this.hasCapability('measure_temperature')) {clusters.push('msTemperatureMeasurement');}
    if (this.hasCapability('measure_humidity')) {clusters.push('msRelativeHumidity');}
    if (this.hasCapability('measure_battery')) {clusters.push('genPowerCfg');}
    if (this.hasCapability('windowcoverings_set')) {clusters.push('closuresWindowCovering');}
    return clusters.length > 0 ? clusters : ['onOff'];
  }

  /**
   * Setup Tuya DP data handler
   */
  _setupTuyaDPHandler() {
    // Define handleTuyaDP if not already defined by child class
    if (!this.handleTuyaDP) {
      this.handleTuyaDP = async (data) => {
        { const _ls = require('../utils/dp-log-sampler'); const _vb = _ls.isVerbose(this); const _c = _ls.compact(data, _vb); if (_ls.shouldLogChange(this, 'bud:' + (data && data.dp), _ls.frameSig(data), _vb)) {this.log('[TUYA-DP] Received:', _c);} } // P3065: compact + change-aware sampling
        
        // Let child classes or managers handle the data
        if (this.tuyaEF00Manager?.handleDP) {
          await this.tuyaEF00Manager.handleDP(data);
        }

        // v5.8.44: DCM processDP is now driver-aware (no-op for dedicated drivers)
        if (this.dynamicCapabilityManager && data?.dp !== undefined) {
          try {
            await this.dynamicCapabilityManager.processDP(data.dp, data.value, data.datatype);
          } catch (e) { /* non-critical */ }
        }

        // Also emit event for flexibility
        this.emit('tuya.dp', data);
      };
    }
  }

  /**
   * v5.5.929: Send Tuya DP command (universal helper)
   * @param {number} dp - Data Point ID
   * @param {any} value - Value to send
   * @param {string} type - Data type: 'bool', 'value', 'enum', 'string'
   */
  async sendTuyaCommand(dp, value, type = 'bool') {
    // Spec 003 T3 (opt-in per profile `collapseCommands`): identical DP write burst collapsed.
    try {
      if (!require('../coordinator/attach').admitCommand(this, `dp${dp}`, value)) {
        this.log(`[COORD] collapsed identical DP${dp} write`);
        return true;
      }
    } catch (_c) { /* soft */ }
    if (this._zbResilience && typeof this._zbResilience.send === 'function') {
      return this._zbResilience.send(() => sendTuyaDP(this, dp, value, type), `dp${dp}`);
    }
    return sendTuyaDP(this, dp, value, type);
  }

  /**
   * Detect power source from device
   * Reads powerSource attribute from Basic cluster
   * SDK3 Method: Uses numeric cluster IDs
   * Enhanced: Checks manual override settings first
   */
  async detectPowerSource() {
    this.log('[SEARCH] Detecting power source...');
    this.log('  Expected: Cluster POWER_CONFIGURATION (ID: 1) or attribute powerSource');

    // Check for manual override in settings
    const manualPowerSource = this.getSetting('power_source');
    if (manualPowerSource && manualPowerSource !== 'auto') {
      this.log(`[TARGET] Manual power source override: ${manualPowerSource}`);
      this.powerType = manualPowerSource.toUpperCase();

      if (this.powerType === 'BATTERY') {
        await this.detectBatteryType();
      }

      await this.setStoreValue('power_type', this.powerType);
      await this.setStoreValue('battery_type', this.batteryType);
      return;
    }

    const firstInit = typeof this.isFirstInit === 'function' ? this.isFirstInit() : false;
    if (!firstInit && isSleepyBattery(this)) {
      const storedPower = this.getStoreValue?.('power_type');
      this.powerType = storedPower || 'BATTERY';
      this.batteryType = this.getStoreValue?.('battery_type') || this.driver?.manifest?.energy?.batteries?.[0] || 'CR2032';
      this.log(`[SEARCH] Skipping ZCL powerSource read on sleepy battery device after first init (using ${this.powerType}/${this.batteryType}, P3671)`);
      return;
    }

    try {
      // Try to read powerSource attribute (Basic cluster 0x0000, attribute 0x0007)
      // CRITICAL FIX: Add timeout to prevent infinite hang + null checks
      if (!this.zclNode || !this.zclNode.endpoints || !this.zclNode.endpoints[1]) {
        this.log('[SEARCH] [WARN] zclNode or endpoints not available, using defaults');
        this.powerType = 'AC';
        this.batteryType = null;
        await this.setStoreValue('power_type', this.powerType);
        await this.setStoreValue('battery_type', this.batteryType);
        return;
      }

      const basicCluster = this.zclNode.endpoints[1].clusters?.basic;

      if (basicCluster && typeof basicCluster.readAttributes === 'function') {
        this.log('[SEARCH] Reading powerSource attribute (5s timeout)...');
        const attributes = await ZigbeeTimeout.readAttributes(basicCluster, ['powerSource'], 5000).catch(err => {
          this.log('[SEARCH] [WARN] Failed to read powerSource:', err.message);
          return null;
        });

        if (attributes?.powerSource !== undefined) {
          const powerSource = attributes; // Already read above with timeout
          this.log('[ZB] PowerSource attribute read:');
          this.log(`  - Raw value: ${JSON.stringify(powerSource)}`);
          this.log(`  - powerSource: ${powerSource.powerSource}`);
          this.log(`  - Type: ${typeof powerSource.powerSource}`);
          this.log(`  - Is battery string: ${powerSource.powerSource === 'battery'}`);
          this.log(`  - Is battery numeric: ${powerSource.powerSource === 3}`);

          // Handle both numeric AND string values (different Zigbee implementations)
          // Numeric: 0x00=Unknown, 0x01=Mains, 0x02=Mains 3-phase, 0x03=Battery, 0x04=DC
          // String: "unknown", "mains", "battery", "dc"

          const powerSourceStr = typeof powerSource.powerSource === 'string' ? powerSource.powerSource.toLowerCase() : null;

          if (powerSource.powerSource === 'battery' || powerSource.powerSource === 3) {
            this.powerType = 'BATTERY';
            this.log('[OK] Detected: Battery Power');
            await this.detectBatteryType();

          } else if (powerSource.powerSource === 0x01 || powerSource.powerSource === 0x02 || powerSource.powerSource === 0x05 || powerSource.powerSource === 0x06 ||
            powerSourceStr === 'mains' || powerSourceStr === 'ac') {
            this.powerType = 'AC';
            this.log('[OK] Detected: AC Mains Power');

          } else if (powerSource.powerSource === 0x04 || powerSourceStr === 'dc') {
            this.powerType = 'DC';
            this.log('[OK] Detected: DC Power');

          } else {
            this.log('[WARN]  Unknown power source value, using fallback detection');
            await this.fallbackPowerDetection();
          }

          // Store power type for future reference
          await this.setStoreValue('power_type', this.powerType);
          await this.setStoreValue('battery_type', this.batteryType);

        } else {
          this.log('[WARN]  PowerSource attribute not available, using fallback');
          await this.fallbackPowerDetection();
        }
      } else {
        this.log('[WARN]  Basic cluster not available, using fallback');
        await this.fallbackPowerDetection();
      }

    } catch (err) {
      this.log('[WARN]  Could not read powerSource:', err.message);
      this.log(`  Error details: ${err.stack || err}`);
      this.log('[INFO] Falling back to cluster detection...');
      this.log('  Checking for presence of powerConfiguration cluster...');

      // Fallback: Check for battery cluster presence
      const endpoint1 = this.zclNode?.endpoints?.[1];
      this.log('  Endpoint 1 clusters:', Object.keys(endpoint1?.clusters || {}).join(', '));

      const hasBatteryCluster = endpoint1?.clusters?.powerConfiguration || endpoint1?.clusters?.genPowerCfg;
      this.log(`  - Has powerConfiguration: ${!!endpoint1?.clusters?.powerConfiguration}`);
      this.log(`  - Has genPowerCfg: ${!!endpoint1?.clusters?.genPowerCfg}`);
      this.log(`  - Has tuyaManufacturer: ${!!endpoint1?.clusters?.tuyaManufacturer}`);
      this.log(`  - Battery cluster found: ${!!hasBatteryCluster}`);

      if (hasBatteryCluster) {
        await this.fallbackPowerDetection();
      } else {
        this.log('[TUYA] [ERR] No Tuya cluster found');
        this.log('[TUYA] [LIST] Available clusters:', Object.keys(endpoint1?.clusters || {}).join(', '));
        this.log('[TUYA] [INFO]  If this is a Tuya device, check cluster names above');
        await this.fallbackPowerDetection();
      }
    }
  }

  /**
   * Fallback power detection using driver configuration
   * Checks energy.batteries array and capabilities
   * CRITICAL: Checks manual override settings FIRST
   */
  async fallbackPowerDetection() {
    this.log('[SYNC] Using fallback power detection...');

    // CRITICAL FIX: Check manual override FIRST (before any fallback logic)
    const manualPowerSource = this.getSetting('power_source');
    if (manualPowerSource && manualPowerSource !== 'auto') {
      this.log(`[OVERRIDE] [PWR] Manual power source: ${manualPowerSource}`);
      this.powerType = manualPowerSource.toUpperCase();

      if (this.powerType === 'BATTERY') {
        const manualBatteryType = this.getSetting('battery_type');
        if (manualBatteryType && manualBatteryType !== 'auto') {
          this.batteryType = manualBatteryType;
          this.log(`[OVERRIDE] [BAT] Manual battery type: ${this.batteryType}`);
        } else {
          await this.detectBatteryType();
        }
      }

      await this.setStoreValue('power_type', this.powerType);
      await this.setStoreValue('battery_type', this.batteryType);
      return; // STOP HERE - manual override takes precedence over all auto-detection
    }

    // Only use automatic detection if NO manual override
    const driverManifest = this.driver.manifest;

    if (driverManifest.energy?.batteries) {
      this.powerType = 'BATTERY';
      const batteries = driverManifest.energy.batteries;
      this.batteryType = batteries[0]; // Use first battery type as default
      this.log(`[OK] Fallback: Battery (${this.batteryType})`);

    } else if (driverManifest.capabilities?.includes('measure_power')) {
      this.powerType = 'AC';
      this.log('[OK] Fallback: AC Mains');

    } else if (driverManifest.capabilities?.includes('measure_voltage')) {
      this.powerType = 'DC';
      this.log('[OK] Fallback: DC Power');

    } else {
      // Default to battery for safety (won't try to read AC attributes)
      this.powerType = 'BATTERY';
      this.batteryType = 'CR2032';
      this.log('[WARN]  Fallback: Assuming Battery (CR2032)');
    }
  }

  /**
   * Detect battery type from voltage
   * Different batteries have different voltage ranges
   * Enhanced: Checks manual override first
   */
  async detectBatteryType() {
    this.log('[BATTERY] Detecting battery type from voltage...');

    // Check for manual override in settings
    const manualBatteryType = this.getSetting('battery_type');
    if (manualBatteryType && manualBatteryType !== 'auto') {
      this.log(`[TARGET] Manual battery type override: ${manualBatteryType}`);
      this.batteryType = manualBatteryType;
      return;
    }

    const firstInit = typeof this.isFirstInit === 'function' ? this.isFirstInit() : false;
    if (!firstInit && isSleepyBattery(this)) {
      const batteries = this.driver?.manifest?.energy?.batteries || ['CR2032'];
      this.batteryType = this.getStoreValue?.('battery_type') || batteries[0] || 'CR2032';
      this.log(`[BATTERY] Skipping ZCL batteryVoltage read on sleepy device after first init (using ${this.batteryType}, P3671)`);
      return;
    }

    try {
      const powerCluster = this.zclNode.endpoints[1]?.clusters?.powerConfiguration;

      if (powerCluster) {
        this.log('[BATTERY] Reading battery voltage (5s timeout)...');
        const batteryVoltage = await ZigbeeTimeout.readAttributes(powerCluster, ['batteryVoltage'], 5000);

        if (batteryVoltage?.batteryVoltage) {
          const voltage = batteryVoltage.batteryVoltage / 10; // Convert to V
          this.log('[DATA] Battery voltage:', voltage, 'V');

          // Store voltage for display and health monitoring
          await this.setStoreValue('battery_voltage', voltage);

          // v5.8.67: Use driver.id for detection (same mfr can be TRV=2xAA or button=CR2032)
          this.batteryType = BatteryManager.detectBatteryTypeFromVoltage(voltage, this.driver?.id || '');
          this.log(`[OK] Intelligent detection: ${this.batteryType} (voltage: ${voltage}V, driver: ${this.driver?.id})`);

          // Get battery health assessment
          const rawPercentage = this.hasCapability('measure_battery')
            ? this.getCapabilityValue('measure_battery')
            : null;
          if (rawPercentage !== null && typeof rawPercentage === 'number') {
            const health = BatteryManager.getBatteryHealth(rawPercentage, voltage, this.batteryType);
            this.log(`[HOSP] Battery health: ${health.status} - ${health.recommendation}`);
            await this.setStoreValue('battery_health', health);
          }
        } else {
          // Use driver config
          const batteries = this.driver.manifest.energy?.batteries || ['CR2032'];
          this.batteryType = batteries[0];
          this.log(`[WARN]  Voltage not available, using config: ${this.batteryType}`);
        }
      }
    } catch (err) {
      this.error('Battery type detection failed:', err.message);
      this.batteryType = 'CR2032'; // Safe default
    }
  }

  /**
   * Configure capabilities based on detected power type
   * Dynamically add/remove capabilities
   * SDK3 Compliant: NO alarm_battery
   */
  async configurePowerCapabilities() {
    this.log('[CFG]  Configuring power-specific capabilities with intelligent detection...');

    try {
      if (this.powerType === 'AC' || this.powerType === 'DC') {
        // Detect available power measurement capabilities
        const available = await PowerManager.detectPowerCapabilities(this.zclNode);
        this.log('[DATA] Power capabilities detected:', available);

        // Store for later use
        await this.setStoreValue('power_capabilities', available);

        // Get recommended capabilities
        const recommended = PowerManager.getRecommendedCapabilities(available, this.powerType);
        this.log('[OK] Recommended capabilities:', recommended);

        // Add available capabilities
        for (const capability of recommended) {
          if (!this.hasCapability(capability)) {
            await Promise.resolve(this.addCapability(capability)).catch(err => {
              this.log(`Failed to add ${capability}:`, err.message);
            });
            this.log(`[OK] Added ${capability}`);
          }
        }

        // Remove capabilities that should be hidden (no data and can't estimate)
        const canEstimate = this.getSetting('enable_power_estimation') !== false;

        // Check each power capability
        for (const capability of ['measure_voltage', 'measure_current', 'measure_power', 'meter_power']) {
          if (this.hasCapability(capability)) {
            const shouldHide = PowerManager.shouldHideCapability(capability, available, canEstimate);

            if (shouldHide) {
              await Promise.resolve(this.removeCapability(capability)).catch(() => { });
              this.log(`[LOCK] Hidden ${capability} (no data available)`);
            }
          }
        }

        // Remove battery if present (shouldn't be for AC/DC)
        if (this.hasCapability('measure_battery')) {
          await Promise.resolve(this.removeCapability('measure_battery')).catch(() => { });
          this.log('[DEL]  Removed measure_battery (AC/DC device)');
        }

      } else if (this.powerType === 'BATTERY') {
        // Battery: Ensure measure_battery is present
        if (!this.hasCapability('measure_battery')) {
          await Promise.resolve(this.addCapability('measure_battery')).catch(() => { });
          this.log('[OK] Added measure_battery capability');
        }

        // Remove AC/DC capabilities if present
        for (const capability of ['measure_power', 'meter_power', 'measure_voltage', 'measure_current']) {
          // WHY(P2792): keep metering owned by the in-place identity layer (mains relay on a button driver)
          let keep = false;
          try { keep = require('./InPlaceIdentityLayer').keepsCapability(this, capability); } catch (_e) { keep = false; }
          if (this.hasCapability(capability) && !keep) {
            await Promise.resolve(this.removeCapability(capability)).catch(() => { });
            this.log(`[DEL]  Removed ${capability} (battery device)`);
          }
        }
      }

      this._invalidateCapabilityMap(); // v9.0.40: capabilities may have changed
      this.log('[OK] Power capabilities configured intelligently');

    } catch (err) {
      this.error('Capability configuration failed:', err.message);
    }
  }

  /**
   * Setup monitoring based on power type
   * SDK3 Compliant battery monitoring
   * ENHANCED: Also configures real-time reporting for all sensor data
   */
  async setupMonitoring() {
    this.log('[DATA] Setting up power monitoring...');

    if (this.powerType === 'BATTERY') {
      await this.setupBatteryMonitoring();
    } else if (this.powerType === 'AC') {
      await this.setupACMonitoring();
    } else if (this.powerType === 'DC') {
      await this.setupDCMonitoring();
    }

    // CRITICAL FIX: Setup real-time reporting for ALL data types
    await this.setupRealtimeReporting();
  }

  /**
   * Setup real-time reporting for all sensor data
   * Configures Zigbee attribute reporting so data updates immediately
   * User can control intervals via settings
   */
  async setupRealtimeReporting() {
    this.log('[REALTIME] \ud83d\udcca Setting up real-time data reporting...');

    try {
      // Check if real-time reporting is enabled
      const enableRealtime = this.getSetting('enable_realtime_reporting');
      if (enableRealtime === false) {
        this.log('[INFO] Real-time reporting disabled by user');
        return;
      }

      // Get reporting intervals from settings (user configurable!)
      const reportInterval = this.getSetting('report_interval') || 60; // seconds
      const minInterval = Math.max(1, Math.floor(reportInterval / 2));
      const maxInterval = reportInterval * 2;

      this.log(`[CONFIG] Report intervals: min=${minInterval}s, max=${maxInterval}s`);

      const endpoint = this.zclNode?.endpoints?.[1];
      if (!endpoint) {
        this.log('[WARN] No endpoint 1, skipping reporting setup');
        return;
      }

      // Configure reporting for each data type
      let configured = 0;
      configured += await this._setupTemperatureReporting(endpoint, minInterval, maxInterval) ? 1 : 0;
      configured += await this._setupHumidityReporting(endpoint, minInterval, maxInterval) ? 1 : 0;
      configured += await this._setupOccupancyReporting(endpoint, minInterval, maxInterval) ? 1 : 0;
      configured += await this._setupIlluminanceReporting(endpoint, minInterval, maxInterval) ? 1 : 0;
      configured += await this._setupOnOffReporting(endpoint, minInterval, maxInterval) ? 1 : 0;
      configured += await this._setupContactReporting(endpoint, minInterval, maxInterval) ? 1 : 0;

      this.log(`[OK] \u2705 Real-time reporting configured (${configured} data types)`);

    } catch (err) {
      this.error('[ERROR] Real-time reporting setup failed:', err.message);
    }
  }

  /**
   * Setup temperature reporting (temps réel!)
   */
  async _setupTemperatureReporting(endpoint, minInterval, maxInterval) {
    if (!this.hasCapability('measure_temperature')) {return false;}

    const cluster = endpoint.clusters?.temperatureMeasurement || endpoint.clusters?.msTemperatureMeasurement;
    if (!cluster) {return false;}

    try {
      await cluster.configureReporting({
        measuredValue: { ...REPORTING.temperature, minInterval, maxInterval }
      });
      this.log('[OK] \ud83c\udf21\ufe0f Temperature reporting configured');
      return true;
    } catch (err) {
      this.log('[WARN] Temperature reporting failed (non-critical):', err.message);
      return false;
    }
  }

  /**
   * Setup humidity reporting (temps réel!)
   */
  async _setupHumidityReporting(endpoint, minInterval, maxInterval) {
    if (!this.hasCapability('measure_humidity')) {return false;}

    const cluster = endpoint.clusters?.relativeHumidity || endpoint.clusters?.msRelativeHumidity;
    if (!cluster) {return false;}

    try {
      await cluster.configureReporting({
        measuredValue: { ...REPORTING.humidity, minInterval, maxInterval }
      });
      this.log('[OK] \ud83d\udca7 Humidity reporting configured');
      return true;
    } catch (err) {
      this.log('[WARN] Humidity reporting failed (non-critical):', err.message);
      return false;
    }
  }

  /**
   * Setup occupancy (motion) reporting (temps réel!)
   */
  async _setupOccupancyReporting(endpoint, minInterval, maxInterval) {
    if (!this.hasCapability('alarm_motion')) {return false;}

    const cluster = endpoint.clusters?.occupancySensing || endpoint.clusters?.msOccupancySensing;
    if (!cluster) {return false;}

    try {
      await cluster.configureReporting({
        occupancy: REPORTING.motion
      });
      this.log('[OK] \ud83d\udeb6 Motion reporting configured (immediate)');
      return true;
    } catch (err) {
      this.log('[WARN] Motion reporting failed (non-critical):', err.message);
      return false;
    }
  }

  /**
   * Setup illuminance reporting (temps réel!)
   */
  async _setupIlluminanceReporting(endpoint, minInterval, maxInterval) {
    if (!this.hasCapability('measure_luminance')) {return false;}

    const cluster = endpoint.clusters?.illuminanceMeasurement || endpoint.clusters?.msIlluminanceMeasurement;
    if (!cluster) {return false;}

    try {
      await cluster.configureReporting({
        measuredValue: { ...REPORTING.luminance, minInterval, maxInterval }
      });
      this.log('[OK] \ud83d\udca1 Luminance reporting configured');
      return true;
    } catch (err) {
      this.log('[WARN] Luminance reporting failed (non-critical):', err.message);
      return false;
    }
  }

  /**
   * Setup on/off reporting (temps réel!)
   */
  async _setupOnOffReporting(endpoint, minInterval, maxInterval) {
    if (!this.hasCapability('onoff')) {return false;}

    const cluster = endpoint.clusters?.onOff;
    if (!cluster) {return false;}

    try {
      await cluster.configureReporting({
        onOff: REPORTING.onoff
      });
      this.log('[OK] \u26a1 OnOff reporting configured (immediate)');
      return true;
    } catch (err) {
      this.log('[WARN] OnOff reporting failed (non-critical):', err.message);
      return false;
    }
  }

  /**
   * Setup contact sensor reporting (temps réel!)
   */
  async _setupContactReporting(endpoint, minInterval, maxInterval) {
    if (!this.hasCapability('alarm_contact')) {return false;}

    // Contact sensors typically use IAS Zone cluster
    const iasZone = endpoint.clusters?.iasZone;
    if (iasZone) {
      this.log('[INFO] Contact uses IAS Zone (events, not reporting)');
      return false; // IAS Zone uses events, not attribute reporting
    }

    // Alternative: onOff cluster for some contacts
    const cluster = endpoint.clusters?.onOff;
    if (!cluster) {return false;}

    try {
      await cluster.configureReporting({
        onOff: REPORTING.onoff
      });
      this.log('[OK] \ud83d\udeaa Contact reporting configured (immediate)');
      return true;
    } catch (err) {
      this.log('[WARN] Contact reporting failed (non-critical):', err.message);
      return false;
    }
  }

  /**
   * Setup battery monitoring (SDK3 compliant)
   * Direct cluster listeners instead of registerCapability
   * Enhanced: Supports Tuya custom clusters
   */
  async setupBatteryMonitoring() {
    this.log('[BATTERY] Setting up battery monitoring...');

    // Try multiple methods for Tuya device compatibility
    if (await this.setupStandardBatteryMonitoring()) {
      this.log('[OK] Standard battery monitoring configured');
      return;
    }

    if (await this.setupTuyaBatteryMonitoring()) {
      this.log('[OK] Tuya battery monitoring configured');
      return;
    }

    if (await this.setupAlternativeEndpointBattery()) {
      this.log('[OK] Alternative endpoint battery configured');
      return;
    }

    this.log('[WARN]  No battery monitoring available (device may not support it)');
  }

  /**
   * Setup standard battery monitoring (SDK3 compliant)
   */
  async setupStandardBatteryMonitoring() {
    // v5.5.34: Skip for devices using Tuya DP battery
    if (this.skipZclBatteryPolling || this.usesTuyaDPBattery) {
      this.log('[BATTERY] Skipping standard battery monitoring (using Tuya DP)');
      return false;
    }

    // WHY(P2290): Z2M #8072 / SH-SC07 - never configureReporting battery on sleepy remotes
    try {
      const profile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
      if (profile?.skipBatteryReporting) {
        this.log('[BATTERY] Skipping configureReporting (profile.skipBatteryReporting)');
        return false;
      }
    } catch (_e) { /* soft */ }

    const firstInit = typeof this.isFirstInit === 'function' ? this.isFirstInit() : false;
    if (!firstInit && isSleepyBattery(this)) {
      this.log('[BATTERY] Skipping active battery read/configureReporting on sleepy device after first init (P3668)');
      return false;
    }

    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      if (!endpoint?.clusters?.powerConfiguration) {
        return false;
      }

      // Read initial battery value IMMEDIATELY
      try {
        const batteryData = await endpoint.clusters.powerConfiguration.readAttributes(['batteryPercentageRemaining', 'batteryVoltage']).catch(err => {
          this.log('[WARN] Could not read initial battery:', err.message);
          return null;
        });
        if (batteryData) {
          // v5.8.67: Zigbee batteryPercentageRemaining is 0-200 (half-percent), divide by 2
          const batteryPercent = BaseUnifiedDevice._safeBatteryPercent(batteryData.batteryPercentageRemaining) ?? 0;
          if (this.hasCapability('measure_battery')) {
            await Promise.resolve(await this.safeSetCapabilityValue('measure_battery', batteryPercent)).catch(() => {});
            this.log(`[BATTERY] Initial battery: ${batteryPercent}%`);
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read initial battery:', err.message);
      }

      await endpoint.clusters.powerConfiguration.configureReporting({
        batteryPercentageRemaining: REPORTING.batteryFast
      });
      this.log('[OK] Battery reporting configured');
      return true;
    } catch (err) {
      this.log('[WARN] Battery reporting failed (non-critical):', err.message);
      return false;
    }
  }

  /**
   * Force read ALL initial values (KPIs)
   */
  async _forceReadAllInitialValues() {
    this.log('[KPI] Force reading all initial KPI values...');

    if (!this.zclNode?.endpoints?.[1]) {
      this.log('[WARN] No endpoint 1 available for initial value read');
      return;
    }

    const endpoint = this.zclNode?.endpoints?.[1];
    let readCount = 0;

    // Temperature
    if (this.hasCapability('measure_temperature')) {
      try {
        const tempCluster = endpoint.clusters?.temperatureMeasurement || endpoint.clusters?.msTemperatureMeasurement;
        if (tempCluster) {
          const temp = await tempCluster.readAttributes(['measuredValue']).catch(() => null);
          if (temp?.measuredValue !== undefined) {
            const tempC = temp.measuredValue / 100;
            await Promise.resolve(await this.safeSetCapabilityValue('measure_temperature', parseFloat(tempC))).catch(() => {});
            this.log(`[KPI] [TEMP] Temperature: ${tempC}°C`);
            readCount++;
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read temperature:', err.message);
      }
    }

    // Humidity
    if (this.hasCapability('measure_humidity')) {
      try {
        const humCluster = endpoint.clusters?.relativeHumidity || endpoint.clusters?.msRelativeHumidity;
        if (humCluster) {
          const hum = await humCluster.readAttributes(['measuredValue']).catch(() => null);
          if (hum?.measuredValue !== undefined) {
            const humPercent = hum.measuredValue / 100;
            await Promise.resolve(await this.safeSetCapabilityValue('measure_humidity', parseFloat(humPercent))).catch(() => {});
            this.log(`[KPI] [WET] Humidity: ${humPercent}%`);
            readCount++;
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read humidity:', err.message);
      }
    }

    // Illuminance
    if (this.hasCapability('measure_luminance')) {
      try {
        const illumCluster = endpoint.clusters?.illuminanceMeasurement || endpoint.clusters?.msIlluminanceMeasurement;
        if (illumCluster) {
          const illum = await illumCluster.readAttributes(['measuredValue']).catch(() => null);
          if (illum?.measuredValue !== undefined) {
            const lux = Math.pow(10, (illum.measuredValue - 1) / 10000);
            await Promise.resolve(await this.safeSetCapabilityValue('measure_luminance', parseFloat(lux))).catch(() => {});
            this.log(`[KPI] [HINT] Illuminance: ${lux} lux`);
            readCount++;
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read illuminance:', err.message);
      }
    }

    // Power (AC devices)
    if (this.hasCapability('measure_power')) {
      try {
        const powerCluster = endpoint.clusters?.electricalMeasurement || endpoint.clusters?.haElectricalMeasurement;
        if (powerCluster) {
          const power = await powerCluster.readAttributes(['activePower']).catch(() => null);
          if (power?.activePower !== undefined) {
            const watts = power.activePower;
            try {
              const { commitCapability } = require('../layers/commitCapability');
              await commitCapability(this, 'measure_power', parseFloat(watts), 'zcl');
            } catch (_e) {
              await Promise.resolve(this.safeSetCapabilityValue
                ? this.safeSetCapabilityValue('measure_power', parseFloat(watts), { source: 'zcl' })
                : this.setCapabilityValue('measure_power', parseFloat(watts))).catch(err => this.error(err));
            }
            this.log(`[KPI] Power: ${watts}W`);
            readCount++;
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read power:', err.message);
      }
    }

    // Voltage
    if (this.hasCapability('measure_voltage')) {
      try {
        const powerCluster = endpoint.clusters?.electricalMeasurement || endpoint.clusters?.haElectricalMeasurement;
        if (powerCluster) {
          const voltage = await powerCluster.readAttributes(['rmsVoltage']).catch(() => null);
          if (voltage?.rmsVoltage !== undefined) {
            const volts = voltage.rmsVoltage;
            try {
              const { commitCapability } = require('../layers/commitCapability');
              await commitCapability(this, 'measure_voltage', parseFloat(volts), 'zcl');
            } catch (_e) {
              await Promise.resolve(this.safeSetCapabilityValue
                ? this.safeSetCapabilityValue('measure_voltage', parseFloat(volts), { source: 'zcl' })
                : this.setCapabilityValue('measure_voltage', parseFloat(volts))).catch(err => this.error(err));
            }
            this.log(`[KPI] Voltage: ${volts}V`);
            readCount++;
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read voltage:', err.message);
      }
    }

    // Current
    if (this.hasCapability('measure_current')) {
      try {
        const powerCluster = endpoint.clusters?.electricalMeasurement || endpoint.clusters?.haElectricalMeasurement;
        if (powerCluster) {
          const current = await powerCluster.readAttributes(['rmsCurrent']).catch(() => null);
          if (current?.rmsCurrent !== undefined) {
            const amps = current.rmsCurrent / 1000; // mA to A
            try {
              const { commitCapability } = require('../layers/commitCapability');
              await commitCapability(this, 'measure_current', parseFloat(amps), 'zcl');
            } catch (_e) {
              await Promise.resolve(this.safeSetCapabilityValue
                ? this.safeSetCapabilityValue('measure_current', parseFloat(amps), { source: 'zcl' })
                : this.setCapabilityValue('measure_current', parseFloat(amps))).catch(err => this.error(err));
            }
            this.log(`[KPI] Current: ${amps}A`);
            readCount++;
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read current:', err.message);
      }
    }

    // OnOff state
    if (this.hasCapability('onoff')) {
      try {
        const onOffCluster = endpoint.clusters?.onOff;
        if (onOffCluster) {
          const state = await onOffCluster.readAttributes(['onOff']).catch(() => null);
          if (state?.onOff !== undefined) {
            await this.safeSetCapabilityValue('onoff', state.onOff, { source: 'zcl' }).catch(err => this.error(err));
            this.log(`[KPI] [HINT] OnOff: ${state.onOff ? 'ON' : 'OFF'}`);
            readCount++;
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read onoff:', err.message);
      }
    }

    // Occupancy (Motion sensors)
    if (this.hasCapability('alarm_motion')) {
      try {
        const occCluster = endpoint.clusters?.occupancySensing || endpoint.clusters?.msOccupancySensing;
        if (occCluster) {
          const occ = await occCluster.readAttributes(['occupancy']).catch(() => null);
          if (occ?.occupancy !== undefined) {
            const occupied = (occ.occupancy & 1) === 1;
            await this.safeSetCapabilityValue('alarm_motion', occupied, { source: 'zcl' }).catch(err => this.error(err));
            this.log(`[KPI] [WALK] Motion: ${occupied ? 'DETECTED' : 'CLEAR'}`);
            readCount++;
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read occupancy:', err.message);
      }
    }

    // Contact (Door sensors)
    if (this.hasCapability('alarm_contact')) {
      try {
        const iasCluster = endpoint.clusters?.iasZone;
        if (iasCluster) {
          const zone = await iasCluster.readAttributes(['zoneStatus']).catch(() => null);
          if (zone?.zoneStatus !== undefined) {
            const open = (zone.zoneStatus & 1) === 1;
            await this.safeSetCapabilityValue('alarm_contact', open, { source: 'zcl' }).catch(err => this.error(err));
            this.log(`[KPI] [DOOR] Contact: ${open ? 'OPEN' : 'CLOSED'}`);
            readCount++;
          }
        }
      } catch (err) {
        this.log('[WARN] Failed to read contact:', err.message);
      }
    }

    this.log(`[OK] [OK] Read ${readCount} initial KPI values`);
  }

  /**
   * LEGACY SUPPORT: registerBatteryCapability (v4.1.x compatibility)
   * Uses registerCapability() with getOnStart: true (AUTO reads initial value!)
   */
  async registerBatteryCapability(options = {}) {
    const {
      cluster = 'powerConfiguration',
      attribute = 'batteryPercentageRemaining',
      minInterval = 300,
      maxInterval = 3600,
      minChange = 2
    } = options;

    try {
      await this.registerCapability('measure_battery', cluster, {
        get: attribute,
        report: attribute,
        reportOpts: {
          configureAttributeReporting: {
            minInterval,
            maxInterval,
            minChange
          }
        },
        getOpts: {
          getOnStart: true,  // [OK] AUTO READ at start!
          getOnOnline: true   // [OK] AUTO READ when online!
        },
        reportParser: value => {
          return BaseUnifiedDevice._safeBatteryPercent(value) ?? 0; // Zigbee reports 0-200, we want 0-100
        }
      });

      this.log('[LEGACY] Battery capability registered successfully (v4.1.x style)');
    } catch (err) {
      this.error('Error registering battery capability:', err);
    }
  }

  /**
   * SDK3: Register temperature capability with direct cluster access
   */
  async registerTemperatureCapability() {
    // v5.3.61: Guard against multiple registrations
    if (this._tempCapabilityRegistered) {
      this.log('[TEMP] [WARN] Already registered, skipping');
      return;
    }
    this._tempCapabilityRegistered = true;

    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      const tempCluster = endpoint?.clusters?.msTemperatureMeasurement;

      if (!tempCluster) {
        this.log('[TEMP] [WARN]  Temperature cluster not available');
        return;
      }

      // v5.3.61: Increase max listeners to prevent warnings
      if (typeof tempCluster.setMaxListeners === 'function') {
        tempCluster.setMaxListeners(50);
      }

      // v5.3.61: Ensure capability exists before adding listener
      if (!this.hasCapability('measure_temperature')) {
        try {
          await this.addCapability('measure_temperature');
          this._invalidateCapabilityMap(); // v9.0.40: capability list changed
          this.log('[TEMP] + Added measure_temperature capability');
        } catch (err) {
          this.log('[TEMP] [WARN] Could not add capability:', err.message);
        }
      }

      // SDK3: Direct cluster listener
      tempCluster.on('attr.measuredValue', async (value) => {
        const temp = value / 100;
        if (this._shouldThrottleCap('measure_temperature', temp)) {return;}
        this.log(`[TEMP] Temperature: ${temp}C`);
        if (this.hasCapability('measure_temperature')) {
          await this.safeSetCapabilityValue('measure_temperature', parseFloat(temp)).catch(() => {});
        }
      });

      // Configure reporting
      try {
        await tempCluster.configureReporting({
          measuredValue: REPORTING.temperature
        });
        this.log('[TEMP] [OK] Reporting configured');
      } catch (err) {
        this.log('[TEMP] [WARN]  Reporting config failed:', err.message);
      }

      // Read initial value
      try {
        const { measuredValue } = await tempCluster.readAttributes(['measuredValue']);
        const temp = measuredValue / 100;
        this.log(`[TEMP] [STAT] Initial: ${temp}°C`);
        if (this.hasCapability('measure_temperature')) {
          await this.safeSetCapabilityValue('measure_temperature', parseFloat(temp)).catch(() => {});
        }
      } catch (err) {
        this.log('[TEMP] [WARN]  Initial read failed:', err.message);
      }

      this.log('[TEMP] [OK] Temperature capability registered (SDK3)');
    } catch (err) {
      this.error('[TEMP] [ERR] Registration failed:', err);
    }
  }

  /**
   * SDK3: Register humidity capability with direct cluster access
   */
  async registerHumidityCapability() {
    // v5.3.61: Guard against multiple registrations
    if (this._humidCapabilityRegistered) {
      this.log('[HUMID] [WARN] Already registered, skipping');
      return;
    }
    this._humidCapabilityRegistered = true;

    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      const humidCluster = endpoint?.clusters?.msRelativeHumidity;

      if (!humidCluster) {
        this.log('[HUMID] [WARN]  Humidity cluster not available');
        return;
      }

      // v5.3.61: Increase max listeners to prevent warnings
      if (typeof humidCluster.setMaxListeners === 'function') {
        humidCluster.setMaxListeners(50);
      }

      // v5.3.61: Ensure capability exists before adding listener
      if (!this.hasCapability('measure_humidity')) {
        try {
          await this.addCapability('measure_humidity');
          this._invalidateCapabilityMap(); // v9.0.40: capability list changed
          this.log('[HUMID] + Added measure_humidity capability');
        } catch (err) {
          this.log('[HUMID] [WARN] Could not add capability:', err.message);
        }
      }

      // SDK3: Direct cluster listener
      humidCluster.on('attr.measuredValue', async (value) => {
        const humidity = value / 100;
        if (this._shouldThrottleCap('measure_humidity', humidity)) {return;}
        this.log(`[HUMID] Humidity: ${humidity}%`);
        if (this.hasCapability('measure_humidity')) {
          await this.safeSetCapabilityValue('measure_humidity', parseFloat(humidity)).catch(() => {});
        }
      });

      // Configure reporting
      try {
        await humidCluster.configureReporting({
          measuredValue: REPORTING.humidity
        });
        this.log('[HUMID] [OK] Reporting configured');
      } catch (err) {
        this.log('[HUMID] [WARN]  Reporting config failed:', err.message);
      }

      // Read initial value
      try {
        const { measuredValue } = await humidCluster.readAttributes(['measuredValue']);
        const humidity = measuredValue / 100;
        this.log(`[HUMID] [STAT] Initial: ${humidity}%`);
        if (this.hasCapability('measure_humidity')) {
          await this.safeSetCapabilityValue('measure_humidity', parseFloat(humidity)).catch(() => {});
        }
      } catch (err) {
        this.log('[HUMID] [WARN]  Initial read failed:', err.message);
      }

      this.log('[HUMID] [OK] Humidity capability registered (SDK3)');
    } catch (err) {
      this.error('[HUMID] [ERR] Registration failed:', err);
    }
  }

  /**
   * SDK3: Register luminance capability with direct cluster access
   */
  async registerLuminanceCapability() {
    // v5.3.61: Guard against multiple registrations
    if (this._luxCapabilityRegistered) {
      this.log('[LUX] [WARN] Already registered, skipping');
      return;
    }
    this._luxCapabilityRegistered = true;

    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      const luxCluster = endpoint?.clusters?.msIlluminanceMeasurement;

      if (!luxCluster) {
        this.log('[LUX] [WARN]  Illuminance cluster not available');
        return;
      }

      // v5.3.61: Increase max listeners to prevent warnings
      if (typeof luxCluster.setMaxListeners === 'function') {
        luxCluster.setMaxListeners(50);
      }

      // SDK3: Direct cluster listener
      luxCluster.on('attr.measuredValue', async (value) => {
        const lux = Math.pow(10, (value - 1) / 10000);
        this.log(`[LUX] Luminance: ${lux.toFixed(1)} lux`);
        if (this.hasCapability('measure_luminance')) {
          await this.safeSetCapabilityValue('measure_luminance', parseFloat(lux)).catch(() => {});
        }
      });

      // Configure reporting
      try {
        await luxCluster.configureReporting({
          measuredValue: REPORTING.luminance
        });
        this.log('[LUX] [OK] Reporting configured');
      } catch (err) {
        this.log('[LUX] [WARN]  Reporting config failed:', err.message);
      }

      // Read initial value
      try {
        const { measuredValue } = await luxCluster.readAttributes(['measuredValue']);
        const lux = Math.pow(10, (measuredValue - 1) / 10000);
        this.log(`[LUX] [STAT] Initial: ${lux.toFixed(1)} lux`);
        if (this.hasCapability('measure_luminance')) {
          await this.safeSetCapabilityValue('measure_luminance', parseFloat(lux)).catch(() => {});
        }
      } catch (err) {
        this.log('[LUX] [WARN]  Initial read failed:', err.message);
      }

      this.log('[LUX] [OK] Luminance capability registered (SDK3)');
    } catch (err) {
      this.error('[LUX] [ERR] Registration failed:', err);
    }
  }

  /**
   * LEGACY SUPPORT: registerOnOffCapability (v4.1.x compatibility)
   */
  async registerOnOffCapability() {
    try {
      await this.registerCapability('onoff', CLUSTER.ON_OFF, {
        getOpts: {
          getOnStart: true,
          getOnOnline: true
        }
      });

      this.log('[LEGACY] OnOff capability registered successfully');
    } catch (err) {
      this.error('Error registering onoff capability:', err);
    }
  }

  /**
   * Get power type for use in child classes
   */
  getPowerType() {
    return this.powerType;
  }

  /**
   * Get battery type for use in child classes
   */
  getBatteryType() {
    return this.batteryType;
  }

  /**
   * v5.8.67: Non-linear voltage-to-percent fallback (CR2032 curve, mV input)
   * Used when SmartBatteryManager is not available
   */
  _voltageToPercentFallback(mV) {
    const curve = [[3000,100],[2950,95],[2900,90],[2850,85],[2800,80],[2750,70],[2700,60],[2650,50],[2600,40],[2550,30],[2500,20],[2400,10],[2300,5],[2100,0]];
    if (mV >= curve[0][0]) {return 100;}
    if (mV <= curve[curve.length - 1][0]) {return 0;}
    for (let i = 0; i < curve.length - 1; i++) {
      const [vH, pH] = curve[i];
      const [vL, pL] = curve[i + 1];
      if (mV >= vL && mV <= vH) {
        return Math.round(pL + ((mV - vL) / (vH - vL)) * (pH - pL));
      }
    }
    return 0;
  }

  /**
   * v5.8.70: Anti-flood capability throttle
   * @returns {boolean} true if update should be skipped
   */
  _shouldThrottleCap(cap, newVal) {
    const now = Date.now();
    if (!this._capFloodGuard) {this._capFloodGuard = {};}
    const t = this._capFloodGuard[cap] || { time: 0 };
    const prev = this.getCapabilityValue(cap);
    if (prev === newVal) {return true;}
    const elapsed = now - t.time;
    const cfg = { measure_battery: [300000,2], measure_temperature: [30000,0.3], measure_humidity: [30000,2] };
    const [minMs, sig] = cfg[cap] || [10000, null];
    if (elapsed < minMs) {
      if (sig && typeof newVal === 'number' && typeof prev === 'number') {
        if (Math.abs(newVal - prev) < sig) {return true;}
      } else { return true; }
    }
    this._capFloodGuard[cap] = { time: now };
    return false;
  }

  /** v5.8.70: Shorthand for battery throttle */
  _shouldThrottleBattery(v) { return this._shouldThrottleCap('measure_battery', v); }

  /**
   * Check if device is battery powered
   */
  isBatteryPowered() {
    return this.powerType === 'BATTERY';
  }

  /**
   * Check if device is AC powered
   */
  isACPowered() {
    return this.powerType === 'AC';
  }

  /**
   * REMOVED: configureAttributeReporting override (caused infinite recursion)
   *
   * Drivers now call super.configureAttributeReporting() directly with numeric cluster IDs
   */

  /**
   * Get IEEE Address with fallbacks
   * Uses official SDK v3 getNode() method with fallback to getData()
   */
  async getIeeeAddress() {
    return ZigbeeHelpers.getIeeeAddress(this);
  }

  /**
   * Helper to setup cluster listener with auto-conversion
   */
  setupClusterListener(endpoint, clusterSpec, attribute, callback) {
    return ZigbeeHelpers.setupClusterListener(endpoint, clusterSpec, attribute, callback, this);
  }

  /**
   * Helper to get cluster with fallbacks
   */
  getCluster(endpoint, clusterSpec) {
    return ZigbeeHelpers.getCluster(endpoint, clusterSpec);
  }

  /**
   * Check if device is DC powered
   */
  isDCPowered() {
    return this.powerType === 'DC';
  }

  /**
   * Enhanced battery monitoring with threshold alerts
   * Triggers flow cards when thresholds are reached
   */
  async monitorBatteryThresholds(batteryLevel) {
    if (!batteryLevel || !this.isBatteryPowered()) {return;}

    const lowThreshold = this.getSetting('battery_low_threshold') || 20;
    const criticalThreshold = this.getSetting('battery_critical_threshold') || 10;
    const enableNotifications = this.getSetting('enable_battery_notifications') !== false;

    const previousLevel = this.getStoreValue('previous_battery_level') || 100;

    // Check for low battery (crossing threshold)
    if (previousLevel > lowThreshold && batteryLevel <= lowThreshold && enableNotifications) {
      this.log(`[WARN] Battery LOW: ${batteryLevel}% (threshold: ${lowThreshold}%)`);

      const voltage = this.getStoreValue('battery_voltage') || 0;

      // Only trigger if device HAS battery capability
      if (this.hasCapability('measure_battery')) {
        safeFlowCard(this.homey, 'getDeviceTriggerCard', 'low_battery_warning')
          .trigger(this, { device_name: this.getName(), battery_level: batteryLevel })
          .catch(err => this.log('[FLOW] low_battery_warning not available (normal if not defined)'));
      }
    }

    // Check for critical battery (crossing threshold)
    if (previousLevel > criticalThreshold && batteryLevel <= criticalThreshold && enableNotifications) {
      this.log(`[ALARM] Battery CRITICAL: ${batteryLevel}% (threshold: ${criticalThreshold}%)`);

      const voltage = this.getStoreValue('battery_voltage') || 0;

      // Only trigger if device HAS battery capability
      if (this.hasCapability('measure_battery')) {
        safeFlowCard(this.homey, 'getDeviceTriggerCard', 'low_battery_warning')
          .trigger(this, { device_name: this.getName(), battery_level: batteryLevel })
          .catch(err => this.log('[FLOW] low_battery_warning not available'));
      }
    }

    // Check for fully charged
    if (previousLevel < 100 && batteryLevel === 100 && enableNotifications) {
      this.log('[OK] Battery fully charged: 100%');

      // battery_charged flow card - silently skip if not available
      if (this.hasCapability('measure_battery')) {
        this.log('[OK] Battery fully charged: 100%');
      }
    }

    // Store current level for next comparison
    await this.setStoreValue('previous_battery_level', batteryLevel);
  }

  /**
   * Handle settings changes
   * Re-detect power/battery when manual settings change
   */
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    if (Array.isArray(changedKeys) && changedKeys.includes('coordinator_mode')) {
      try { require('../coordinator/attach').resetCoordinator(this); } catch (_c) { /* soft */ }
    }
    this.log('Settings changed:', changedKeys);

    // Power source manually changed
    if (changedKeys.includes('power_source')) {
      this.log('Power source setting changed, re-detecting...');
      await this.detectPowerSource();
      await this.configurePowerCapabilities();

      // Trigger power source changed flow
      safeFlowCard(this.homey, 'getDeviceTriggerCard', 'power_source_changed')
        .trigger(this, { power_source: this.powerType.toLowerCase() })
        .catch(err => this.error('Failed to trigger power_source_changed:', err));
    }

    // Battery type manually changed
    if (changedKeys.includes('battery_type') && this.isBatteryPowered()) {
      this.log('Battery type setting changed, re-detecting...');
      await this.detectBatteryType();
    }

    // Energy optimization mode changed
    if (changedKeys.includes('optimization_mode')) {
      this.log('Energy optimization changed:', newSettings.optimization_mode);
      await this.applyEnergyOptimization(newSettings.optimization_mode);
    }

    return true;
  }

  /**
   * Apply energy optimization settings
   * Adjusts polling intervals and reporting
   */
  async applyEnergyOptimization(mode) {
    this.log(`[BATTERY] Applying energy optimization: ${mode}`);

    // WHY(P2723): settings UI still exposes optimization_mode + battery_report_interval on
    // sleepy remotes (Bastien TS004x). Changing them must NOT configureReporting - Homey TX
    // storm -> 65-84% TX Error on enddevices (live Zigbee tools 2026-09-24).
    try {
      const profile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
      if (profile?.skipBatteryReporting || profile?.noEf00Tx) {
        this.log('[BATTERY] P2723 skip applyEnergyOptimization configureReporting (skipBatteryReporting)');
        return;
      }
    } catch (_e) { /* soft */ }

    // Different modes affect polling frequency
    const reportInterval = this.getSetting('battery_report_interval') || 24;

    try {
      if (this.isBatteryPowered() && this.zclNode.endpoints[1]?.clusters?.powerConfiguration) {
        const powerCluster = this.zclNode?.endpoints?.[1]?.clusters?.powerConfiguration;

        // Configure reporting based on mode
        let minInterval, maxInterval;

        switch (mode) {
        case 'performance':
          minInterval = reportInterval * 1800; // Half of interval
          maxInterval = reportInterval * 3600; // Full interval
          break;
        case 'balanced':
          minInterval = reportInterval * 3600; // Full interval
          maxInterval = reportInterval * 7200; // Double interval
          break;
        case 'power_saving':
          minInterval = reportInterval * 7200; // Double interval
          maxInterval = reportInterval * 14400; // Quadruple interval
          break;
        default:
          minInterval = reportInterval * 3600;
          maxInterval = reportInterval * 7200;
        }

        await powerCluster.configureReporting({
          batteryPercentageRemaining: {
            minInterval,
            maxInterval,
            minChange: mode === 'performance' ? 1 : mode === 'balanced' ? 5 : 10
          }
        }).catch(err => this.log('Configure reporting failed (non-critical):', err.message));

        this.log(`[OK] Energy optimization applied: ${mode}`);
      }
    } catch (err) {
      this.error('Energy optimization failed:', err.message);
    }
  }

  /**
   * Request immediate battery update (for flow action)
   */
  async requestBatteryUpdate() {
    if (!this.isBatteryPowered()) {
      throw new Error('Device is not battery powered');
    }

    // WHY(P2723): flow/action must not ZCL-read sleepy remotes (same TX storm class)
    try {
      const profile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
      if (profile?.skipBatteryReporting || profile?.noEf00Tx) {
        this.log('[BATTERY] P2723 skip requestBatteryUpdate ZCL read (skipBatteryReporting)');
        return this.hasCapability('measure_battery') ? this.getCapabilityValue('measure_battery') : null;
      }
    } catch (_e) { /* soft */ }

    this.log('[ZB] Requesting battery update...');

    try {
      const powerCluster = this.zclNode.endpoints[1]?.clusters?.powerConfiguration;
      if (powerCluster) {
        const battery = await powerCluster.readAttributes(['batteryPercentageRemaining']);

        if (battery?.batteryPercentageRemaining !== undefined) {
          const level = BaseUnifiedDevice._safeBatteryPercent(battery.batteryPercentageRemaining) ?? 0;
          if (this.hasCapability('measure_battery')) {
            await this.safeSetCapabilityValue('measure_battery', parseFloat(level)).catch(() => {});
          }
          await this.monitorBatteryThresholds(level);

          this.log(`[OK] Battery updated: ${level}%`);
          return level;
        }
      }
    } catch (err) {
      this.error('Battery update failed:', err.message);
      throw err;
    }
  }

  /**
   * Handle endpoint commands (multi-gang switches, multi-port devices)
   * CRITICAL: This method MUST exist for commandListener to work
   * v5.5.396: CYRIL FIX - Don't add onoff to button devices!
   */
  async handleEndpointCommand(endpointId, clusterName, command, payload = {}) {
    this.log(`[CMD] [IN] Endpoint ${endpointId} ${clusterName}.${command}`, payload);

    try {
      // v5.5.396/v9.0.149: Button devices should never become switches here.
      // Convert standard ZCL commands into button flow actions across clusters.
      const isButtonDevice = this._forcedDeviceType === 'BUTTON' ||
        this._forbiddenCapabilities?.includes('onoff') ||
        this.driver?.manifest?.class === 'button';

      if (isButtonDevice) {
        const buttonIndex = endpointId || 1;
        const rawCommand = payload?._rawCommand || command;
        const rawLower = String(rawCommand || command || '').toLowerCase();
        const triggerButton = async (pressType, count = 1) => {
          this.log(`[CMD] Button press detected on endpoint ${buttonIndex}: ${pressType}`);
          if (typeof this.triggerButtonPress === 'function') {
            await this.triggerButtonPress(buttonIndex, pressType, count, { source: 'physical' });
          } else {
            // v10.3.0 FIX (B12): 'button_${i}_pressed' cards don't exist in
            // app.json - use the real generic 'button_pressed' card with
            // its declared 'button'/'type' tokens.
            try {
              const flowTrigger = this.homey?.flow?.getDeviceTriggerCard('button_pressed');
              if (flowTrigger) {
                await flowTrigger.trigger(this, { button: String(buttonIndex), type: pressType }, {}).catch(() => { });
              }
            } catch (err) {
              this.log('[CMD] Flow card button_pressed unavailable:', err.message);
            }
          }
          this.log(`[CMD] Button ${buttonIndex} ${pressType} press triggered`);
        };

        if (clusterName === 'onOff') {
          const pressType = rawLower.includes('toggle')
            ? rawLower.includes('command') ? 'long' : 'single'
            : rawLower.includes('on')
              ? 'single'
              : rawLower.includes('off')
                ? 'double'
                : 'single';
          await triggerButton(pressType, pressType === 'double' ? 2 : 1);
          return;
        }

        if (clusterName === 'scenes') {
          const sceneId = payload?.sceneId ?? payload?.sceneid ?? payload?.scene ?? payload?.value ?? 0;
          await triggerButton(resolvePressType(sceneId, 'CMD-scene'));
          return;
        }

        if (clusterName === 'levelControl') {
          const pressType = rawLower.includes('move')
            ? 'long'
            : rawLower.includes('stop')
              ? 'release'
              : 'single';
          await triggerButton(pressType);
          return;
        }

        if (clusterName === 'multistateInput') {
          const value = payload?.presentValue ?? payload?.value ?? payload;
          await triggerButton(resolvePressType(value, 'CMD-multistate'));
          return;
        }
      }

      // OnOff commands
      if (clusterName === 'onOff') {
        // Normal switch/plug behavior
        if (command === 'on' || command === 'off') {
          const state = command === 'on';
          const cap = endpointId > 1 ? `onoff.ep${endpointId}` : 'onoff';

          if (!this.hasCapability(cap)) {
            await Promise.resolve(this.addCapability(cap)).catch(err => this.error(err));
          }

          await this.safeSetCapabilityValue(cap, state, { source: 'zcl' }).catch(err => this.error(err));
          this.log(`[CMD] [OK] ${cap} = ${state}`);
          return;
        }

        if (command === 'toggle') {
          const cap = endpointId > 1 ? `onoff.ep${endpointId}` : 'onoff';
          const current = await Promise.resolve(this.getCapabilityValue(cap)).catch(() => false);
          await this.safeSetCapabilityValue(cap, !current, { source: 'zcl' }).catch(err => this.error(err));
          return;
        }
      }

      this.log(`[CMD] [WARN]  Unhandled: ${clusterName}.${command}`);
    } catch (err) {
      this.error('[CMD] Error:', err);
    }
  }

  /**
   * Safe bind with guards (prevents crashes)
   */
  async safeBind(cluster, targetEndpoint) {
    if (!cluster || typeof cluster.bind !== 'function') {
      this.log('[BIND] [INFO]  bind() not supported, skipping');
      return false;
    }

    try {
      await cluster.bind(targetEndpoint).catch(() => { });
      this.log('[BIND] [OK] Succeeded');
      return true;
    } catch (err) {
      this.log('[BIND] [WARN]  Failed (non-critical):', err.message);
      return false;
    }
  }

  /**
   * Tuya DP Pool Management
   */
  ensureDpMapping() {
    this.dpMap = this.dpMap || {};
    this.dpPool = this.dpPool || [
      'tuya_dp_1', 'tuya_dp_2', 'tuya_dp_3', 'tuya_dp_4',
      'tuya_dp_5', 'tuya_dp_6', 'tuya_dp_7', 'tuya_dp_8'
    ];
  }

  async setTuyaDpValue(dp, value) {
    this.ensureDpMapping();
    let cap = this.dpMap[dp];

    if (cap === 'failed') {return;}

    if (!cap) {
      cap = this.dpPool.find(c => !this.getCapabilities().includes(c));
      if (!cap) {
        this.warn('[DP] No free slot!');
        return;
      }
      this.dpMap[dp] = cap;
      if (!this.hasCapability(cap)) {
        try {
          await this.addCapability(cap);
          this._invalidateCapabilityMap(); // v9.0.40: capability list changed
        } catch (err) {
          this.log(`[DP] Skipping DP ${dp}: capability ${cap} not registered (${err.message})`);
          this.dpMap[dp] = 'failed';
          return;
        }
      }
      this.log(`[DP] Mapped ${dp} -> ${cap}`);
    }

    await Promise.resolve(this.safeSetCapabilityValue(cap, value)).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
  }

  /**
   * Migrate capabilities for existing devices (add missing ones)
   */
  async migrateCapabilities() {
    this.log('[MIGRATE] [SYNC] Checking for missing capabilities...');

    try {
      // v5.2.78: Guard against deleted/ghost devices
      // Check if device is still valid before attempting any capability changes
      try {
        const deviceData = this.getData?.();
        if (!deviceData || !deviceData.id) {
          this.log('[MIGRATE] [WARN] Device data not available - skipping migration');
          return;
        }
        // Additional check: try to access a device property that would fail on deleted device
        const available = this.getAvailable?.();
        if (available === undefined && !this.zclNode) {
          this.log('[MIGRATE] [WARN] Device may be deleted - skipping migration');
          return;
        }
      } catch (guardErr) {
        this.log('[MIGRATE] [WARN] Device validation failed - likely deleted:', guardErr.message);
        return;
      }

      const driverManifest = this.driver?.manifest;
      if (!driverManifest || !driverManifest.capabilities) {
        this.log('[MIGRATE] [WARN] No driver manifest capabilities found');
        return;
      }

      const expectedCapabilities = driverManifest.capabilities;
      const currentCapabilities = this.getCapabilities();

      this.log(`[MIGRATE] Expected: ${JSON.stringify(expectedCapabilities)}`);
      this.log(`[MIGRATE] Current: ${JSON.stringify(currentCapabilities)}`);

      // Add missing capabilities
      for (const cap of expectedCapabilities) {
        if (!this.hasCapability(cap)) {
          this.log(`[MIGRATE] + Adding missing capability: ${cap}`);
          try {
            await this.addCapability(cap);
            this.log(`[MIGRATE] [OK] Added: ${cap}`);
          } catch (err) {
            // v5.2.78: Handle "Not Found" errors gracefully (device deleted)
            if (err.message?.includes('Not Found') || err.message?.includes('Device with ID')) {
              this.log('[MIGRATE] [WARN] Device no longer exists - stopping migration');
              return; // Stop trying if device is gone
            }
            this.error(`[MIGRATE] [ERR] Failed to add ${cap}:`, err.message);
          }
        }
      }

      // CRITICAL: Remove capabilities NOT in manifest (legacy cleanup)
      for (const cap of currentCapabilities) {
        if (!expectedCapabilities.includes(cap) && cap.startsWith('measure_battery')) {
          this.log(`[MIGRATE] [DEL] Removing legacy capability: ${cap}`);
          try {
            await this.removeCapability(cap);
            this.log(`[MIGRATE] [OK] Removed legacy: ${cap}`);
          } catch (err) {
            this.error(`[MIGRATE] [ERR] Failed to remove ${cap}:`, err.message);
          }
        }
      }

      this._invalidateCapabilityMap(); // v9.0.40: capabilities may have changed
      this.log('[MIGRATE] [OK] Capability migration complete');
    } catch (err) {
      this.error('[MIGRATE] [ERR] Migration failed:', err.message);
    }
  }

  /**
   * Force initial read of all attributes (fallback for non-reporting devices)
   * v5.2.80: Enhanced with HYBRID mode support and better retry logic
   * v5.2.84: Skip for pure Tuya DP devices (avoids timeouts)
   */
  async forceInitialRead() {
    this.log('[INITIAL-READ] [DOC] Force reading all attributes...');

    // v5.2.84: Skip for pure Tuya DP devices - they use DP events, not ZCL reads
    // v5.6.0: FIX - Use correct settings keys (zb_model_id NOT zb_modelId)
    const modelId = this.getSetting?.('zb_model_id') || this.getSetting?.('zb_modelId') || '';
    const mfr = this.getSetting?.('zb_manufacturer_name') || this.getSetting?.('zb_manufacturerName') || '';
    const isPureTuyaDP = (equalsCI(modelId, 'TS0601') || startsWithCI(mfr, '_TZE')) && this._isPureTuyaDP;

    if (isPureTuyaDP) {
      this.log('[INITIAL-READ] [INFO] Pure Tuya DP device - sending dataQuery instead of ZCL reads');
      await this._sendInitialDataQuery();
      return;
    }

    // v5.2.80: Check if we're in HYBRID mode (use standard clusters for TS0601)
    const isHybridMode = this.protocolRouter?.protocol === 'HYBRID';
    if (isHybridMode) {
      this.log('[INITIAL-READ] [SYNC] HYBRID mode - prioritizing standard cluster reads');
    }

    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      if (!endpoint) {
        this.log('[INITIAL-READ] [WARN] No endpoint 1 available');
        return;
      }

      // Log available clusters for debugging
      const clusterNames = Object.keys(endpoint.clusters || {});
      this.log(`[INITIAL-READ] Available clusters: ${clusterNames.join(', ')}`);

      // Battery - ENHANCED with voltage fallback and timeout
      // v5.5.34: Skip ZCL battery read for devices using Tuya DP battery
      if (this.hasCapability('measure_battery') && endpoint.clusters?.powerConfiguration && !this.skipZclBatteryPolling && !this.usesTuyaDPBattery) {
        try {
          this.log('[INITIAL-READ] [BAT] Reading battery (timeout: 5s)...');
          const batteryPromise = endpoint.clusters.powerConfiguration.readAttributes(['batteryPercentageRemaining']);
          const batteryData = await Promise.race([
            batteryPromise,
            new Promise((_, reject) => safeSetTimeout(this, () => { if (this._destroyed) {return;} reject(new Error('Timeout')); }, 5000))
          ]).catch(() => null);

          if (batteryData && batteryData.batteryPercentageRemaining != null) {
            const battery = BaseUnifiedDevice._safeBatteryPercent(batteryData.batteryPercentageRemaining) ?? 0;
            this.log(`[INITIAL-READ] [OK] Battery: ${battery}%`);
            if (this.hasCapability('measure_battery')) {
              await this.safeSetCapabilityValue('measure_battery', parseFloat(battery)).catch(() => {});
            }
          } else {
            // Fallback: try voltage
            this.log('[INITIAL-READ] [BAT] Trying voltage fallback...');
            const voltageData = await endpoint.clusters.powerConfiguration.readAttributes(['batteryVoltage']).catch(() => null);
            if (voltageData && voltageData.batteryVoltage) {
              const voltage = voltageData.batteryVoltage / 10;
              // v5.8.67: Use non-linear curve instead of broken linear formula
              const mV = Math.round(voltage * 1000);
              const percent = this._voltageToPercentFallback(mV);
              this.log(`[INITIAL-READ] [OK] Battery: ${percent}% (from ${voltage}V)`);
              if (this.hasCapability('measure_battery')) {
                await this.safeSetCapabilityValue('measure_battery', parseFloat(percent)).catch(() => {});
              }
            }
          }
        } catch (err) {
          this.log(`[INITIAL-READ] [ERR] Battery failed: ${err.message}`);
        }
      }

      // Temperature - v5.2.80: Enhanced with timeout
      if (endpoint.clusters?.temperatureMeasurement || endpoint.clusters?.msTemperatureMeasurement) {
        try {
          this.log('[INITIAL-READ] [TEMP] Reading temperature (timeout: 5s)...');
          const cluster = endpoint.clusters.temperatureMeasurement || endpoint.clusters.msTemperatureMeasurement;
          const tempPromise = cluster.readAttributes(['measuredValue']);
          const tempData = await Promise.race([
            tempPromise,
            new Promise((_, reject) => safeSetTimeout(this, () => { if (this._destroyed) {return;} reject(new Error('Timeout')); }, 5000))
          ]).catch(err => {
            this.log(`[INITIAL-READ] [WARN] Temperature read: ${err.message}`);
            return null;
          });
          if (tempData && tempData.measuredValue !== null && tempData.measuredValue !== undefined) {
            const temp = tempData.measuredValue / 100;
            this.log(`[INITIAL-READ] [OK] Temperature: ${temp}°C`);
            if (this.hasCapability('measure_temperature')) {
              await this.safeSetCapabilityValue('measure_temperature', parseFloat(temp)).catch(() => {});
            }
          } else {
            this.log('[INITIAL-READ] [WARN] Temperature: no data (device sleeping?)');
          }
        } catch (err) {
          this.log(`[INITIAL-READ] [ERR] Temperature failed: ${err.message}`);
        }
      }

      // Humidity - v5.2.80: Enhanced with timeout
      if (endpoint.clusters?.relativeHumidity || endpoint.clusters?.msRelativeHumidity) {
        try {
          this.log('[INITIAL-READ] [WET] Reading humidity (timeout: 5s)...');
          const cluster = endpoint.clusters.relativeHumidity || endpoint.clusters.msRelativeHumidity;
          const humidityPromise = cluster.readAttributes(['measuredValue']);
          const humidityData = await Promise.race([
            humidityPromise,
            new Promise((_, reject) => safeSetTimeout(this, () => { if (this._destroyed) {return;} reject(new Error('Timeout')); }, 5000))
          ]).catch(err => {
            this.log(`[INITIAL-READ] [WARN] Humidity read: ${err.message}`);
            return null;
          });
          if (humidityData && humidityData.measuredValue !== null && humidityData.measuredValue !== undefined) {
            const humidity = humidityData.measuredValue / 100;
            this.log(`[INITIAL-READ] [OK] Humidity: ${humidity}%`);
            if (this.hasCapability('measure_humidity')) {
              await this.safeSetCapabilityValue('measure_humidity', parseFloat(humidity)).catch(() => {});
            }
          } else {
            this.log('[INITIAL-READ] [WARN] Humidity: no data (device sleeping?)');
          }
        } catch (err) {
          this.log(`[INITIAL-READ] [ERR] Humidity failed: ${err.message}`);
        }
      }

      // Luminance
      if (endpoint.clusters?.illuminanceMeasurement) {
        try {
          // v9.1.2: FIX - was calling .Promise.resolve() on cluster object (always returns undefined)
          const luxData = await endpoint.clusters.illuminanceMeasurement.readAttributes(['measuredValue']).catch(() => null);
          if (luxData && luxData.measuredValue !== null) {
            const lux = Math.pow(10, (luxData.measuredValue - 1) / 10000);
            this.log(`[INITIAL-READ] [OK] Luminance: ${lux} lux`);
            if (this.hasCapability('measure_luminance')) {
              await this.safeSetCapabilityValue('measure_luminance', parseFloat(lux)).catch(() => {});
            }
          }
        } catch (err) {
          this.log(`[INITIAL-READ] [WARN] Luminance read failed: ${err.message}`);
        }
      }

      this.log('[INITIAL-READ] [OK] Force read complete');
    } catch (err) {
      this.error('[INITIAL-READ] [ERR] Force read failed:', err.message);
    }
  }

  /** v5.11.99: Send Tuya dataQuery on init - fixes "works after X minutes" */
  async _sendInitialDataQuery() {
    const ep = this.zclNode?.endpoints?.[1];
    if (!ep) {return;}
    const tc = ep.clusters?.tuya || ep.clusters?.manuSpecificTuya || ep.clusters?.[61184];
    const tmout = p => Promise.race([p, new Promise((_, r) => safeSetTimeout(this, () => { if (this._destroyed) {return;} r(new Error('T')); }, 5000))]);
    if (tc?.dataQuery) {
      try { await tmout(tc.dataQuery({ seq: Date.now() % 65535 })); this.log('[INITIAL-READ] [OK] dataQuery sent'); return; } catch (e) { /* next */ }
    }
    if (tc?.command) {
      try { await tmout(tc.command('dataQuery', { seq: Date.now() % 65535 })); this.log('[INITIAL-READ] [OK] dataQuery cmd sent'); return; } catch (e) { /* next */ }
    }
    if (this.tuyaEF00Manager?.requestAllDPs) {
      try { await tmout(this.tuyaEF00Manager.requestAllDPs({ awake: true })); this.log('[INITIAL-READ] [OK] requestAllDPs sent'); return; } catch (e) { /* next */ }
    }
    this.log('[INITIAL-READ] [WARN] No dataQuery method available');
  }

  /**
   * v5.2.82: UNIVERSAL HYBRID MODE
   * v5.2.84: Skip for pure Tuya DP devices (TS0601 without functional ZCL clusters)
   * Intelligently setup standard ZCL cluster listeners for ALL devices
   * Works alongside Tuya DP for maximum compatibility
   */
  async _setupUniversalHybridMode() {
    this.log('[HYBRID] ========================================================');
    this.log('[HYBRID] [SYNC] Universal HYBRID Mode Initialization');
    this.log('[HYBRID] ========================================================');

    try {
      // v5.3.62: FIXED - Check if this is a pure Tuya DP device that shouldn't use ZCL
      // v5.6.0: FIX - Use correct settings keys (zb_model_id NOT zb_modelId)
      const settings = this.getSettings?.() || {};
      const store = this.getStore?.() || {};
      const modelId = settings.zb_model_id || settings.zb_modelId || store.modelId || '';
      const mfr = settings.zb_manufacturer_name || settings.zb_manufacturerName || store.manufacturerName || '';

      // v5.3.62: Also check _isPureTuyaDP flag set by child classes
      const isTuyaDP = modelId.toUpperCase() === 'TS0601' || mfr.toUpperCase().startsWith('_TZE') || this._isPureTuyaDP || this._blockZCL;

      this.log(`[HYBRID] Device check: modelId="${modelId}", mfr="${mfr}", isTuyaDP=${isTuyaDP}`);

      if (isTuyaDP) {
        // v5.3.62: For Tuya DP devices, ALWAYS skip mode
        // Even if they expose ZCL clusters, they don't actually report through them
        this.log('[HYBRID] [INFO] Pure Tuya DP device detected (TS0601 / _TZE*)');
        this.log('[HYBRID] [INFO] Skipping ZCL cluster setup - will use Tuya DP only');
        this.log('[HYBRID] [INFO] Data will arrive via DP events when device wakes up');
        this.ModeActive = false;
        this._isPureTuyaDP = true;
        return;
      }

      const endpoint = this.zclNode?.endpoints?.[1];
      if (!endpoint) {
        this.log('[HYBRID] [WARN] No endpoint 1 - skipping');
        return;
      }

      const clusters = endpoint.clusters || {};
      const clusterNames = Object.keys(clusters);
      this.log(`[HYBRID] Available clusters: ${clusterNames.join(', ')}`);

      // v5.2.84: For TS0601, verify clusters are actually functional before setup
      if (isTuyaDP && clusterNames.length <= 2) {
        this.log('[HYBRID] [INFO] TS0601 with minimal clusters - using Tuya DP only');
        this.ModeActive = false;
        this._isPureTuyaDP = true;
        return;
      }

      // Track what we setup
      const hybridCapabilities = {
        temperature: false,
        humidity: false,
        battery: false,
        power: false,
        illuminance: false,
        onoff: false
      };

      // v5.3.50: CRITICAL FIX - Track listeners to prevent duplicates and enable cleanup
      // This fixes MaxListenersExceededWarning when multiple device instances share clusters
      if (!this._clusterListeners) {
        this._clusterListeners = [];
      }

      // Helper to safely add listener with tracking and deduplication
      const safeAddListener = (cluster, event, handler, clusterName) => {
        // Create unique key for this listener
        const listenerKey = `${clusterName}:${event}:${this.getData().id}`;

        // Check if already registered for this device
        if (this._clusterListeners.find(l => l.key === listenerKey)) {
          this.log(`[HYBRID] [SKIP] Listener ${event} already registered on ${clusterName}`);
          return;
        }

        // Bind handler to this device instance
        const boundHandler = handler.bind(this);

        // Store reference for cleanup
        this._clusterListeners.push({
          key: listenerKey,
          cluster,
          event,
          handler: boundHandler
        });

        // Add the listener
        cluster.on(event, boundHandler);
        this.log(`[HYBRID] [OK] Listener ${event} registered on ${clusterName}`);
      };

      // ===============================================================
      // CLIMATE CLUSTERS (temperature, humidity)
      // ===============================================================

      // Temperature (0x0402)
      const tempCluster = clusters.temperatureMeasurement || clusters.msTemperatureMeasurement;
      if (tempCluster && this.hasCapability('measure_temperature')) {
        this.log('[HYBRID] [TEMP] Setting up temperature cluster listener...');
        try {
          // CRITICAL: Use safe listener registration
          safeAddListener(tempCluster, 'attr.measuredValue', async function (value) {
            const temp = Math.round((value / 100) * 10) / 10;
            if (this._shouldThrottleCap('measure_temperature', temp)) {return;}
            this.log(`[HYBRID] Temperature: ${temp}C`);
            await this.safeSetCapabilityValue('measure_temperature', parseFloat(temp)).catch(() => {});
            if (typeof this.setLastSeenAt === 'function') {this.setLastSeenAt();}
          }, 'temperatureMeasurement');

          // Try to read initial value (with timeout for battery devices)
          const readPromise = tempCluster.readAttributes(['measuredValue'])
            .then(async data => {
              if (data?.measuredValue != null) {
                const temp = Math.round((data.measuredValue / 100) * 10) / 10;
                this.log(`[HYBRID] Initial temperature: ${temp}C`);
                await this.safeSetCapabilityValue('measure_temperature', parseFloat(temp)).catch(() => {});
              }
            })
            .catch(() => this.log('[HYBRID] Temperature read failed (device may be sleeping)'));

          // Don't wait more than 3s for read
          await Promise.race([readPromise, new Promise(r => safeSetTimeout(this, r, 3000))]);

          // Configure reporting in background (don't block - battery devices often fail)
          safeConfigureReporting(tempCluster, { measuredValue: REPORTING.temperature }, 3000)
            .then(ok => { if (!ok) {this.log('[HYBRID] [WARN] Temperature reporting config skipped');} });

         hybridCapabilities.temperature = true;
          this.log('[HYBRID] [OK] Temperature cluster configured');
        } catch (err) {
          this.log('[HYBRID] [WARN] Temperature setup failed:', err.message);
        }
      }

      // Humidity (0x0405)
      const humCluster = clusters.relativeHumidity || clusters.msRelativeHumidity;
      if (humCluster && this.hasCapability('measure_humidity')) {
        this.log('[HYBRID] [WET] Setting up humidity cluster listener...');
        try {
          // CRITICAL: Use safe listener registration
          safeAddListener(humCluster, 'attr.measuredValue', async function (value) {
            const hum = Math.round(value / 100);
            if (this._shouldThrottleCap('measure_humidity', hum)) {return;}
            this.log(`[HYBRID] Humidity: ${hum}%`);
            await this.safeSetCapabilityValue('measure_humidity', parseFloat(hum)).catch(() => {});
            if (typeof this.setLastSeenAt === 'function') {this.setLastSeenAt();}
          }, 'relativeHumidity');

          // Try to read initial value (with timeout)
          const readPromise = humCluster.readAttributes(['measuredValue'])
            .then(async data => {
              if (data?.measuredValue != null) {
                const hum = Math.round(data.measuredValue / 100);
                this.log(`[HYBRID] Initial humidity: ${hum}%`);
                await this.safeSetCapabilityValue('measure_humidity', parseFloat(hum)).catch(() => {});
              }
            })
            .catch(() => this.log('[HYBRID] Humidity read failed (device may be sleeping)'));

          await Promise.race([readPromise, new Promise(r => safeSetTimeout(this, r, 3000))]);

          // Configure reporting in background (don't block)
          safeConfigureReporting(humCluster, { measuredValue: REPORTING.humidity }, 3000)
            .then(ok => { if (!ok) {this.log('[HYBRID] [WARN] Humidity reporting config skipped');} });

         hybridCapabilities.humidity = true;
          this.log('[HYBRID] [OK] Humidity cluster configured');
        } catch (err) {
          this.log('[HYBRID] [WARN] Humidity setup failed:', err.message);
        }
      }

      // ===============================================================
      // POWER/ENERGY CLUSTERS (battery, mains, metering)
      // ===============================================================

      // Battery (0x0001)
      const powerCluster = clusters.powerConfiguration || clusters.genPowerCfg;
      if (powerCluster && this.hasCapability('measure_battery')) {
        this.log('[HYBRID] [BAT] Setting up battery cluster listener...');
        try {
          // CRITICAL: Use safe listener registration
          safeAddListener(powerCluster, 'attr.batteryPercentageRemaining', async function (value) {
            const battery = BaseUnifiedDevice._safeBatteryPercent(value);
            if (battery === null) {return;}
            if (this._shouldThrottleBattery(battery)) {return;}
            this._lastZclBatteryPercentTs = Date.now();
            this.log(`[HYBRID] [BAT] Battery: ${battery}%`);
            if (this.hasCapability('measure_battery')) {
              await this.safeSetCapabilityValue('measure_battery', parseFloat(battery)).catch(() => {});
            }
            if (typeof this.setLastSeenAt === 'function') {this.setLastSeenAt();}
          }, 'powerConfiguration');

          safeAddListener(powerCluster, 'attr.batteryVoltage', async function (value) {
            const voltage = value / 10;
            // WHY(P2442 / P2755 / Bastien TS0042 & TS0043 battery stability):
            // ZCL % (raw 200 -> 100%) is authoritative;
            // voltage curve must NEVER overwrite a valid ZCL percentage.
            // Check if lastZcl was received in last 24h OR if device profile has zcl200IsPercent.
            const lastPct = Number(this.getCapabilityValue?.('measure_battery'));
            const lastZcl = this._lastZclBatteryPercentTs
              || Number(await Promise.resolve(this.getStoreValue?.('last_battery_time')).catch(() => 0))
              || 0;
            const profile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
            if (Number.isFinite(lastPct) && lastPct > 0 && ((Date.now() - lastZcl) < 24 * 3600 * 1000 || profile?.zcl200IsPercent || profile?.skipBatteryReporting)) {
              try {
                await this.setStoreValue?.('battery_voltage', voltage).catch?.(() => {});
              } catch (_e) { /* soft */ }
              return;
            }

            const battery = this._voltageToPercentFallback(Math.round(voltage * 1000));
            if (this._shouldThrottleBattery(battery)) {return;}
            this.log(`[HYBRID] [BAT] Battery (from ${voltage}V): ${battery}%`);
            if (this.hasCapability('measure_battery')) {
              await this.safeSetCapabilityValue('measure_battery', parseFloat(battery)).catch(() => {});
            }
            if (typeof this.setLastSeenAt === 'function') {this.setLastSeenAt();}
          }, 'powerConfiguration');

          // Try to read initial value (with timeout)
          const readPromise = powerCluster.readAttributes(['batteryPercentageRemaining', 'batteryVoltage'])
            .then(async data => {
              if (data?.batteryPercentageRemaining != null) {
                const battery = this.constructor._safeBatteryPercent(
                  data.batteryPercentageRemaining,
                  this,
                );
                this.log(`[HYBRID] [BAT] Initial battery: ${battery}%`);
                if (this.hasCapability('measure_battery')) {
                  await this.safeSetCapabilityValue('measure_battery', parseFloat(battery)).catch(() => {});
                }
              } else if (data?.batteryVoltage != null) {
                const voltage = data.batteryVoltage / 10;
                // v5.8.67: Non-linear curve instead of broken linear formula
                const battery = this._voltageToPercentFallback(Math.round(voltage * 1000));
                this.log(`[HYBRID] [BAT] Initial battery (from ${voltage}V): ${battery}%`);
                if (this.hasCapability('measure_battery')) {
                  await this.safeSetCapabilityValue('measure_battery', parseFloat(battery)).catch(() => {});
                }
              }
            })
            .catch(() => this.log('[HYBRID] [WARN] Battery read failed (device may be sleeping)'));

          await Promise.race([readPromise, new Promise(r => safeSetTimeout(this, r, 3000))]);

          // Configure reporting in background (don't block)
          safeConfigureReporting(powerCluster, { batteryPercentageRemaining: REPORTING.battery }, 3000)
            .then(ok => { if (!ok) {this.log('[HYBRID] [WARN] Battery reporting config skipped');} });

         hybridCapabilities.battery = true;
          this.log('[HYBRID] [OK] Battery cluster configured');
        } catch (err) {
          this.log('[HYBRID] [WARN] Battery setup failed:', err.message);
        }
      }

      // Electrical Measurement (0x0B04) - AC power
      const elecCluster = clusters.electricalMeasurement || clusters.haElectricalMeasurement;
      if (elecCluster) {
        this.log('[HYBRID] [PWR] Setting up electrical measurement cluster...');
        try {
          // Active power
          if (this.hasCapability('measure_power')) {
            elecCluster.on('attr.activePower', async (value) => {
              const power = value / (this.zclEnergyDivisors?.power || 10); // P3400: device divisor when it has one
              this.log(`[HYBRID] [PWR] Power: ${power}W`);
              await this.safeSetCapabilityValue('measure_power', parseFloat(power)).catch(() => {});
            });
          }

          // Voltage
          if (this.hasCapability('measure_voltage')) {
            elecCluster.on('attr.rmsVoltage', async (value) => {
              const voltage = value / (this.zclEnergyDivisors?.voltage || 10); // P3400: TS011F reports plain V
              this.log(`[HYBRID] [PWR] Voltage: ${voltage}V`);
              await this.safeSetCapabilityValue('measure_voltage', parseFloat(voltage)).catch(() => {});
            });
          }

          // Current
          if (this.hasCapability('measure_current')) {
            elecCluster.on('attr.rmsCurrent', async (value) => {
              const current = value / (this.zclEnergyDivisors?.current || 1000); // Usually in mA
              this.log(`[HYBRID] [PWR] Current: ${current}A`);
              await this.safeSetCapabilityValue('measure_current', parseFloat(current)).catch(() => {});
            });
          }

         hybridCapabilities.power = true;
          this.log('[HYBRID] [OK] Electrical measurement configured');
        } catch (err) {
          this.log('[HYBRID] [WARN] Electrical measurement setup failed:', err.message);
        }
      }

      // Metering (0x0702) - Energy consumption
      const meterCluster = clusters.metering || clusters.seMetering;
      if (meterCluster && this.hasCapability('meter_power')) {
        this.log('[HYBRID] [STAT] Setting up metering cluster...');
        try {
          meterCluster.on('attr.currentSummationDelivered', async (value) => {
            const energy = value / 1000; // Usually in Wh, convert to kWh
            this.log(`[HYBRID] [STAT] Energy: ${energy}kWh`);
            await this.safeSetCapabilityValue('meter_power', parseFloat(energy)).catch(() => {});
          });

          this.log('[HYBRID] [OK] Metering configured');
        } catch (err) {
          this.log('[HYBRID] [WARN] Metering setup failed:', err.message);
        }
      }

      // ===============================================================
      // ILLUMINANCE CLUSTER (0x0400)
      // ===============================================================
      const illumCluster = clusters.illuminanceMeasurement || clusters.msIlluminanceMeasurement;
      if (illumCluster && this.hasCapability('measure_luminance')) {
        this.log('[HYBRID] [SUN] Setting up illuminance cluster...');
        try {
          illumCluster.on('attr.measuredValue', async (value) => {
            // Convert from log scale: lux = 10^((value-1)/10000)
            const lux = value > 0 ? Math.round(Math.pow(10, (value - 1) / 10000)) : 0;
            this.log(`[HYBRID] Illuminance: ${lux} lux`);
            await this.safeSetCapabilityValue('measure_luminance', parseFloat(lux)).catch(() => {});
          });

         hybridCapabilities.illuminance = true;
          this.log('[HYBRID] [OK] Illuminance configured');
        } catch (err) {
          this.log('[HYBRID] [WARN] Illuminance setup failed:', err.message);
        }
      }

      // ===============================================================
      // ON/OFF CLUSTER (0x0006) - for switches/plugs
      // v5.5.396: CYRIL FIX - Skip for button devices!
      // ===============================================================
      const onoffCluster = clusters.onOff || clusters.genOnOff;
      const isButtonDevice = this._forcedDeviceType === 'BUTTON' ||
        this._forbiddenCapabilities?.includes('onoff') ||
        this.driver?.manifest?.class === 'button';

      if (onoffCluster && this.hasCapability('onoff') && !isButtonDevice) {
        this.log('[HYBRID] [HINT] Setting up on/off cluster listener...');
        try {
          onoffCluster.on('attr.onOff', async (value) => {
            const isOn = Boolean(value);
            this.log(`[HYBRID] OnOff: ${isOn}`);
            await this.safeSetCapabilityValue('onoff', isOn).catch(() => {});
          });

         hybridCapabilities.onoff = true;
          this.log('[HYBRID] [OK] On/Off cluster configured');
        } catch (err) {
          this.log('[HYBRID] [WARN] On/Off setup failed:', err.message);
        }
      } else if (onoffCluster && isButtonDevice) {
        this.log('[HYBRID] [BTN] Skipping on/off cluster for button device (uses flow triggers)');
      }

      // ===============================================================
      // SUMMARY
      // ===============================================================
      const activeCapabilities = Object.entries(hybridCapabilities)
        .filter(([_, active]) => active)
        .map(([name]) => name);

      if (activeCapabilities.length > 0) {
        this.log('[HYBRID] ========================================================');
        this.log(`[HYBRID] [OK] HYBRID MODE ACTIVE: ${activeCapabilities.join(', ')}`);
        this.log('[HYBRID] ========================================================');
        this.ModeActive = true;
        this.Capabilities = hybridCapabilities;
      } else {
        this.log('[HYBRID] [INFO] No standard clusters to configure (pure Tuya DP device)');
        this.ModeActive = false;
      }

    } catch (err) {
      this.error('[HYBRID] [ERR] Universal HYBRID mode failed:', err.message);
    }
  }

  /**
   * Schedule periodic attribute polling (for battery/sleeping devices)
   */
  async scheduleAttributePolling() {
    // Only poll for battery devices
    if (this.powerType !== 'BATTERY') {
      this.log('[POLLING] [INFO] Skipping - not a battery device');
      return;
    }

    // P2756: Skip polling for sleepy remotes / buttons / skipBatteryReporting
    try {
      const { shouldSkipSleepyRemoteBatteryTx } = require('../zigbee/PowerClusterPolicy');
      const p = this._tuyaProfile || (typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null);
      if (shouldSkipSleepyRemoteBatteryTx(p, { device: this, homey: this.homey })) {
        this.log('[POLLING] [INFO] Skipping polling for sleepy remote/button (preserves battery)');
        return;
      }
    } catch (_e) { /* soft */ }

    // Clear existing timer
    if (this.pollingTimer) {
      this.homey.clearInterval(this.pollingTimer);
    }

    // Get polling interval from settings (default 6h)
    const pollingHours = this.getSetting('polling_interval') || 6;
    const pollingMs = pollingHours * 60 * 60 * 1000;

    this.log(`[POLLING] [DATE] Scheduling attribute polling every ${pollingHours}h`);

    this.pollingTimer = this.homey.setInterval(async () => {
      if (this._destroyed) {return;}
      this.log('[POLLING] [SYNC] Running scheduled attribute read...');
      await this.forceInitialRead();
    }, pollingMs);
  }

  /**
   * Remove battery capability from AC-powered devices
   */
  async removeBatteryFromACDevices() {
    // Only run after power detection
    if (this.powerType !== POWER.AC && this.powerType !== POWER.DC) {
      return;
    }

    this.log('[MIGRATE] [BAT] Removing battery capability from AC/DC device...');

    if (this.hasCapability('measure_battery')) {
      try {
        await this.removeCapability('measure_battery');
        this.log('[MIGRATE] [OK] Removed measure_battery from AC/DC device');
      } catch (err) {
        this.error('[MIGRATE] [ERR] Failed to remove measure_battery:', err.message);
      }
    }
  }

  /**
   * Log complete device identity for diagnostics
   */
  async logDeviceIdentity() {
    try {
      this.log('[LIST] DEVICE IDENTITY:');
      this.log(`   - Driver ID: ${this.driver?.id || 'unknown'}`);
      this.log(`   - Driver Class: ${this.constructor?.name || 'unknown'}`);
      this.log(`   - Device Name: ${this.getName() || 'unknown'}`);
      this.log(`   - Device ID: ${this.getData()?.id || 'unknown'}`);

      // CRITICAL: Force read device info with retries
      this.log('[PWR] [FIX] Reading device manufacturer & model (with retries)...');
      const firstInit = typeof this.isFirstInit === 'function' ? this.isFirstInit() : false;
      const knownMfr = this.zclNode?.manufacturerName || this.getSetting?.('zb_manufacturer_name') || this.getData?.()?.manufacturerName;
      const knownModel = this.zclNode?.modelId || this.getSetting?.('zb_model_id') || this.getData?.()?.modelId;
      if (this.zclNode?.endpoints?.[1]?.clusters?.basic && (firstInit || !isSleepyBattery(this) || (!knownMfr && !knownModel))) {
        // Try 3 times with increasing delays
        for (let attempt = 1; attempt <= DETECTION.MAX_READ_RETRIES; attempt++) {
          try {
            this.log(`  Attempt ${attempt}/${DETECTION.MAX_READ_RETRIES}...`);
            const deviceInfo = await this.zclNode?.endpoints?.[1]?.clusters?.basic?.readAttributes(['manufacturerName', 'modelId', 'zclVersion']);
            if (deviceInfo && (deviceInfo.manufacturerName || deviceInfo.modelId)) {
              this.log('[PKG] [OK] Device info read successfully!');
              // Store for later use
              if (deviceInfo.manufacturerName) {
                this.zclNode.manufacturerName = deviceInfo.manufacturerName;
                this.log(`  [OK] Manufacturer: ${deviceInfo.manufacturerName}`);
              }
              if (deviceInfo.modelId) {
                this.zclNode.modelId = deviceInfo.modelId;
                this.log(`  [OK] Model: ${deviceInfo.modelId}`);
              }
              break; // Success!
            } else {
              this.log('  [WARN]  Empty response, retrying...');
            }
          } catch (err) {
            this.log(`  [WARN]  Attempt ${attempt} failed: ${err.message}`);
            if (attempt < 3) {
              await new Promise(r => safeSetTimeout(this, r, attempt * 1000)); // 1s, 2s delays
            }
          }
        }
      }

      this.log(`   - IEEE Address: ${this.zclNode?.ieeeAddr || this.getData()?.ieeeAddress || 'unknown'}`);
      this.log(`   - Network Address: ${this.zclNode?.networkAddress || this.getData()?.networkAddress || 'unknown'}`);
      this.log(`   - Manufacturer: ${this.zclNode?.manufacturerName || this.getData()?.manufacturerName || 'unknown'}`);
      this.log(`   - Model ID: ${this.zclNode?.modelId || this.getData()?.modelId || 'unknown'}`);
      this.log(`   - Endpoints: ${Object.keys(this.zclNode?.endpoints || {}).filter(ep => ep !== 'getDeviceEndpoint').length}`);

      // Log endpoints
      const endpoints = Object.keys(this.zclNode?.endpoints || {}).filter(ep => ep !== 'getDeviceEndpoint');
      this.log(`   - Endpoints: ${endpoints.join(', ')}`);

      // Log clusters per endpoint
      this.log('');
      this.log('[ZB] AVAILABLE CLUSTERS PER ENDPOINT:');
      for (const epId of endpoints) {
        const endpoint = this.zclNode.endpoints[epId];
        if (endpoint?.clusters) {
          const clusterNames = Object.keys(endpoint.clusters)
            .filter(c => c !== 'getClusterById' && c !== 'bind' && c !== 'unbind')
            .map(c => {
              const cluster = endpoint.clusters[c];
              const id = cluster?.constructor?.ID || '?';
              return `${c} (ID: ${id})`;
            });
          this.log(`   Endpoint ${epId}:`);
          this.log(`     Clusters: ${clusterNames.join(', ')}`);
        }
      }

      // Log capabilities
      this.log('');
      this.log('[CFG]  DEVICE CAPABILITIES:');
      const capabilities = this.getCapabilities();
      this.log(`   - Total: ${capabilities.length}`);
      this.log(`   - List: ${capabilities.join(', ')}`);

      // Log settings
      this.log('');
      this.log('[FIX] DEVICE SETTINGS:');
      const settings = this.getSettings();
      for (const [key, value] of Object.entries(settings)) {
        this.log(`   - ${key}: ${value}`);
      }

      this.log('================================================================================');

    } catch (err) {
      this.error('[ERR] Device identity logging failed:', err.message);
    }
  }

  /**
   * Register capability with simple retry
   * @deprecated Use standard registerCapability() instead - handled automatically by SDK3
   */
  async registerCapabilityWithRetry(capability, clusterId, options) {
    // Direct call - SDK3 handles retries internally
    return await this.registerCapability(capability, clusterId, options)
      .then(() => true)
      .catch((err) => {
        this.log(`[REGISTER] [WARN] ${capability} registration failed:`, err.message);
        return false;
      });
  }

  /**
   * Simple battery read with fallback (like old working versions)
   * v5.5.34: Skip for devices using Tuya DP battery
   */
  async retryBatteryRead(maxRetries = 3) {
    // v5.5.34: Skip ZCL battery read for devices using Tuya DP battery
    if (this.skipZclBatteryPolling || this.usesTuyaDPBattery) {
      this.log('[BATTERY] Skipping ZCL battery read (using Tuya DP)');
      return null;
    }

    // Simple delays
    const delays = [3000, 5000]; // 3s, 5s

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        // Wait before retry (simple)
        if (attempt > 0) {
          await new Promise(resolve => safeSetTimeout(this, resolve, delays[attempt - 1] || 5000));
        }

        const endpoint = this.zclNode?.endpoints?.[1]; // Always endpoint 1 (simple)
        if (!endpoint?.clusters?.powerConfiguration) {
          continue; // Skip silently
        }

        const batteryData = await endpoint.clusters.powerConfiguration.readAttributes(['batteryPercentageRemaining']).catch(() => null);

        if (batteryData?.batteryPercentageRemaining != null) {
          const battery = BaseUnifiedDevice._safeBatteryPercent(batteryData.batteryPercentageRemaining) ?? 0;

          if (this.hasCapability('measure_battery')) {
            await this.safeSetCapabilityValue('measure_battery', parseFloat(battery)).catch(() => {}); // Silent fail
          }

          return battery;
        }
      } catch (err) {
        // Silent retry
      }
    }

    // v9.1.2: Do NOT set a fake 50% battery - this misleads users and
    // flow cards. Better to leave the last-known value and wait for the
    // device to report naturally. Setting 50% can cause automations to
    // skip low-battery alerts.
    this.log('[BATTERY] All read attempts failed - keeping previous battery value');

    return null;
  }

  _getCurrentAppVersion() {
    let currentVersion = '9.0.40';
    try {
      const v = require('../utils/AppVersion').getAppVersion();
      if (v && v !== 'unknown') {currentVersion = v;}
    } catch (_) { /* use fallback */ }
    return currentVersion;
  }

  /**
   * v5.5.824: CRITICAL FIX - Check if reporting needs to be configured
   * This was the root cause of "devices not working after update"
   * Previously, reporting was only configured on isFirstInit(), meaning
   * devices never got re-configured after app updates!
   */
  _shouldConfigureReporting() {
    // Always configure on first init
    if (this.isFirstInit()) {
      this.log('[REPORTING-CHECK] [OK] First init - needs configuration');
      return true;
    }

    if (isSleepyBattery(this)) {
      this.log('[REPORTING-CHECK] [SKIP] Sleepy battery device after first init (P3668)');
      return false;
    }

    // v9.0.53 / P3668 FIX - Read actual app version for reporting reconfiguration.
    const currentVersion = this._getCurrentAppVersion();
    const lastConfiguredVersion = this.getStoreValue('lastConfiguredVersion') || '0.0.0';
    
    if (lastConfiguredVersion !== currentVersion) {
      this.log(`[REPORTING-CHECK] [OK] App updated (${lastConfiguredVersion} -> ${currentVersion}) - needs reconfiguration`);
      return true;
    }

    // Check if device has never received any data (likely misconfigured)
    const hasReceivedData = this.getStoreValue('hasReceivedData') || false;
    if (!hasReceivedData) {
      this.log('[REPORTING-CHECK] [OK] Device never received data - needs configuration');
      return true;
    }

    this.log('[REPORTING-CHECK] [SKIP] Already configured for this version');
    return false;
  }

  /**
   * v5.5.824: Fallback cluster binding when full registration fails
   * At minimum, try to bind essential clusters so device can push data
   */
  async _fallbackClusterBinding() {
    const firstInit = typeof this.isFirstInit === 'function' ? this.isFirstInit() : false;
    if (!firstInit && isSleepyBattery(this)) {
      this.log('[FALLBACK-BIND] [SKIP] Sleepy battery device after first init (P3668)');
      return;
    }
    this.log('[FALLBACK-BIND] [SYNC] Attempting essential cluster bindings...');
    
    const endpoint = this.zclNode?.endpoints?.[1];
    if (!endpoint?.clusters) {
      this.log('[FALLBACK-BIND] [ERR] No clusters available');
      return;
    }

    const essentialClusters = [
      'powerConfiguration',
      'temperatureMeasurement', 
      'relativeHumidity',
      'msTemperatureMeasurement',
      'msRelativeHumidity',
      'iasZone',
      'occupancySensing',
      'onOff'
    ];

    let boundCount = 0;
    const bindResults = {};
    for (const clusterName of essentialClusters) {
      const cluster = endpoint.clusters[clusterName];
      if (cluster && typeof cluster.bind === 'function') {
        try {
          await cluster.bind();
          this.log(`[FALLBACK-BIND] [OK] Bound ${clusterName}`);
          bindResults[clusterName] = true;
          boundCount++;
        } catch (err) {
          bindResults[clusterName] = false;
        }
      }
    }

    this.log(`[FALLBACK-BIND] Bound ${boundCount} clusters`);
    if (this._diag) {this._diag.checkBindings(bindResults);}
  }

  /**
   * Register ALL capabilities with automatic reporting
   * This ensures data flows from device to Homey automatically
   */
  async registerAllCapabilitiesWithReporting() {
    this.log('[REGISTER] [BELL] Registering all capabilities with automatic reporting...');

    // Check if this is a button/remote device
    const driverName = this.driver?.id || '';
    const isButtonDevice = BUTTON_KEYWORDS.some(kw => driverName.includes(kw));

    // [ALERT] CRITICAL: Check if this is a Tuya DP device (climate monitors, etc.)
    // v5.2.88: Use _isPureTuyaDP from constructor - this is the MOST reliable check
    // because it's based on model/manufacturer, not cluster presence
    const endpoint1 = this.zclNode?.endpoints?.[1];
    const hasTuyaCluster = !!(endpoint1?.clusters?.manuSpecificTuya || endpoint1?.clusters?.['0xEF00'] || endpoint1?.clusters?.tuya);
    const hasStandardClusters = !!(endpoint1?.clusters?.temperatureMeasurement || endpoint1?.clusters?.powerConfiguration);

    // v5.2.88: CRITICAL FIX - Use _isPureTuyaDP which detects TS0601/_TZE devices
    // These devices often advertise phantom ZCL clusters that don't respond!
    if (this._isPureTuyaDP) {
      this.log('[REGISTER] [A] PURE TUYA DP DEVICE DETECTED (_isPureTuyaDP=true)');
      this.log('[REGISTER] [A] Device uses Tuya DataPoint protocol (TS0601/_TZE)');
      this.log('[REGISTER] [A] Standard clusters may be phantom (advertised but don\'t respond)');
      this.log('[REGISTER] [A] Skipping ALL ZCL registration to avoid timeouts');
      this.log('[REGISTER] [A] Data will arrive via Tuya DP events from TuyaEF00Manager');
      return;
    }

    // Legacy check for devices not detected early
    if (hasTuyaCluster && !hasStandardClusters) {
      this.log('[REGISTER] [A] TUYA DP DEVICE DETECTED (cluster check)');
      this.log('[REGISTER] [A] Device uses Tuya DataPoint protocol, not standard Zigbee clusters');
      this.log('[REGISTER] [A] Skipping standard cluster registration (handled by driver-specific Tuya DP logic)');
      return;
    }

    if (isButtonDevice) {
      this.log('[REGISTER] [BTN] BUTTON/REMOTE DEVICE DETECTED');
      this.log('[REGISTER] [BTN] Buttons only need measure_battery capability');
      this.log('[REGISTER] [BTN] Skipping temperature, humidity, motion, etc. (buttons send commands, not sensor data)');

      // v5.5.34: Check if device uses Tuya DP for battery (skip ZCL entirely)
      if (this.skipZclBatteryPolling || this.usesTuyaDPBattery) {
        this.log('[REGISTER] [BAT] Device uses Tuya DP for battery - skipping ZCL battery registration');
        this.log('[REGISTER] [OK] Button registration complete (battery via Tuya DP)');
        return;
      }

      // For buttons, ONLY register battery if it exists
      if (this.hasCapability('measure_battery') && this.zclNode?.endpoints?.[1]?.clusters?.powerConfiguration) {
        try {
          const endpoint = this.zclNode?.endpoints?.[1];
          this.log('[REGISTER] [BAT] Registering measure_battery for button...');

          // WHY(P2470 / Z2M#8072 / Peter 8afffc76 / Bastien 4d4e1684):
          // Sleepy remotes mute if configureAttributeReporting / getOnStart while asleep.
          const btnProfile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
          let sleepyRemote = false;
          try {
            const { isSleepyRemote } = require('../zigbee/TimeClusterPolicy');
            sleepyRemote = !!isSleepyRemote(this);
          } catch (_ePol) { /* soft */ }
          const isButtonDriver = /button|remote|scene_switch|smart_knob|wall_remote/i.test(String(this.driver?.id || ''))
            || this.getClass?.() === 'button'
            || this.fastInitMode === true;
          const skipBattCfg = !!(btnProfile?.skipBatteryReporting || btnProfile?.noEf00Tx
            || sleepyRemote || isButtonDriver);
          const reportOpts = skipBattCfg
            ? undefined
            : {
              reportOpts: {
                configureAttributeReporting: {
                  minInterval: 3600,
                  maxInterval: 65535,
                  minChange: 10,
                },
              },
            };
          if (skipBattCfg) {
            this.log('[REGISTER] P2470 skip battery configureAttributeReporting + getOnStart (sleepy P2645)');
          }

          // v5.5.21: Disable polling for battery buttons (they sleep and don't respond)
          await this.registerCapability('measure_battery', CLUSTER.POWER_CONFIGURATION, {
            get: 'batteryPercentageRemaining',
            report: 'batteryPercentageRemaining',
            reportParser: async value => {
              // WHY(P2499 / Peter #2238 diag 77394256): pass device for mfr quirks;
              // never coerce null->0 (UI showed 0% / \u201cno battery\u201d after empty get).
              const percent = BaseUnifiedDevice._safeBatteryPercent(value, this);
              if (percent === null) {return null;}
              this.log(`[BAT] [BUTTON BATTERY] ${percent}% (raw: ${value})`);
              // WHY(P2470): Homey reportParser return alone can race throttle - force UI + store
              try {
                await this.setStoreValue('last_battery_percentage', percent).catch(() => {});
                const cur = this.getCapabilityValue?.('measure_battery');
                if (cur == null || cur === undefined || Number(cur) !== Number(percent)) {
                  await this.safeSetCapabilityValue('measure_battery', percent, { skipThrottle: true }).catch(() => {});
                }
              } catch (_e) { /* soft */ }

              // Update alarm if exists
              if (this.hasCapability('alarm_battery')) {
                const threshold = this.getSetting('battery_low_threshold') || 20;
                const isLow = percent < threshold;
                await this.safeSetCapabilityValue('alarm_battery', isLow).catch(() => {});
                this.log(`[BUTTON BATTERY] Alarm: ${isLow ? 'LOW' : 'OK'}`);
              }

              return percent;
            },
            getParser: value => BaseUnifiedDevice._safeBatteryPercent(value, this),
            // WHY(P2645): never getOnStart/getOnOnline on sleepy - Bastien 4d4e1684 join storm
            getOpts: {
              pollInterval: 0,
              getOnStart: false,
              getOnOnline: false,
            },
            ...reportOpts,
          });

          // v5.5.225: Try initial read in background (non-blocking) - may work if device just paired
          // If device is sleeping, we'll get battery when user presses a button
          this._bgBatteryReadTimer = safeSetTimeout(this, async () => {
            if (this._destroyed) {return;}
            try {
              this.log('[REGISTER] [BAT] Attempting background battery read...');
              const battery = await endpoint.clusters.powerConfiguration.readAttributes(['batteryPercentageRemaining'])
                .catch(() => null);
              // v9.0.85: Filter ZCL sentinels - 255 = unknown, 200 = not available (Z2M #11470)
              if (battery?.batteryPercentageRemaining != null && battery.batteryPercentageRemaining !== 255 && battery.batteryPercentageRemaining !== 200) {
                const percent = BaseUnifiedDevice._safeBatteryPercent(battery.batteryPercentageRemaining, this);
                if (percent == null) {return;}
                if (this.hasCapability('measure_battery')) {
                  await this.safeSetCapabilityValue('measure_battery', parseFloat(percent), { skipThrottle: true }).catch(() => {});
                }
                await this.setStoreValue('last_battery_percentage', percent).catch(() => { });
                this.log(`[REGISTER] [OK] Initial battery: ${percent}%`);
              }
            } catch (e) {
              this.log('[REGISTER] [INFO] Initial battery read skipped (device sleeping)');
            }
          }, 2000); // 2s delay to let device settle

          this.log('[REGISTER] [OK] Button battery configured (initial read in background)');
        } catch (err) {
          this.error('[REGISTER] [ERR] Button battery registration failed:', err.message);
        }
      }

      this.log('[REGISTER] [OK] Button registration complete (battery only)');
      return;  // Exit immediately - buttons don't need other capabilities
    }

    this.log(`[REGISTER] zclNode available: ${!!this.zclNode}`);
    this.log(`[REGISTER] zclNode.endpoints available: ${!!this.zclNode?.endpoints}`);

    let registeredCount = 0;

    if (!this.zclNode) {
      this.error('[REGISTER] [ERR] zclNode not available - cannot register capabilities');
      return;
    }

    let endpoint = this.zclNode.endpoints?.[1];

    if (!endpoint) {
      this.log('[REGISTER] [WARN]  Endpoint 1 not available');
      this.log(`[REGISTER] Available endpoints: ${Object.keys(this.zclNode.endpoints || {}).join(', ')}`);

      // Try to find ANY valid endpoint
      const availableEndpoints = Object.keys(this.zclNode.endpoints || {}).filter(ep => ep !== '0');
      if (availableEndpoints.length === 0) {
        this.error('[REGISTER] [ERR] No endpoints available at all!');
        return;
      }

      // Use first available endpoint
      const firstEp = availableEndpoints[0];
      endpoint = this.zclNode.endpoints[firstEp];
      this.log(`[REGISTER] Using endpoint ${firstEp} instead`);
    }

    this.log(`[REGISTER] Endpoint clusters: ${Object.keys(endpoint?.clusters || {}).join(', ')}`);

    // [SMART] Get intelligent reporting intervals from IntelligentDataManager
    const dataConfig = this.intelligentDataManager?.config || null;
    const intervals = dataConfig?.intervals || {};

    // Determine device profile for interval optimization
    let profileMultiplier = 1;
    let maxReportsPerHour = 60;

    if (dataConfig && dataConfig.deviceProfiles) {
      if (this.powerType === 'BATTERY') {
        // Battery devices: 2x longer intervals to save power
        profileMultiplier = dataConfig.deviceProfiles.battery.multiplier || 2;
        maxReportsPerHour = dataConfig.deviceProfiles.battery.maxReportsPerHour || 10;
        this.log('[REGISTER] [BAT] Using BATTERY profile (2x longer intervals)');
      } else if (this.powerType === 'AC' || this.powerType === 'DC') {
        // AC/DC devices: normal intervals
        profileMultiplier = dataConfig.deviceProfiles.ac_powered.multiplier || 1;
        maxReportsPerHour = dataConfig.deviceProfiles.ac_powered.maxReportsPerHour || 60;
        this.log('[REGISTER] [PWR] Using AC/DC profile (normal intervals)');
      }
    }

    this.log(`[REGISTER] Interval multiplier: ${profileMultiplier}x | Max reports/hour: ${maxReportsPerHour}`);

    // BATTERY
    // v5.5.34: Skip ZCL battery registration for devices using Tuya DP battery
    if (this.hasCapability('measure_battery') && endpoint.clusters?.powerConfiguration && !this.skipZclBatteryPolling && !this.usesTuyaDPBattery) {
      try {
        this.log('[REGISTER] [BAT] Registering measure_battery...');
        await this.registerCapability('measure_battery', CLUSTER.POWER_CONFIGURATION, {
          get: 'batteryPercentageRemaining',
          report: 'batteryPercentageRemaining',
          // [SMART] Use BatteryManager for accurate calculation if voltage available
          reportParser: async value => {
            // Simple /2 conversion (Zigbee standard)
            const simplePercent = BaseUnifiedDevice._safeBatteryPercent(value);

            // v9.1.2: FIX - was returning simplePercent (triggering update) instead of skipping
            // When throttled, return null to prevent the reportParser from setting the value
            if (this._shouldThrottleBattery(simplePercent)) {return null;}

            // Try to get voltage for more accurate calculation
            // v5.2.76: Add defensive check for calculatePercentageFromVoltage method
            if (this.batteryManager && this.batteryType &&
              typeof this.batteryManager.calculatePercentageFromVoltage === 'function') {
              try {
                // Voltage might be in store from previous read
                const storedVoltage = this.getStoreValue('batteryVoltage');
                if (storedVoltage) {
                  const accuratePercent = this.batteryManager.calculatePercentageFromVoltage(
                    storedVoltage / 10, // Convert to V
                    this.batteryType
                  );
                  if (accuratePercent !== null) {
                    this.log(`[BATTERY] [SMART] Accurate: ${accuratePercent}% (voltage-based) vs Simple: ${simplePercent}%`);

                    // Update alarm_battery if capability exists
                    if (this.hasCapability('alarm_battery')) {
                      const threshold = this.getSetting('battery_low_threshold') || 20;
                      const isLow = accuratePercent < threshold;
                      await this.safeSetCapabilityValue('alarm_battery', isLow).catch(() => {});
                      this.log(`[BATTERY] Alarm: ${isLow ? 'LOW' : 'OK'} (${accuratePercent}% vs ${threshold}%)`);
                    }

                    // v5.8.69: Persist for sleeping device restore
                    this.setStoreValue('last_battery_percentage', Math.round(accuratePercent)).catch(() => {});
                    return Math.round(accuratePercent);
                  }
                }
              } catch (err) {
                this.error('[BATTERY] Voltage calculation error:', err);
                // Fallback to simple calculation
              }
            }

            this.log(`[BAT] [BATTERY] Calculated: ${simplePercent}%`);

            // v5.8.69: Persist for sleeping device restore
            this.setStoreValue('last_battery_percentage', simplePercent).catch(() => {});

            // Update alarm_battery with simple percent if capability exists
            if (this.hasCapability('alarm_battery')) {
              const threshold = this.getSetting('battery_low_threshold') || 20;
              const isLow = simplePercent < threshold;
              await this.safeSetCapabilityValue('alarm_battery', isLow).catch(() => {});
              this.log(`[BATTERY] Alarm: ${isLow ? 'LOW' : 'OK'} (${simplePercent}% vs ${threshold}%)`);
            }

            return simplePercent;
          },
          getParser: value => BaseUnifiedDevice._safeBatteryPercent(value, this),
          reportOpts: {
            configureAttributeReporting: {
              minInterval: Math.min(65535, Math.round((intervals.battery?.min || 3600) * profileMultiplier)),
              maxInterval: Math.min(65535, Math.round((intervals.battery?.max || 43200) * profileMultiplier)), // Cap at uint16 max (65535)
              minChange: intervals.battery?.change || 5
            }
          }
        });

        // Force initial read - try to get both percentage AND voltage
        const batteryAttrs = await endpoint.clusters.powerConfiguration.readAttributes([
          'batteryPercentageRemaining',
          'batteryVoltage'
        ]).catch(() => null);

        if (batteryAttrs) {
          let finalPercent = null; // v5.8.69: Don't default to 50 - use null until real data

          // Store voltage for future accurate calculations
          if (batteryAttrs.batteryVoltage != null) {
            await this.setStoreValue('batteryVoltage', batteryAttrs.batteryVoltage);

            // Calculate accurate percentage from voltage using BatteryManager
            // v5.2.76: Add defensive check for calculatePercentageFromVoltage method
            if (this.batteryManager && this.batteryType &&
              typeof this.batteryManager.calculatePercentageFromVoltage === 'function') {
              const voltage = batteryAttrs.batteryVoltage / 10; // Convert to V
              const accuratePercent = this.batteryManager.calculatePercentageFromVoltage(voltage, this.batteryType);
              if (accuratePercent !== null) {
                finalPercent = Math.round(accuratePercent);
                this.log(`[REGISTER] [SMART] Battery: ${finalPercent}% (voltage: ${voltage}V, type: ${this.batteryType})`);
              }
            }
          }

          // Fallback to simple percentage if voltage-based calculation failed
          if (batteryAttrs.batteryPercentageRemaining != null && finalPercent === null) {
            finalPercent = this.constructor._safeBatteryPercent(
              batteryAttrs.batteryPercentageRemaining,
              this,
            );
            this.log(`[REGISTER] [BAT] Battery: ${finalPercent}% (simple calculation)`);
          }

          // v5.8.69: Only set if we got real data
          if (finalPercent !== null && this.hasCapability('measure_battery')) {
            await this.safeSetCapabilityValue('measure_battery', parseFloat(finalPercent)).catch(() => {});
            await this.setStoreValue('last_battery_percentage', finalPercent).catch(() => {});
            this.log(`[REGISTER] measure_battery = ${finalPercent}%`);
          }
          registeredCount++;
        }

        // v5.8.69: Restore stored battery for sleeping devices that couldn't be read
        if (this.hasCapability('measure_battery') && this.getCapabilityValue('measure_battery') === null) {
          const stored = this.getStoreValue('last_battery_percentage');
          if (stored !== null && stored !== undefined && typeof stored === 'number') {
            await this.safeSetCapabilityValue('measure_battery', parseFloat(stored)).catch(() => {});
            this.log(`[REGISTER] Restored stored battery: ${stored}% (sleeping device)`);
          }
        }
      } catch (err) {
        this.error('[REGISTER] measure_battery failed:', err.message);
        // v5.8.69: Even on error, try to restore stored battery to avoid "?"
        if (this.hasCapability('measure_battery') && this.getCapabilityValue('measure_battery') === null) {
          const stored = this.getStoreValue('last_battery_percentage');
          if (stored !== null && stored !== undefined && typeof stored === 'number') {
            await this.safeSetCapabilityValue('measure_battery', parseFloat(stored)).catch(() => {});
            this.log(`[REGISTER] Restored stored battery on error: ${stored}%`);
          }
        }
      }
    }

    // TEMPERATURE
    if (this.hasCapability('measure_temperature') && endpoint.clusters?.temperatureMeasurement) {
      try {
        this.log('[REGISTER] [TEMP]  Registering measure_temperature...');
        await this.registerCapability('measure_temperature', CLUSTER.TEMPERATURE_MEASUREMENT, {
          get: 'measuredValue',
          report: 'measuredValue',
          reportParser: value => Math.round((value / 100) * 10) / 10,
          getParser: value => Math.round((value / 100) * 10) / 10,
          reportOpts: {
            configureAttributeReporting: {
              minInterval: Math.round((intervals.temperature?.min || 60) * profileMultiplier),
              maxInterval: Math.round((intervals.temperature?.max || 3600) * profileMultiplier),
              minChange: Math.round((intervals.temperature?.change || 0.5) * 100)  // Convert to raw value
            }
          }
        });

        // Force initial read
        const temp = await endpoint.clusters.temperatureMeasurement.readAttributes(['measuredValue']).catch(() => null);
        if (temp?.measuredValue != null) {
          const temperature = Math.round((temp.measuredValue / 100) * 10) / 10;
          await this.safeSetCapabilityValue('measure_temperature', parseFloat(temperature)).catch(() => {});
          this.log(`[REGISTER] measure_temperature = ${temperature}C`);
          registeredCount++;
        }
      } catch (err) {
        this.error('[REGISTER] [ERR] measure_temperature failed:', err.message);
      }
    }

    // HUMIDITY
    // v5.2.84: Check for both possible cluster names and use correct CLUSTER constant
    const humidityCluster = endpoint.clusters?.relativeHumidity || endpoint.clusters?.msRelativeHumidity;
    if (this.hasCapability('measure_humidity') && humidityCluster) {
      try {
        this.log('[REGISTER] [WET] Registering measure_humidity...');
        // v5.2.84: Use RELATIVE_HUMIDITY_MEASUREMENT if available, fallback to numeric cluster ID
        const clusterConstant = CLUSTER.RELATIVE_HUMIDITY_MEASUREMENT || CLUSTER.RELATIVE_HUMIDITY || 1029;
        await this.registerCapability('measure_humidity', clusterConstant, {
          get: 'measuredValue',
          report: 'measuredValue',
          reportParser: value => Math.round(value / 100),
          getParser: value => Math.round(value / 100),
          reportOpts: {
            configureAttributeReporting: {
              minInterval: Math.round((intervals.humidity?.min || 60) * profileMultiplier),
              maxInterval: Math.round((intervals.humidity?.max || 3600) * profileMultiplier),
              minChange: Math.round((intervals.humidity?.change || 5) * 100)  // Convert to raw value
            }
          }
        });

        // Force initial read - v5.2.84: Use the detected cluster variable
        const humid = await humidityCluster.readAttributes(['measuredValue']).catch(() => null);
        if (humid?.measuredValue != null) {
          const humidity = Math.round(humid.measuredValue / 100);
          await this.safeSetCapabilityValue('measure_humidity', parseFloat(humidity)).catch(() => {});
          this.log(`[REGISTER] measure_humidity = ${humidity}%`);
          registeredCount++;
        }
      } catch (err) {
        this.error('[REGISTER] [ERR] measure_humidity failed:', err.message);
      }
    }

    // LUMINANCE
    if (this.hasCapability('measure_luminance') && endpoint.clusters?.illuminanceMeasurement) {
      try {
        this.log('[REGISTER] [SUN]  Registering measure_luminance...');
        await this.registerCapability('measure_luminance', CLUSTER.ILLUMINANCE_MEASUREMENT, {
          get: 'measuredValue',
          report: 'measuredValue',
          reportParser: value => Math.round(Math.pow(10, (value - 1) / 10000)),
          getParser: value => Math.round(Math.pow(10, (value - 1) / 10000)),
          reportOpts: {
            configureAttributeReporting: {
              minInterval: 60,      // 1 min
              maxInterval: 3600,    // 1 hour
              minChange: 1000       // ~10 lux change
            }
          }
        });

        // Force initial read
        const lux = await endpoint.clusters.illuminanceMeasurement.readAttributes(['measuredValue']).catch(() => null);
        if (lux?.measuredValue != null) {
          const luminance = Math.round(Math.pow(10, (lux.measuredValue - 1) / 10000));
          await this.safeSetCapabilityValue('measure_luminance', parseFloat(luminance)).catch(() => {});
          this.log(`[REGISTER] measure_luminance = ${luminance} lux`);
          registeredCount++;
        }
      } catch (err) {
        this.error('[REGISTER] [ERR] measure_luminance failed:', err.message);
      }
    }

    // OCCUPANCY (Motion)
    if (this.hasCapability('alarm_motion') && endpoint.clusters?.occupancySensing) {
      try {
        this.log('[REGISTER] [WALK] Registering alarm_motion...');
        await this.registerCapability('alarm_motion', CLUSTER.OCCUPANCY_SENSING, {
          get: 'occupancy',
          report: 'occupancy',
          reportParser: value => (value & 1) === 1,
          getParser: value => (value & 1) === 1,
          reportOpts: {
            configureAttributeReporting: {
              minInterval: 0,        // Immediate
              maxInterval: 300,      // 5 min
              minChange: 1           // Any change
            }
          }
        });

        // Force initial read
        const occ = await endpoint.clusters.occupancySensing.readAttributes(['occupancy']).catch(() => null);
        if (occ?.occupancy != null) {
          const motion = (occ.occupancy & 1) === 1;
          await this.safeSetCapabilityValue('alarm_motion', motion).catch(() => {});
          this.log(`[REGISTER] alarm_motion = ${motion}`);
          registeredCount++;
        }
      } catch (err) {
        this.error('[REGISTER] [ERR] alarm_motion failed:', err.message);
      }
    }

    // CONTACT (Door/Window)
    if (this.hasCapability('alarm_contact') && endpoint.clusters?.iasZone) {
      try {
        this.log('[REGISTER] [DOOR] Registering alarm_contact...');
        // IAS Zone uses events, not reporting
        this.registerCapabilityListener('alarm_contact', async (value) => {
          this.log('[CONTACT] Value changed:', value);
        });

        // Force initial read
        const zone = await endpoint.clusters.iasZone.readAttributes(['zoneStatus']).catch(() => null);
        if (zone?.zoneStatus != null) {
          const open = (zone.zoneStatus & 1) === 1;
          await this.safeSetCapabilityValue('alarm_contact', open).catch(() => {});
          this.log(`[REGISTER] alarm_contact = ${open}`);
          registeredCount++;
        }
      } catch (err) {
        this.error('[REGISTER] [ERR] alarm_contact failed:', err.message);
      }
    }

    this.log(`[REGISTER] [OK] Registered ${registeredCount} capabilities with automatic reporting`);
    this.log('[REGISTER] [GOAL] Data will now flow automatically from device to Homey!');
  }

  /**
   * Configure standard Zigbee battery reporting (cluster 0x0001)
   * For devices with powerConfiguration cluster
   */
  async configureStandardBatteryReporting() {
    try {
      const endpoint = this.zclNode && this.zclNode.endpoints && this.zclNode.endpoints[1];
      if (!endpoint || !endpoint.clusters || !endpoint.clusters.powerConfiguration) {
        this.log('[BATTERY] No powerConfiguration cluster on endpoint 1');
        return;
      }

      this.log('[BATTERY] Configuring standard battery reporting (cluster 0x0001)...');

      // Setup listener FIRST (always succeeds)
      // v5.5.504: Check capability exists before setting (intelligent adapter may have removed it)
      endpoint.clusters.powerConfiguration.on('attr.batteryPercentageRemaining', async value => {
        const percent = BaseUnifiedDevice._safeBatteryPercent(value);
          if (percent === null) {return;}
        if (this._shouldThrottleBattery(percent)) {return;}
        this.log('[BATTERY] batteryPercentageRemaining report:', value, '->', percent, '%');
        if (this.hasCapability('measure_battery')) {
          await this.safeSetCapabilityValue('measure_battery', parseFloat(percent)).catch(() => {});
        } else {
          this.log('[BATTERY] [WARN] measure_battery capability not available (removed by adapter?)');
        }
      });

      let skipProfileBattery = false;
      try {
        const profile = this._tuyaProfile || (typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null);
        skipProfileBattery = !!(profile?.skipBatteryReporting || profile?.noEf00Tx);
      } catch (_e) { /* soft */ }
      const firstInit = typeof this.isFirstInit === 'function' ? this.isFirstInit() : false;
      if (skipProfileBattery || (!firstInit && isSleepyBattery(this))) {
        this.log('[BATTERY] [SKIP] Skipping battery configureReporting TX on sleepy device (passive listener active, P3668)');
        return;
      }

      // Try configureReporting but don't fail if device is sleepy
      try {
        await endpoint.clusters.powerConfiguration.configureReporting({
          batteryPercentageRemaining: REPORTING.battery,
        });
        this.log('[BATTERY] [OK] Standard battery reporting configured');
      } catch (configErr) {
        // Sleepy devices (buttons, sensors) often timeout
        // This is NORMAL - they'll send reports spontaneously
        this.log('[BATTERY] [WARN] configureReporting failed (device sleepy?), but listener active');
        this.log('[BATTERY] Device will report battery when it wakes up');
      }
    } catch (err) {
      this.error('[BATTERY] Error setting up battery reporting:', err);
    }
  }

  /**
   * Called when device is added - sanitize name
   */
  async onAdded() {
    try { // P3198: one anonymised diag line once the interview has settled
      this.homey.setTimeout(() => { try { require('../diagnostics/DeviceDiagSnapshot').dumpDevice(this, 'paired'); } catch (_e) { /* soft */ } }, 60 * 1000);
    } catch (_e) { /* soft */ }
    try { this.homey?.app?.featureFlowCards?.onDeviceListChanged?.(); } catch (_e) { /* soft */ } // P3065 D13: autocomplete cache
    try { await require('../utils/driver-preference').recordPairedDriver(this); } catch (_e) { /* soft */ } // P3424: pairing driver = user choice
    this.log('[ADDED] Device added, sanitizing name...');

    try {
      // Auto-sanitize device name (remove "(Hybrid)", "[Battery]", etc.)
      await TitleSanitizer.autoSanitizeDeviceName(this);

      this.log('[OK] Device name sanitized');
    } catch (err) {
      this.error('[SANITIZE] Error sanitizing device name:', err);
    }

    // Call parent onAdded if it exists
    if (super.onAdded && typeof super.onAdded === 'function') {
      try {
        await super.onAdded();
      } catch (err) {
        this.error('Parent onAdded failed:', err);
      }
    }
  }

  /**
   * Cleanup on device deletion
   */
  // WHY(P3643): Homey SDK3 invokes onUninit() on app restart, update and re-init
  // (onDeleted() only runs on permanent removal). Release timers, intervals, managers
  // and cluster listeners here too so torn-down devices never leak memory or crash.
  async onUninit() {
    this._destroyed = true;
    try { require('../utils/data-collector').stopDeviceCollection(this); } catch (_e) { /* soft */ }
    try { if (this._zbResilience) { require('../reliability/ZigbeeResilience').detach(this._zbResilience); this._zbResilience = null; } } catch (_e) { /* soft */ }
    (this.telemetryEstimator || this.__deviceTelemetryEstimator)?.destroy?.();
    this._invalidateCapabilityMap();

    try {
      safeCleanupManager(this, this._patchManager, 'PatchManager');
      removeClusterListeners(this);
      const managers = [
        { instance: this.dynamicCapabilityManager, name: 'DynamicCapabilityManager' },
        { instance: this.iasZoneManager, name: 'IASZoneManager' },
        { instance: this.tuyaEF00Manager, name: 'TuyaEF00Manager' },
        { instance: this.multiEndpointManager, name: 'MultiEndpointManager' },
        { instance: this.commandListener, name: 'CommandListener' },
        { instance: this.intelligentAdapter, name: 'IntelligentDeviceAdapter' },
        { instance: this.intelligentBattery, name: 'IntelligentBatteryManager' },
        { instance: this.intelligentPower, name: 'IntelligentPowerManager' },
        { instance: this._dataRecoveryManager, name: 'DataRecoveryManager' },
      ];
      for (const { instance, name } of managers) {
        safeCleanupManager(this, instance, name);
      }
      this.intelligentAdapter = null;
      this.intelligentBattery = null;
      this.intelligentPower = null;
      this._dataRecoveryManager = null;
      this.DataQuery = null;
      clearTimers(this, TIMER_NAMES);
      clearIntervals(this, ['periodicReadTimer']);
      try { require('../utils/OwnedTimerSweep').sweepOwnedTimers(this); } catch (_e) { /* soft */ }
    } catch (err) {
      this.error('[CLEANUP] Device onUninit cleanup failed:', err);
    }

    if (super.onUninit && typeof super.onUninit === 'function') {
      await super.onUninit();
    }
  }

  async onDeleted() {
    // v5.5.313: Mark device as deleted to prevent capability updates from async callbacks
    this._destroyed = true;
    try { this.homey?.app?.featureFlowCards?.onDeviceListChanged?.(); } catch (_e) { /* soft */ } // P3065 D13: autocomplete cache
    try { require('../utils/data-collector').stopDeviceCollection(this); } catch (_e) { /* soft */ } // P2960
    this._deleted = true;
    try { require('../utils/driver-preference').clearUserPreferredDriver(this).catch(() => {}); } catch (_e) { /* soft */ } // P3424: no stale preference
    try { if (this._zbResilience) { require('../reliability/ZigbeeResilience').detach(this._zbResilience); this._zbResilience = null; } } catch (_e) { /* soft */ }
    (this.telemetryEstimator || this.__deviceTelemetryEstimator)?.destroy?.(); // P2915: record() attaches without setting telemetryEstimator

    // v9.0.40: Release capability map cache on device deletion
    this._invalidateCapabilityMap();

    this.log('[CLEANUP] Device being removed...');

    try {
      // Use shared cleanup utilities for consistency and reduced duplication
      safeCleanupManager(this, this._patchManager, 'PatchManager');
      removeClusterListeners(this);

      // Cleanup managers (each with cleanup() or destroy() method)
      const managers = [
        { instance: this.dynamicCapabilityManager, name: 'DynamicCapabilityManager' },
        { instance: this.iasZoneManager, name: 'IASZoneManager' },
        { instance: this.tuyaEF00Manager, name: 'TuyaEF00Manager' },
        { instance: this.multiEndpointManager, name: 'MultiEndpointManager' },
        { instance: this.commandListener, name: 'CommandListener' },
        { instance: this.intelligentAdapter, name: 'IntelligentDeviceAdapter' },
        { instance: this.intelligentBattery, name: 'IntelligentBatteryManager' },
        { instance: this.intelligentPower, name: 'IntelligentPowerManager' },
        { instance: this._dataRecoveryManager, name: 'DataRecoveryManager' },
      ];
      for (const { instance, name } of managers) {
        safeCleanupManager(this, instance, name);
      }

      // Null out references for GC
      this.intelligentAdapter = null;
      this.intelligentBattery = null;
      this.intelligentPower = null;
      this._dataRecoveryManager = null;
      this.DataQuery = null;

      // Clear pending timers and intervals
      clearTimers(this, TIMER_NAMES);
      clearIntervals(this, ['periodicReadTimer']);
      try { require('../utils/OwnedTimerSweep').sweepOwnedTimers(this); } catch (_e) { /* soft */ } // P3065

      this.log('[CLEANUP] Device cleanup complete');
    } catch (err) {
      this.error('[CLEANUP] Device cleanup failed:', err);
    }

    // Call parent onDeleted if it exists and is a function
    if (super.onDeleted && typeof super.onDeleted === 'function') {
      try {
        await super.onDeleted();
      } catch (err) {
        this.error('Parent onDeleted failed:', err);
      }
    }
  }

  // ========================================================================
  // v5.2.9: DIAGNOSTICS
  // ========================================================================

  /**
   * Run full diagnostics on this device
   * Can be called from settings or via API
   * @returns {Object} Diagnostic results
   */
  async runDiagnostics() {
    if (!DeviceDiagnostics) {
      this.log('[DIAG] DeviceDiagnostics not available');
      return { error: 'Diagnostics module not loaded' };
    }

    try {
      const diagnostics = new DeviceDiagnostics(this);
      const results = await diagnostics.runFullDiagnostics();

      // Store results for later access
      await this.setStoreValue('last_diagnostics', {
        timestamp: Date.now(),
        results: results
      }).catch(() => { });

      return results;
    } catch (err) {
      this.error('[DIAG] Failed to run diagnostics:', err);
      return { error: err.message };
    }
  }

  /**
   * Get recommendations for fixing issues
   * @returns {Array} List of recommendations
   */
  async getRecommendations() {
    if (!DeviceDiagnostics) {
      return [];
    }

    try {
      const diagnostics = new DeviceDiagnostics(this);
      await diagnostics.runFullDiagnostics();
      return diagnostics.getRecommendations();
    } catch (err) {
      this.error('[DIAG] Failed to get recommendations:', err);
      return [];
    }
  }

  /**
   * Get device KPIs for monitoring
   * @returns {Object} KPI data
   */
  async getKPIs() {
    const kpis = {
      name: this.getName(),
      available: this.getAvailable(),
      lastSeen: await this.getStoreValue('last_seen').catch(() => null),
      // Homey >=12.3.0 exposes ZigBeeNode.ieeeAddress; fall back to device data on older firmware.
      ieeeAddress: (this.zclNode && this.zclNode.ieeeAddress) || (this.getData && (this.getData() || {}).ieee) || null,
      resilience: this._zbResilience ? this._zbResilience.snapshot() : null,
      capabilities: {}
    };

    // Collect capability values
    for (const cap of this.getCapabilities()) {
      try {
        kpis.capabilities[cap] = await this.getCapabilityValue(cap);
      } catch (e) {
        kpis.capabilities[cap] = null;
      }
    }

    // Battery info
    if (this.hasCapability('measure_battery')) {
      kpis.battery = {
        level: await this.getCapabilityValue('measure_battery').catch(() => null),
        lastUpdate: await this.getStoreValue('last_battery_update').catch(() => null)
      };
    }

    // Connectivity
    kpis.connectivity = {
      signalQuality: await this.getStoreValue('signal_quality').catch(() => null),
      lastCommunication: await this.getStoreValue('last_data_received').catch(() => null)
    };

    return kpis;
  }

  // =============================================================================
  // v9.0.87: UNIVERSAL ZIGBEE ENGINE - Multi-Endpoint Battery Scanning
  // =============================================================================

  /**
   * Scan ALL endpoints for battery cluster (genPowerCfg 0x0001).
   * Some non-Tuya devices (Xiaomi, Sonoff SNZB-02P) report battery on EP2/EP3.
   * Also handles Xiaomi/Aqara proprietary battery via basic cluster 0xFF01 TLV.
   *
   * @returns {Object|null} { endpoint, percent, source } or null if not found
   */
  async _scanAllEndpointsForBattery() {
    if (!this.zclNode?.endpoints) {return null;}

    const endpoints = Object.entries(this.zclNode.endpoints);
    this.log(`[UNIVERSAL-BATTERY] Scanning ${endpoints.length} endpoints for battery...`);

    for (const [epId, endpoint] of endpoints) {
      if (!endpoint?.clusters) {continue;}

      // Strategy 1: Standard ZCL genPowerCfg (0x0001)
      const powerCfg = endpoint.clusters.powerConfiguration ||
                       endpoint.clusters.genPowerCfg ||
                       endpoint.clusters?.[0x0001];
      if (powerCfg) {
        try {
          const attrs = await powerCfg.readAttributes(['batteryPercentageRemaining', 'batteryVoltage']);
          if (attrs?.batteryPercentageRemaining != null && attrs.batteryPercentageRemaining !== 255 && attrs.batteryPercentageRemaining !== 200) {
            const percent = BaseUnifiedDevice._safeBatteryPercent(attrs.batteryPercentageRemaining) ?? 0;
            this.log(`[UNIVERSAL-BATTERY] [OK] Found battery on EP${epId} (ZCL): ${percent}%`);
            return { endpoint: epId, percent, source: 'zcl_powerCfg' };
          }
          if (attrs?.batteryVoltage != null && attrs.batteryVoltage > 0 && attrs.batteryVoltage < 255) {
            const voltage = attrs.batteryVoltage / 10;
            const UBH = require('../battery/UnifiedBatteryHandler');
            // v9.0.388: pas de fallback linéaire - UBH a un fallback CR2032 interne
            const percent = UBH.calculateFromVoltage(voltage, 'CR2032');
            this.log(`[UNIVERSAL-BATTERY] [OK] Found battery on EP${epId} (voltage): ${voltage}V = ${percent}%`);
            return { endpoint: epId, percent: Math.max(0, Math.min(100, percent)), source: 'zcl_voltage' };
          }
        } catch {}
      }

      // Strategy 2: Xiaomi/Aqara proprietary battery via basic cluster 0xFF01 TLV
      const basic = endpoint.clusters.basic || endpoint.clusters.genBasic || endpoint.clusters?.[0x0000];
      if (basic) {
        try {
          const attrs = await basic.readAttributes([0xFF01]);
          if (attrs?.[0xFF01] !== undefined) {
            const tlvData = attrs[0xFF01];
            // Xiaomi TLV format: type(1) + length(1) + value(N) pairs
            // Battery is typically type 0x01 with 1-byte value (0-100)
            if (Buffer.isBuffer(tlvData) && tlvData.length >= 2) {
              let offset = 0;
              while (offset < tlvData.length - 1) {
                const type = tlvData[offset];
                const len = tlvData[offset + 1];
                if (type === 0x01 && len === 1 && offset + 2 < tlvData.length) {
                  const battery = tlvData[offset + 2];
                  if (battery >= 0 && battery <= 100) {
                    this.log(`[UNIVERSAL-BATTERY] [OK] Found battery on EP${epId} (Xiaomi TLV): ${battery}%`);
                    return { endpoint: epId, percent: battery, source: 'xiaomi_tlv' };
                  }
                }
                offset += 2 + len;
              }
            }
          }
        } catch {}
      }
    }

    this.log('[UNIVERSAL-BATTERY] No battery found on any endpoint');
    return null;
  }

  /**
   * v9.0.87: Universal onEndDeviceAnnounce handler.
   * Re-applies critical configurations when a sleepy device wakes up.
   * Called automatically by the Zigbee SDK when a device announces itself.
   */
  async onEndDeviceAnnounce() {
    if (this._destroyed) {return;}

    try {
      const BootBudget = require('../performance/BootBudget');
      BootBudget.markRadioActivity(this);
      if (this._deferDataRecoveryInit && !BootBudget.isHeapCritical()) {
        this._deferDataRecoveryInit = false;
        await this._initDataRecoveryManager().catch(() => {});
      }
    } catch (_e) { /* optional */ }

    try {
      await super.onEndDeviceAnnounce();
    } catch {}

    // Re-read battery if needed (5min/2% dedup)
    // WHY(P2733 / Bastien TS004x): skipBatteryReporting remotes - never
    // _scanAllEndpointsForBattery on wake (TX storm -> mesh TX err + dead presses).
    if (this.hasCapability('measure_battery')) {
      let skipBattScan = false;
      try {
        const p = this._tuyaProfile || this.getDeviceProfile?.() || {};
        skipBattScan = !!(p.skipBatteryReporting || p.snappyRelayFlow || p.noEf00Tx);
        if (!skipBattScan) {
          const { shouldSkipSleepyRemoteBatteryTx } = require('../zigbee/PowerClusterPolicy');
          skipBattScan = shouldSkipSleepyRemoteBatteryTx(p, { device: this, homey: this.homey });
        }
      } catch (_e) { /* soft */ }
      if (skipBattScan) {
        this.log('[ANNOUNCE] P2733 skip battery endpoint scan (skipBatteryReporting / snappy)');
      } else {
      const lastBattery = await this.getStoreValue('last_battery_percentage').catch(() => null);
      const lastBatteryTime = await this.getStoreValue('last_battery_time').catch(() => 0);
      const now = Date.now();
      const elapsed = now - (lastBatteryTime || 0);

      if (elapsed > 300000 || lastBattery === null) { // 5 min dedup
        this.log('[ANNOUNCE] [BAT] Re-reading battery after wake...');
        const batteryResult = await this._scanAllEndpointsForBattery();
        if (batteryResult && batteryResult.percent !== lastBattery) {
          await this.safeSetCapabilityValue('measure_battery', batteryResult.percent).catch(() => {});
          await this.setStoreValue('last_battery_percentage', batteryResult.percent).catch(() => {});
          await this.setStoreValue('last_battery_time', now).catch(() => {});
          this.log(`[ANNOUNCE] [BAT] Battery updated: ${batteryResult.percent}% (from EP${batteryResult.endpoint})`);
        }
      }
      }
    }

    // Re-apply scene mode for TS004F/TS0044 button devices
    // WHY(P2733): snappy TS0041-44 skip8004 - never wake-write 0x8004 from base
    if (this._universalSceneModeSwitch) {
      try {
        const p = this._tuyaProfile || this.getDeviceProfile?.() || {};
        if (p.skip8004 || p.writeSceneAttr === false || p.snappyRelayFlow) {
          this.log('[ANNOUNCE] P2733 skip scene-mode wake write (skip8004 / snappy)');
        } else {
          await this._universalSceneModeSwitch(this.zclNode);
        }
      } catch {}
    }

    // Re-configure energy reporting for plug devices
    if (this.hasCapability('measure_power') && this._configureEnergyReporting) {
      try {
        await this._configureEnergyReporting();
      } catch {}
    }

    // WHY(P2475 / Z2M forceTimeUpdates): MCU clocks drift after rejoin - re-arm EF00 + mcuSyncTime soft.
    // WHY(P2741 / Bastien 6bdc3c5e @ 1.0.107): snappy remotes have no MCU clock - mcuSyncTime
    // on endDeviceAnnounce still TX and can mute pile (log showed P2475 after P2733 listen-only).
    try {
      const profile = (typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null)
        || this._deviceProfile || {};
      const skipMcuSync = !!(profile.skipBatteryReporting || profile.snappyRelayFlow || profile.noEf00Tx);
      if (skipMcuSync) {
        this.log?.('[P2741] skip MCU time re-sync on announce (snappy / skipBatteryReporting)');
      } else {
        const zcl = this.zclNode;
        const ef00 = this.tuyaEF00Manager || this._tuyaEF00Manager || this.io?.ef00;
        if (zcl && ef00 && typeof ef00.sendTimeSync === 'function') {
          const last = Number(this._p2475LastMcuSyncMs) || 0;
          if (Date.now() - last > 120000) {
            this._p2475LastMcuSyncMs = Date.now();
            ef00.sendTimeSync(zcl, { forceSync: true, useFallbackChain: true }).catch(() => {});
            this.log?.('[P2475] MCU time re-sync on endDeviceAnnounce');
          }
        }
      }
    } catch (_e) { /* soft */ }
  }
}

// v5.5.855: Apply PeriodicAutoEnricherMixin for dynamic capability detection
Object.assign(BaseUnifiedDevice.prototype, PeriodicAutoEnricherMixin);

BaseUnifiedDevice.BaseUnifiedDevice = BaseUnifiedDevice;
module.exports = BaseUnifiedDevice;

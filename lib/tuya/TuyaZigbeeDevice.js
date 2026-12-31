'use strict';
const { lazy } = require('../utils/lazyRequire');

const { ZigBeeDevice } = require('homey-zigbeedriver');
// Local backports from zigbee-clusters 3.x / homey-zigbeedriver 2.2.18 (Node >= 22 only upstream).
require('../zigbee/ZigbeeLibBackports').apply();
// P3389: at most 2 configureAttributeReporting calls in flight during the first 3 min of uptime (boot stampede).
require('../performance/BootTxGate').installOn(ZigBeeDevice);
const { safeSetTimeout, safeClearTimeout, isDestroyed } = require('../utils/safe-timers');
const DiagnosticLogsCollector = require('../diagnostics/DiagnosticLogsCollector');
const DiagnosticLogger = require('../diagnostics/DiagnosticLogger');
const CalibrationLedger = require('../helpers/CalibrationLedger'); // P3002: calibrate once
const { trackTx, trackRx, isRadarFloodDriver, isRadarFloodContext } = require('../utils/UniversalThrottleManager');
const CapabilityMapCache = require('../utils/CapabilityMapCache');
const DeviceTelemetryEstimator = lazy(() => require('../utils/DeviceTelemetryEstimator'), { name: 'DeviceTelemetryEstimator' }); // P2931 lazy
const RawFrameDeduplicator = require('../zigbee/RawFrameDeduplicator');
const { assertZCLNode, assertClusterSpecification } = require('../util/index');
const EnergyJumpGuard = require('./EnergyJumpGuard');
const { installDeviceIO, shouldSkipIasOnlyEf00Tx } = require('../io/DeviceIOFacade');
const { shouldSkipEf00Query } = require('../zigbee/MeshFloodCalm');
const EventDeduplicationLayer = require('../filter/EventDeduplicationLayer');
const { shouldSendReconnectNotice } = require('../utils/ReconnectNoticeGate'); // P3037b: loaded at app start = grace origin

/**
 * TuyaZigbeeDevice - Base class for all Tuya Zigbee devices
 * Provides common functionality for Tuya devices
 * NOW WITH:
 * - [BOT] INTELLIGENT DRIVER ADAPTATION
 * - [STAT] COMPREHENSIVE DIAGNOSTIC LOGS
 * - [AC] P102 DeviceIOFacade (this.io) - unified DP/ZCL/raw/IAS I/O
 *
 * Phase 2-4 fusion (hooks on this.io): fuseBattery, fuseButton, fuseSos, fuseScene
 * - BatteryRouter/UnifiedBatteryHandler, Physical/VirtualButtonMixin, IAS ACE/Zone, MultistateInput.
 */

// Apply DiagnosticLogsCollector mixin to ZigBeeDevice
const ZigBeeDeviceWithDiagnostics = DiagnosticLogsCollector(ZigBeeDevice);

// Universal Button Management Elevation (v7.1.0)
const PhysicalButtonMixin = require('../mixins/PhysicalButtonMixin');
const VirtualButtonMixin = require('../mixins/VirtualButtonMixin');
const { registerNamedButtonFallbacks } = require('../mixins/NamedButtonFallback');
// P2914: NetworkResilience is only needed for the rare Enigma report path; load it there.

let _enigmaReportBreaker;
function getEnigmaReportBreaker() {
  if (!_enigmaReportBreaker) {
    _enigmaReportBreaker = require('../utils/NetworkResilience').createNetworkBreaker('EnigmaIssueReport', {
      failureThreshold: 3,
      resetTimeout: 120000,
    });
  }
  return _enigmaReportBreaker;
}

class TuyaZigbeeDevice extends PhysicalButtonMixin(VirtualButtonMixin(ZigBeeDeviceWithDiagnostics)) {

  constructor(...args) {
    super(...args);

    // [GUARD] DESTRUCTION GUARD (v8.5.0) - Prevents "Cannot access this.homey" crashes
    this._destroyed = false;

    // P3578: optional per-device 'iot_dp_overrides' text setting (only drivers that declare it; the
    // app settings page covers every device without growing app.json). Never blocks onSettings.
    try {
      const nativeSettings = this.onSettings;
      if (typeof nativeSettings === 'function') {
        this.onSettings = async (ev, ...rest) => {
          try {
            if (ev && Array.isArray(ev.changedKeys) && ev.changedKeys.includes('iot_dp_overrides')) {
              require('../intelligence').onDeviceOverridesSetting(this, ev.newSettings && ev.newSettings.iot_dp_overrides);
            }
          } catch (_e) { /* optional */ }
          return nativeSettings.apply(this, [ev, ...rest]);
        };
      }
    } catch (_e) { /* optional */ }

    // P2935: subclasses that never call super.onNodeInit (BaseUnifiedDevice, TuyaUnifiedDevice...)
    // still get the ZCL cluster layer, 15 s after THEIR native init resolved. Idempotent.
    try {
      const nativeInit = this.onNodeInit;
      if (typeof nativeInit === 'function') {
        this.onNodeInit = async (...a) => {
          // P3011: link ZCLNode -> device so unsupported-op marks persist per device
          try { require('../zigbee/ZclUnsupportedGuard').linkDevice(this, a[0] && a[0].zclNode); } catch (_e) { /* optional */ }
          // P3040: first-start TX pacer (dedupe identical requests, basic-attr cache, spaced starts)
          const _p3040t0 = Date.now();
          try { require('../zigbee/InitTxPacer').attach(this, (a[0] && a[0].zclNode) || this.zclNode, { node: (a[0] && a[0].node) || this.node }); } catch (_e) { /* optional */ }
          let r;
          try {
            r = await nativeInit.apply(this, a);
          } finally {
            this._p3040InitMs = Date.now() - _p3040t0;
            this._p3040ScheduleMetrics();
          }
          // P3578: local IoT inference engine (missing-cluster injection, unknown-DP classifier,
          // wake-up probes, user overrides). Zero TX at attach, never throws (lib/intelligence).
          try {
            const _p3578z = (a[0] && a[0].zclNode) || this.zclNode;
            require('../intelligence').attach(this, {
              zclNode: _p3578z,
              node: (a[0] && a[0].node) || this.node,
              getCoordinatorIeee: () => {
                const M = require('../managers/IEEEAddressManager');
                return new M(this).getCoordinatorIeeeAddress();
              },
            });
          } catch (_e) { /* optional */ }
          try {
            if (!this._destroyed && this.homey && typeof this.homey.setTimeout === 'function') {
              this.homey.setTimeout(() => {
                if (this._destroyed) { return; }
                try {
                  Promise.resolve(require('../zigbee/cluster/ClusterLayerAttach').attach(this, (a[0] && a[0].zclNode) || this.zclNode)).catch(() => {});
                } catch (_e) { /* optional */ }
              }, 15000 + Math.floor(Math.random() * 5000));
              // P3207: runtime bindings for clusters kept out of the manifest (GH#598), descriptor-gated
              this.homey.setTimeout(() => {
                if (this._destroyed) { return; }
                try {
                  Promise.resolve(require('../zigbee/DynamicBindingAdapter').attach(this, (a[0] && a[0].zclNode) || this.zclNode)).catch(() => {});
                } catch (_e) { /* optional */ }
              }, 5000 + Math.floor(Math.random() * 3000));
            }
          } catch (_e) { /* optional */ }
          return r;
        };
      }
    } catch (_e) { /* optional */ }

    // [GUARD] Bound log/error helpers - NEVER assign to this.error/this.log.
    // Homey SDK3 marks them read-only; assignment throws
    // "Cannot assign to read only property 'error'" and kills device init
    // (Gmail crashes: ContactSensor / SosEmergency / WaterLeak / SoilSensor).
    // Use this._boundError / this._boundLog for .catch(...) callbacks so
    // unbound this never yields "reading '_destroyed'".
    try {
      this._boundError = typeof this.error === 'function'
        ? this.error.bind(this)
        : (...args) => { try { console.error(...args); } catch (_e) { /* noop */ } };
      this._boundLog = typeof this.log === 'function'
        ? this.log.bind(this)
        : (...args) => { try { console.log(...args); } catch (_e) { /* noop */ } };
    } catch (_e) {
      this._boundError = (...args) => { try { console.error(...args); } catch (__e) { /* noop */ } };
      this._boundLog = (...args) => { try { console.log(...args); } catch (__e) { /* noop */ } };
    }

    // [STAT] Structured diagnostic logger
    this._diagLogger = new DiagnosticLogger(this, 'TuyaZigbeeDevice');

    // [SKY] ANTIGRAVITY FAULT ISOLATOR
    this._antigravityIsolator = {
      mutedErrors: new Set([
        'TIMEOUT', 'MAC_NO_ACK', 'NWK_INVALID_REQUEST', 'APS_NOT_REGISTERED',
        'ZCL_STATUS_NOT_FOUND', 'UNSUPPORTED_ATTRIBUTE', 'INVALID_VALUE'
      ]),
      stats: { isolations: 0, lastIsolation: null }
    };

    // [LINK] PAIRING & NETWORK REJOIN (v9.1.0) - Fixes pairing failures and network drops
    this._pairingRetryState = {
      consecutiveFailures: 0,
      lastAttempt: null,
      lastSuccess: null,
      maxRetries: 5,
      backoffBaseMs: 2000,
      backoffMaxMs: 60000,
      rejoinAttempts: 0,
      maxRejoinAttempts: 3
    };

    // [AC] P102 Phase 1: Device I/O façade (safe methods; managers attach in onNodeInit)
    try {
      installDeviceIO(this);
    } catch (_e) {
      this.io = this.io || null;
    }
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

  // [WIP] L12-L14 Architectural Layer Getters
  get sessionManager() { return this.safeApp?.sessionManager; }
  get healthMonitor() { return this.safeApp?.healthMonitor; }
  get sanityFilter() { return this.safeApp?.sanityFilter; }

  /**
   * onNodeInit is called when the device is initialized
   */
  
  /** Safe app getter to prevent proxy crash */
  get safeApp() {
    try { if (!this.homey || this.homey.isDestroyed || this._destroyed) {return null;} return this.homey.app; } catch(e) { return null; }
  }

  /** 
   * [GUARD] Safe homey accessor - prevents "Cannot access this.homey" crash (v8.5.0)
   */
  get _safeHomey() {
    if (this._destroyed) {return null;}
    try { return this.homey; } catch(e) { return null; }
  }

  /**
   * [AC] P102: Install/attach DeviceIOFacade + single protocol pick.
   * Safe for bases that skip super.onNodeInit (UnifiedSwitch/Sensor/...).
   * Never throws.
   */
  async _initDeviceIO(zclNode) {
    try {
      if (!this.io) {installDeviceIO(this);}
      this.io.attach(zclNode || this.zclNode);
      // P3130: tile state follows main onoff (Homey >=13.5.0), fire-and-forget
      try { require('../ui/TileStateGuard').apply(this).catch(() => {}); } catch (_e) { /* optional */ }
      await this.io.pickProtocol(zclNode || this.zclNode).catch((err) => {
        this.log(`[IO] [WARN] pickProtocol failed: ${err?.message || err}`);
      });
      return this.io;
    } catch (err) {
      this.log(`[IO] [WARN] _initDeviceIO failed (non-fatal): ${err?.message || err}`);
      return this.io || null;
    }
  }

  /**
   * P102 Phase 2: deferred interview compensation (magic / EF00 / IAS / MCU / poll).
   * Never blocks pairing; never throws.
   */
  async _runIoInterviewCompensation(opts = {}) {
    try {
      if (!this.io || typeof this.io.runInterviewCompensation !== 'function') {return null;}
      return await this.io.runInterviewCompensation(opts);
    } catch (err) {
      this.log(`[IO] [WARN] interview compensation failed: ${err?.message || err}`);
      return null;
    }
  }

  /**
   * P203 - If this device is known (sacred couple) to belong on another driver,
   * surface a clear Homey unavailable message so users re-pair instead of running
   * wrong-class logic forever (wall dimmer <-> climate_sensor, etc.).
   *
   * WHY(P2282): Never use isForbiddenPlacement when pid is known - that mfr-wide
   * helper poisoned HOBEIAN water (3315-S / ZG-222*) via rain ZG-223Z forbid
   * (forum #2202 Peter diag 95a7c6e5 -> false "expect soil_sensor").
   * Placement stays enricher-only (unknown pid).
   */
  /**
   * P3040 (idea 6): pairing / first-start metrics. Counts and timings only (no IEEE, no name):
   * kept in store `pairing_metrics` and logged once as `[PAIR-METRICS]` for diagnostics.
   */
  _p3040ScheduleMetrics() {
    try {
      const pacer = this._initTxPacer;
      if (!pacer || this._p3040MetricsTimer || !this.homey || typeof this.homey.setTimeout !== 'function') {return;}
      const wait = Math.max(1000, pacer.o.windowMs - (Date.now() - pacer.startedAt));
      this._p3040MetricsTimer = this.homey.setTimeout(() => {
        if (this._destroyed) {return;}
        try {
          const prev = this.getStoreValue && this.getStoreValue('pairing_metrics');
          const m = pacer.metrics({
            driver: this.driver && this.driver.id,
            initMs: this._p3040InitMs,
            starts: ((prev && prev.starts) || 0) + 1,
            at: new Date().toISOString().slice(0, 16),
          });
          this.log(`[PAIR-METRICS] ${JSON.stringify(m)}`);
          Promise.resolve(this.setStoreValue && this.setStoreValue('pairing_metrics', m)).catch(() => {});
        } catch (_e) { /* optional */ }
      }, wait);
    } catch (_e) { /* optional */ }
  }

  async _warnIfMisattributedDriver() {
    let registry;
    try {
      registry = require('../pairing/UserMisattributionRegistry');
    } catch {
      return;
    }
    const { getManufacturer, getModelId } = require('../helpers/DeviceDataHelper');
    const mfr = getManufacturer(this) || this.getSetting?.('zb_manufacturer_name') || this.getStoreValue?.('manufacturerName');
    const pid = getModelId(this) || this.getSetting?.('zb_model_id') || this.getStoreValue?.('modelId');
    const driverId = this.driver?.id;
    if (!mfr || !driverId) {return;}
    // Couple-first: known pid -> only exact forbiddenDrivers for that couple.
    // Unknown pid -> placement helper (enricher-class bans), never invent target.
    const forbidden = pid
      ? registry.isForbiddenDriver(mfr, pid, driverId)
      : registry.isForbiddenPlacement(mfr, driverId);
    if (!forbidden) {
      // WHY(P2289): Peter #2203 OCR - pre-P2282 setUnavailable("expect soil_sensor")
      // persists across app updates until we explicitly clear MISATTR state.
      try {
        const reason = typeof this.getUnavailableReason === 'function'
          ? String(this.getUnavailableReason() || '')
          : '';
        if (/Wrong driver|expect\s+\w+_sensor|MISATTR/i.test(reason)) {
          await this.setAvailable?.();
          this.log(`[MISATTR] cleared stale unavailable for ${mfr}+${pid || '?'}`);
        }
      } catch { /* optional */ }
      try {
        const warn = typeof this.getWarning === 'function' ? String(this.getWarning() || '') : '';
        if (/Wrong driver|expect\s+\w+_sensor/i.test(warn)) {
          await this.unsetWarning?.();
        }
      } catch { /* optional */ }
      return;
    }
    const c = registry.lookup(mfr, pid);
    const target = c?.canonicalDriver || 'the correct driver';
    const msg = `Wrong driver (${driverId}). Remove device and re-add - expect ${target}.`;
    this.error(`[MISATTR] ${mfr}+${pid || '?'} -> ${msg}`);
    try {
      await this.setWarning?.(msg);
    } catch { /* optional */ }
    try {
      await this.setUnavailable?.(msg);
    } catch { /* optional */ }
  }

  // --- Intelligent Driver Hot-Swap API (Strategy 1-4) ---------------------

  /**
   * Add a capability at runtime via the IntelligentDriverHotSwap engine.
   * Safe: only adds standard Homey caps above confidence threshold.
   * Persisted in device store - survives restarts.
   *
   * @param {string} capabilityId
   * @param {number} confidence - 0.0 to 1.0 (default 1.0)
   * @param {object} [opts] - optional setCapabilityOptions
   */
  async hotSwapCapability(capabilityId, confidence = 1.0, opts = null) {
    if (this.hotSwap) {
      return this.hotSwap.hotSwapAddCapability(capabilityId, confidence, opts);
    }
    // Fallback: direct SDK3 call (no confidence guard)
    if (!this.hasCapability(capabilityId)) {
      return this.addCapability(capabilityId).catch(err =>
        this.log?.(`[HOT-SWAP] fallback addCapability(${capabilityId}) failed: ${err.message}`)
      );
    }
  }

  /**
   * Apply an alternative driver DP profile at runtime (Strategy 4).
   * Merges the target driver's dpMappings and capabilities into this device.
   *
   * @param {string} targetDriverId - e.g. 'soil_sensor', 'presence_sensor_radar'
   * @param {number} confidence - 0.0 to 1.0
   */
  async hotSwapProfile(targetDriverId, confidence = 0.9) {
    if (this.hotSwap) {
      return this.hotSwap.applyDriverProfile(targetDriverId, confidence);
    }
    this.log?.(`[HOT-SWAP] hotSwapProfile called but hotSwap not initialized - call after onNodeInit`);
  }

  /**
   * Get current hot-swap status for diagnostics / settings display.
   */
  getHotSwapStatus() {
    return this.hotSwap?.getStatus?.() || { unavailable: true };
  }

  async onNodeInit({ zclNode } = {}) {
    // P2770: init moment for the "changed" baseline guard (first value after init does not fire)
    try { require('../flow/TriggerGuards').markInit(this); } catch (_e) { /* non-critical */ }
    // Assert zclNode is valid
    if (zclNode) {
      assertZCLNode(zclNode);
      this.zclNode = zclNode;
    }
    this.log('TuyaZigbeeDevice initialized');

    // P2931: optional Tuya Zigbee protocol profile overlay (read-only, after native init)
    try { require('./TuyaZigbeeProfileOverlay').attach(this); } catch (_e) { /* optional */ }
    // P3213: optional metering wake/read if a meter stays silent after init (never at pairing, never throws)
    try { require('../helpers/MeterSilenceWatchdog').attach(this); } catch (_e) { /* optional */ }

    // P3039d / t524u: per-couple guard (exact mfr+pid), soft warning only, never throws
    try { require('../utils/CoupleGuard').guard(this); } catch (_e) { /* optional */ }

    // P203: runtime misattribution guard (Gmail diag f20dc4f0 - wall dimmer stuck on climate_sensor)
    await this._warnIfMisattributedDriver().catch(() => {});

    // P2218: soft-realign incomplete mfr/pid - heuristic only, never invent sacred lock
    try {
      const { realignIncompleteIdentity } = require('../helpers/UnknownCaseRealigner');
      realignIncompleteIdentity(this);
    } catch (_e) { /* optional */ }

    // P2222: fleet-wide Homey-gap compensations (battery normalize, IAS, bidir, unknowns)
    try {
      const { ensureDeviceCompensations } = require('../resilience/HomeyGapCompensator');
      ensureDeviceCompensations(this);
    } catch (_e) { /* optional */ }

    // [AC] P102: ensure I/O façade + single protocol pick (bases consume protocol + channels)
    await this._initDeviceIO(zclNode || this.zclNode);

    // Enable debug logging if needed
    this.enableDebug();

    // Print cluster information
    this.printNode();

    // [BOT] RUN INTELLIGENT DRIVER ADAPTATION
    await this.runIntelligentAdaptation().catch(err => this.error(`[INIT] [WARN] runIntelligentAdaptation failed:`, err?.message || err));

    // [BAT] SMART BATTERY & ENERGY DETECTION
    await this.initSmartManagers().catch(err => this.error(`[INIT] [WARN] initSmartManagers failed:`, err?.message || err));

    this.telemetryEstimator = DeviceTelemetryEstimator.attach(this);
    try { require('../metering/EstimatedMeteringFleet').installLater(this); } catch (_e) { /* P3593 estimated metering fallback, optional */ }
    if (typeof this.telemetryEstimator?.refresh === 'function') {
      await Promise.resolve(this.telemetryEstimator.refresh('tuya-node-init'))
        .catch(err => this.log(`[TELEMETRY] init refresh failed: ${err.message}`));
    }

    // [NET] v5.12.2: UNIVERSAL BRIDGE - connects ALL DPs/clusters to flow cards
    await this.initUniversalBridge().catch(err => this.error(`[INIT] [WARN] initUniversalBridge failed:`, err?.message || err));

    // [PART] P206: soft-attach proprietary protocol layers (optimizer / router / EF00 time)
    // Unified* bases often wire these themselves; bare lineages (lights/IR/DIY/TSC) need them here.
    try {
      const { bootstrapUniversalLayers } = require('../layers/UniversalLayerBootstrap');
      await bootstrapUniversalLayers(this, zclNode || this.zclNode);
    } catch (err) {
      this.log(`[LAYERS] [WARN] bootstrap skipped: ${err?.message || err}`);
    }

    // [BTN] v7.1.0: UNIVERSAL BUTTON ARCHITECTURE
    // Automatically attempts to initialize physical/virtual button layers for ALL devices.
    // The mixins are designed to degrade gracefully if the device lacks button capabilities.
    if (typeof this.initPhysicalButtonDetection === 'function') {
      await this.initPhysicalButtonDetection(zclNode).catch(err => this.log(`[BUTTON-INIT] [WARN] Physical error: ${err.message}`));
    }
    if (typeof this.initVirtualButtons === 'function') {
      await this.initVirtualButtons().catch(err => this.log(`[BUTTON-INIT] [WARN] Virtual error: ${err.message}`));
    }

    // [BTN] v9.0.410 (P92.114): UNIVERSAL button.N UI listeners
    // ~270 drivers declare button.N capabilities (pressable in the Homey UI)
    // but only 2 bases ever registered listeners - every UI press logged
    // "Missing Capability Listener: Button N" and did nothing. Register them
    // centrally: press -> toggle the matching gang when possible, else log.
    // Promise.resolve: sync overrides (or undefined return) must not throw "reading 'catch'".
    await Promise.resolve(this._registerButtonCapabilityListeners()).catch(err => this.log(`[BUTTON-INIT] [WARN] UI listeners error: ${err.message}`));

    // WHY(P2500 / T43287 Athom): fleet heal - sensor measure_*/meter_*/alarm_* must
    // stay getable (tiles + Insights). Runs after button charter so button.N can
    // keep getable:false while measure_battery stays true (P2499 Peter).
    try {
      const { healSensorCapabilityGetable } = require('../utils/HomeyCapabilityUx');
      await healSensorCapabilityGetable(this);
    } catch (_e) { /* soft */ }

    // WHY(P3570): re-apply Flow-renamed capability titles lost by a capability remove/add recycle
    // (P2555/P3361) or a driver hot swap. Idempotent: no write when the title is already right.
    // Zero cost (no require, no await) when no capability was ever renamed on this device.
    try {
      const titles = typeof this.getStoreValue === 'function' ? this.getStoreValue('p3570_cap_titles') : null;
      if (titles && typeof titles === 'object' && Object.keys(titles).length) {
        const { reapplyTitles } = require('../flow/CapabilityTitleCards');
        await reapplyTitles(this);
      }
    } catch (_e) { /* soft */ }
    // WHY(P3572): same for Flow-set decimals / units / Insights / tag options; zero cost when unused.
    try {
      const opts = typeof this.getStoreValue === 'function' ? this.getStoreValue('p3572_cap_opts') : null;
      if (opts && typeof opts === 'object' && Object.keys(opts).length) {
        const { reapplyOptions } = require('../flow/CapabilityOptionCards');
        await reapplyOptions(this);
      }
    } catch (_e) { /* soft */ }

    // WHY(P2506): Homey forbids measure_battery + alarm_battery - own tuya_battery_low.
    try {
      if (this.hasCapability?.('measure_battery')) {
        const SmartBatteryLowAlarm = require('../battery/SmartBatteryLowAlarm');
        await SmartBatteryLowAlarm.ensureCapability(this);
        const pct = this.getCapabilityValue('measure_battery');
        if (typeof pct === 'number') {
          await SmartBatteryLowAlarm.applyFromPercent(this, pct, { emitFlows: false });
        }
      }
    } catch (_e) { /* soft */ }

    // WHY(P2508): soft hint when this driver ships Homey Device Updates OEM images
    try {
      const { softAnnounceNativeOta } = require('../ota/HomeyDeviceUpdates');
      softAnnounceNativeOta(this);
    } catch (_e) { /* soft */ }

    // [GUARD] v5.13.0: UNIVERSAL TX/RX FALLBACK HANDLER
    this._setupRawFrameFallback();

    // P2321: quiet-mains avail poll (HomeSuite ZBMINIR2 idea - MIT reimpl)
    this._maybeStartQuietMainsAvailPoll();

    // v9.0.40: Defer heavy initialization to avoid blocking device startup
    // This improves device responsiveness during initialization
    // v10.6.0: jitter 1-11s - at boot with ~50 devices, the identical 1000ms
    // deferral fired all binds/queries in the same second (ZDO storm).
    safeSetTimeout(this, async () => {
      if (this._destroyed) {return;}
      try {
        // [AC] P102 Phase 2: magic / EF00 / IAS / MCU / reporting poll
        await this._runIoInterviewCompensation({
          pollFallback: true,
          mcu: true,
        }).catch(err => this.log(`[IO] [WARN] interview compensation: ${err?.message || err}`));

        // [LINK] v5.8.18: SCAN AND BIND UNKNOWN CLUSTERS
        await this.scanUnknownClusters().catch(err => this.error(`[INIT] [WARN] scanUnknownClusters failed:`, err?.message || err));

        // [ZB] v7.3: ENFORCE CLUSTER BINDINGS (ADVERTISEMENT MODE)
        await this.enforceClusterBindings().catch(err => this.error(`[INIT] [WARN] enforceClusterBindings failed:`, err?.message || err));

        // P2935: ZCL cluster layer (bound capture, bounded binds, reporting fallback, OTA observer)
        // AFTER native setup; per-device setting zcl_cluster_layer / app flag zcl_cluster_layer_disabled.
        try {
          await require('../zigbee/cluster/ClusterLayerAttach').attach(this, zclNode || this.zclNode);
        } catch (err) { this.log(`[ZCL-LAYER] skipped: ${err?.message || err}`); }

        // P-KB3: optional declarative profile layer (fill-only, never adds/removes caps). Kill: profile_engine / profile_engine_off.
        try {
          await require('../profile-engine/ProfileLayerAttach').attach(this, zclNode || this.zclNode);
        } catch (err) { this.log(`[PROFILE] skipped: ${err?.message || err}`); }

        // L3: Send query_all to wake up TS0601 devices (Enchant pattern)
        // WHY(P2665): HOBEIAN ZG-301Z has unused 0xEF00 - queryAll flooded Bastien mesh
        if ((this._protocolInfo?.isTuyaDP || this._protocolInfo?.protocol === 'HYBRID')
          && !shouldSkipIasOnlyEf00Tx(this)
          && !shouldSkipEf00Query(this)) {
          if (this.io?.queryAllDPs) {
            await this.io.queryAllDPs({ awake: true });
          } else if (this.tuyaEF00Manager?.queryAllDatapoints) {
            await this.tuyaEF00Manager.queryAllDatapoints({ awake: true });
          } else if (this.tuyaEF00Manager?.requestAllDPs) {
            await this.tuyaEF00Manager.requestAllDPs({ awake: true });
          }
        }

        // P102 Phase 4: exotic profile hooks (E00x read, IR subscribe) - opt-in via store/settings
        if (this.getStoreValue?.('io_exotic_hooks') || this.getSetting?.('io_exotic_hooks')) {
          await this.io?.subscribeIrBinder?.().catch(() => {});
          await this.io?.writeE00x?.('switchMode', this.getSetting?.('switch_mode_external') ?? undefined).catch(() => {});
        }
      } catch (err) {
        this.error('[DEFERRED-INIT] Error:', err?.message || err);
      }
    }, 1000 + Math.floor(Math.random() * 10000));

    // v9.0.40: Warm up capability map cache after full initialization
    CapabilityMapCache.warmup(this);
  }

  /**
   * Low-level control write: ZCL named -> raw numeric -> Tuya DP.
   * On UNSUPPORTED_CLUSTER, cascades without surfacing a Homey red banner
   * when a parallel protocol succeeds (CapabilityCommandRouter).
   */
  async writeCapabilitySmart(capability, value, opts = {}) {
    const { writeCapabilityWithFallbacks } = require('../zigbee/CapabilityCommandRouter');
    return writeCapabilityWithFallbacks(this, capability, value, {
      parallelDiscover: true,
      ...opts,
    });
  }

  /**
   * [GUARD] UNIVERSAL RAW FRAME HANDLER
   * Intercepts unhandled ZigBee frames before Homey SDK routing
   * v5.13.2: Standardized as onZigBeeMessage (uppercase B) for driver-level hooks
   */
  _setupRawFrameFallback() {
    if (!this.node) {
      this._diagLogger.warn('Cannot setup raw frame fallback: node not available');
      return;
    }

    // Check if handleFrame is already hijacked to prevent infinite loop
    if (this.node._rawFrameFallbackInjected) {
      this._diagLogger.verbose('Raw frame fallback already injected, skipping');
      return;
    }

    // L0: Exact-payload duplicate filtering. Never dedupe by a short prefix:
    // Tuya MCU devices often resend a full state map where only a later DP changed.
    if (!this._rawFrameDeduplicator) {
      this._rawFrameDeduplicator = new RawFrameDeduplicator({
        defaultWindowMs: 500,
        tuyaWindowMs: 750,
        maxCacheSize: 500,
      });
    }

    this._diagLogger.info('Setting up Universal Raw Frame Fallback v5.13.2');
    // WHY(P2284): register as chain tag - never blind-overwrite Physical 0xFD / IO EF00
    const { wrapHandleFrame } = require('../utils/BidirectionalButtonState');
    const self = this;
    const node = this.node;
    wrapHandleFrame(node, 'raw-l0-fallback', (args, next) => {
      const endpointId = args[0];
      const clusterId = args[1];
      const frame = args[2];
      const meta = args[3];

      try {
        const availMgr = self.homey.app && self.homey.app.availabilityManager;
        if (availMgr) {
          const devId = (typeof self.getData === 'function' && self.getData() && self.getData().id) || self.id;
          if (devId) { availMgr.markSeen(devId); }
        }
      } catch (_e) { /* non-critical */ }
      // P2934: time requests on any path + wake signs (overlay, throttled, never blocks)
      try { require('./TuyaZigbeeProfileOverlay').onFrame(self, clusterId, frame); } catch (_e) { /* optional */ }

      // WHY(P2284): never drop genOnOff / IAS / EF00 on L0 dedup - button 0xFD + SOS
      const keepAlways = clusterId === 6 || clusterId === 0x0006
        || clusterId === 0x0500 || clusterId === 0x0501
        || clusterId === 0xEF00 || clusterId === 61184;

      const duplicate = self._rawFrameDeduplicator.shouldSuppress(endpointId, clusterId, frame, meta);
      if (duplicate.suppress && !keepAlways) {
        self.trackIncomingReport();
        if (!self._rawFrameDuplicateCount) {self._rawFrameDuplicateCount = 0;}
        self._rawFrameDuplicateCount += 1;
        if (self._rawFrameDuplicateCount <= 5 || self._rawFrameDuplicateCount % 100 === 0) {
          self.log(`[L0] Suppressed exact duplicate raw frame #${self._rawFrameDuplicateCount}: EP${endpointId} cluster=0x${Number(clusterId).toString(16).padStart(4, '0')} age=${duplicate.age}ms`);
        }
        // WHY(P2284): never orphan Physical 0xFD / IO / BoundCluster - forward only
        return next(...args);
      }

      let handled = false;

      self._diagLogger.frameReceived({
        endpointId,
        clusterId,
        frame: frame?.data || frame,
        meta
      });

      if (typeof self.onZigBeeMessage === 'function') {
        try {
          if (self.onZigBeeMessage(endpointId, clusterId, frame, meta) === true) {
            handled = true;
          }
        } catch (e) {
          self._diagLogger.operationFailed('onZigBeeMessage handler', e, {
            endpointId,
            clusterId
          });
        }
      }

      if (!handled && typeof self.onZigbeeMessage === 'function') {
        try {
          if (self.onZigbeeMessage(endpointId, clusterId, frame, meta) === true) {
            handled = true;
          }
        } catch (e) {
          self._diagLogger.operationFailed('onZigbeeMessage handler (legacy)', e, {
            endpointId,
            clusterId
          });
        }
      }

      // WHY(P2661 / Bastien be119f76+52ef684a): Time(0x000A)/OTA(0x0019) chatter must NOT
      // inflate RX flood counters - diags looked like flood while 3ch was on Homey Virtual.
      const cidForRx = Number(clusterId);
      const quietRx = cidForRx === 0x000a || cidForRx === 0x0019 || cidForRx === 10 || cidForRx === 25;
      const rxResult = quietRx
        ? { exceeded: false, count: 0 }
        : self.trackIncomingReport();
      try {
        self.protocolRxTx?.noteRx?.(clusterId, { endpointId });
      } catch (_e) { /* soft */ }
      if (rxResult.exceeded && !keepAlways && clusterId !== 0x0500 && clusterId !== 0x0501) {
        if (!self._rxShedLogCount) {self._rxShedLogCount = 0;}
        self._rxShedLogCount++;
        if (self._rxShedLogCount <= 3 || self._rxShedLogCount % 60 === 0) {
          self.log(`[WARN] [RX-SHED] Flood protection: shedding frame (${rxResult.count}/min, cluster 0x${Number(clusterId).toString(16)})`);
        }
        // WHY(P2284): shed heavy L0 work only - still forward chain (buttons/EF00 siblings)
        try { self._softRxShedHomeyAlert(rxResult); } catch (_shedSoft) { /* soft */ }
        return next(...args);
      }

      // Driver handled: still continue chain so BoundCluster/0xFD siblings see frame
      if (handled) {
        return next(...args);
      }

      if (!self._unhandledFrameCount) {self._unhandledFrameCount = 0;}
      self._unhandledFrameCount++;
      // WHY(P2645 / Bastien 4d4e1684): Time (0x000A) + OTA (0x0019) chatter is normal -
      // do not spam diagnostic logs / user diags with L0 warnings.
      const cidNum = Number(clusterId);
      const quietCluster = cidNum === 0x000a || cidNum === 0x0019 || cidNum === 10 || cidNum === 25;
      if (!quietCluster && (self._unhandledFrameCount <= 5 || self._unhandledFrameCount % 100 === 0)) {
        self.log(`[L0] [WARN] Unhandled frame #${self._unhandledFrameCount}: EP${endpointId} cluster=0x${cidNum.toString(16).padStart(4, '0')} ${require('../zigbee/ZclFrameHeader').describeFrame(frame, cidNum)}`); // P3017 (#560)
      }
      return next(...args);
    });

    this.node._rawFrameFallbackInjected = true;
  }

  /**
   * WHY(P2401 / VicHY): radar flood calm even when driver.id is empty mid-update.
   * Soft Homey alert / radar log for RX flood shed stays adjacent to [RX-SHED] (P2284/P2389).
   * @returns {boolean}
   */
  _isRadarFloodCalmDevice() {
    let hasDistanceCap = false;
    try { hasDistanceCap = !!this.hasCapability?.('measure_luminance.distance'); } catch (_e) { /* soft */ }
    let mfr = '';
    try {
      mfr = this.getSetting?.('zb_manufacturer_name')
        || this.getStoreValue?.('zb_manufacturer_name')
        || this.getData?.()?.manufacturerName
        || '';
    } catch (_e2) { /* soft */ }
    return isRadarFloodContext({
      driverId: this.driver?.id || '',
      manufacturerName: mfr,
      hasDistanceCap,
      floodCalm: this._radarFloodCalm === true,
    });
  }

  _softRxShedHomeyAlert(rxResult) {
    // WHY(P2389): mmWave/presence radars firmware-spam ~200 msg/min (Z2M#14742).
    // App already coalesces DP distance/lux - Homey timeline alerts scare users for expected behaviour.
    // WHY(P2401): also suppress when mfr/distance cap known but driver.id lags (VicHY update timeline).
    const count = rxResult?.count || 0;
    if (!this._isRadarFloodCalmDevice()) {
      const lastAlert = this.getStoreValue?.('last_flood_alert_at') || 0;
      if (Date.now() - lastAlert > 86400000) {
        Promise.resolve(this.setStoreValue?.('last_flood_alert_at', Date.now())).catch(() => {});
        this.homey.notifications.createNotification({
          excerpt: `[WARN] ${this.getName()} is flooding the Zigbee network (${count} msg/min) - known Tuya firmware bug class. Reports are being rate-limited automatically.`
        }).catch(() => {});
      }
    } else if (this._rxShedLogCount === 1 || this._rxShedLogCount % 120 === 0) {
      this.log(`[RX-SHED][P2389/P2401] Radar firmware chatty (${count}/min) - coalescing telemetry; no Homey alert`);
    }
  }

  // ===============================================================================
  // v9.1.0: PAIRING RETRY & NETWORK REJOIN (Issue #1: Pairing Failures)
  // ===============================================================================

  /**
   * Handle device announce - triggered when device rejoins network
   * Provides reconnection logic for devices that drop off
   * v9.0.40: Enhanced with attribute reporting re-configuration
   */
  async onEndDeviceAnnounce() {
    this.log('[PAIRING] Device announce received - device rejoining network');

    try {
      const avail = this.homey?.app?.availabilityManager;
      if (avail && typeof avail.noteBootDump === 'function') {
        avail.noteBootDump(this);
      }
    } catch (_e) { /* optional */ }

    // P3040: a rejoin may follow a power cut - forget cached basic attrs so the magic packet really goes out
    try { this._initTxPacer?.resetForRejoin(); } catch (_e) { /* optional */ }

    // P2933: after a re-join / wake - bounded DP re-query (0x03) + time push via the overlay
    try { require('./TuyaZigbeeProfileOverlay').onRejoin(this).catch(() => {}); } catch (_e) { /* optional */ }
    try { require('../zigbee/cluster/ClusterLayerAttach').onWake(this); } catch (_e) { /* optional */ }

    // Reset rejoin counter on successful rejoin
    this._pairingRetryState.rejoinAttempts = 0;
    this._pairingRetryState.lastSuccess = Date.now();

    // v10.6.0: re-send the Tuya "magic packet" on rejoin - Tuya chips LOSE
    // their enchanted state after a power cut (documented cross-platform:
    // z2m configureMagicPacket must be re-applied when the device comes back,
    // otherwise it silently stops reporting). One-shot genBasic read,
    // best-effort, cheap.
    safeSetTimeout(this, async () => {
      if (this._destroyed) {return;}
      try {
        const basic = this.zclNode?.endpoints?.[1]?.clusters?.basic;
        if (basic && typeof basic.readAttributes === 'function') {
          await basic.readAttributes([
            'manufacturerName', 'zclVersion', 'appVersion',
            'modelId', 'powerSource', 0xfffe
          ]).then(() => this.log('[PAIRING] * Magic packet re-sent after announce')).catch(() => {});
        }
      } catch { /* best-effort */ }
    }, 500);

    // Re-bind clusters if needed
    if (this.zclNode) {
      await this.enforceClusterBindings().catch(err =>
        this.log(`[PAIRING] Re-bind after announce failed: ${err.message}`)
      );
    }

    // v9.0.40: Re-configure attribute reporting for battery devices
    // This ensures sensors continue to report after waking up
    if (this.zclNode?.endpoints) {
      try {
        await this._reconfigureAttributeReporting();
      } catch (err) {
        this.log(`[PAIRING] Attribute reporting re-configuration failed: ${err.message}`);
      }
    }

    // Trigger health status update
    if (this.safeApp?.healthMonitor) {
      this.safeApp.healthMonitor.recordCheckIn(this.getData().id);
    }

    // v9.0.40: Query all datapoints for Tuya DP devices after rejoin
    // WHY(P2461): noEf00Tx buttons (mrpevh8p) are HYBRID but have no 0xEF00 - skip blast
    // WHY(P2665): HOBEIAN ZG-301Z unused EF00 - skip queryAll (Bastien ~5k TX/node)
    let skipEf00Query = false;
    try {
      const profile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
      skipEf00Query = !!profile?.noEf00Tx || shouldSkipEf00Query(this);
    } catch (_e) { /* soft */ }
    if ((this._protocolInfo?.isTuyaDP || this._protocolInfo?.protocol === 'HYBRID')
      && !shouldSkipIasOnlyEf00Tx(this)
      && !skipEf00Query) {
      safeSetTimeout(this, async () => { if (this._destroyed) {return;} try {
          if (this.io?.queryAllDPs) {
            await this.io.queryAllDPs({ awake: true });
          } else if (this.tuyaEF00Manager?.queryAllDatapoints) {
            await this.tuyaEF00Manager.queryAllDatapoints({ awake: true });
          } else if (this.tuyaEF00Manager?.requestAllDPs) {
            await this.tuyaEF00Manager.requestAllDPs({ awake: true });
          }
          this.log('[PAIRING] Queried all datapoints after rejoin');
        } catch (err) {
          this.log(`[PAIRING] Query datapoints after rejoin failed: ${err.message}`);
        } }, 2000);
    }
  }

  /**
   * Re-configure attribute reporting after device rejoin
   * v9.0.40: Ensures sensors continue to report properly
   */
  async _reconfigureAttributeReporting() {
    if (!this.zclNode?.endpoints) {return;}

    // WHY(P2663): HOBEIAN / mesh-calm devices must not re-arm electrical or tight onOff
    // reporting on announce (Bastien 8x modules flooded mesh after tip 1.0.34).
    if (this._skipElectricalReporting || this._hobeianZg301z) {
      this.log('[PAIRING] P2663 skip attribute reconfigure (mesh calm / HOBEIAN)');
      return;
    }

    const reportingConfigs = [];

    // Temperature sensor
    if (this.hasCapability('measure_temperature')) {
      const ep = this.zclNode.endpoints[1];
      const cluster = ep?.clusters?.temperatureMeasurement || ep?.clusters?.msTemperatureMeasurement;
      if (cluster) {
        reportingConfigs.push({
          cluster: 'temperatureMeasurement',
          attributeName: 'measuredValue',
          minInterval: 60,
          maxInterval: 600,
          minChange: 10,
        });
      }
    }

    // Humidity sensor
    if (this.hasCapability('measure_humidity')) {
      const ep = this.zclNode.endpoints[1];
      const cluster = ep?.clusters?.relativeHumidity;
      if (cluster) {
        reportingConfigs.push({
          cluster: 'relativeHumidity',
          attributeName: 'measuredValue',
          minInterval: 60,
          maxInterval: 600,
          minChange: 10,
        });
      }
    }

    // Battery
    // WHY(P2461 / Peter #2230 diag 048cff91 + Z2M #8072): SH-SC07 / TS0041 family -
    // configuring batteryPercentageRemaining reporting drops the device hourly,
    // flashes LED, shortens battery life, and needs 2 presses (disco). Profile
    // skipBatteryReporting must skip this reconfigure path on announce/wake.
    if (this.hasCapability('measure_battery')) {
      let skipBattReport = false;
      try {
        const profile = typeof this.getDeviceProfile === 'function'
          ? this.getDeviceProfile()
          : this._deviceProfile || null;
        skipBattReport = !!profile?.skipBatteryReporting;
      } catch (_e) { /* soft */ }
      if (!skipBattReport) {
        const ep = this.zclNode.endpoints[1];
        const cluster = ep?.clusters?.powerConfiguration;
        if (cluster) {
          reportingConfigs.push({
            cluster: 'powerConfiguration',
            attributeName: 'batteryPercentageRemaining',
            minInterval: 300,
            maxInterval: 3600,
            minChange: 1,
          });
        }
      } else {
        this.log('[PAIRING] P2461 skip powerConfiguration reporting (profile.skipBatteryReporting / Z2M#8072)');
      }
    }

    // On/Off
    if (this.hasCapability('onoff')) {
      const ep = this.zclNode.endpoints[1];
      const cluster = ep?.clusters?.onOff;
      if (cluster) {
        // WHY(P2682 / Bastien f37e8a91): minInterval 0 -> 90ms onOff storms (count 241+)
        reportingConfigs.push({
          cluster: 'onOff',
          attributeName: 'onOff',
          minInterval: 1,
          maxInterval: 600,
          minChange: 1,
        });
      }
    }

    // Apply reporting configurations
    if (reportingConfigs.length > 0) {
      this.log(`[PAIRING] Re-configuring ${reportingConfigs.length} attribute reports`);
      for (const config of reportingConfigs) {
        try {
          const ep = this.zclNode.endpoints[1];
          const cluster = ep?.clusters?.[config.cluster];
          if (cluster?.configureReporting) {
            await cluster.configureReporting({
              attribute: config.attributeName,
              minimumReportInterval: config.minInterval,
              maximumReportInterval: config.maxInterval,
              reportableChange: config.minChange,
            });
            this.log(`[PAIRING] [OK] Re-configured ${config.cluster}.${config.attributeName}`);
          }
        } catch (err) {
          this.log(`[PAIRING] [WARN] Failed to re-configure ${config.cluster}: ${err.message}`);
        }
      }
    }
  }

  /**
   * Handle device offline event - proactive reconnection
   * Called when Zigbee layer detects device is unresponsive
   */
  async onDeviceOffline() {
    if (this._destroyed) {return;}

    const state = this._pairingRetryState;
    state.consecutiveFailures++;

    this.log(`[PAIRING] Device offline detected (failure #${state.consecutiveFailures})`);

    // Don't retry if we've exceeded max attempts
    if (state.consecutiveFailures > state.maxRetries) {
      this.error(`[PAIRING] Max reconnection attempts (${state.maxRetries}) exceeded`);
      await this._notifyPairingFailure();
      return;
    }

    // Calculate exponential backoff
    // v10.6.0: add ±25% jitter - without it, several offline devices retry
    // in perfect lockstep and congest the radio at the same instant.
    const backoffMs = Math.round(Math.min(
      state.backoffBaseMs * Math.pow(2, state.consecutiveFailures - 1),
      state.backoffMaxMs
    ) * (0.75 + Math.random() * 0.5));

    this.log(`[PAIRING] Scheduling reconnection attempt in ${backoffMs}ms`);

    safeSetTimeout(this, async () => {
      if (this._destroyed) {return;}
      await this._attemptReconnection();
    }, backoffMs);
  }

  /**
   * Attempt to reconnect to device
   */
  async _attemptReconnection() {
    if (this._destroyed) {return;}

    const state = this._pairingRetryState;
    state.lastAttempt = Date.now();

    this.log(`[PAIRING] Attempting reconnection (attempt ${state.consecutiveFailures}/${state.maxRetries})`);

    try {
      // Strategy 1: Try to ping device via ZCL
      if (this.zclNode?.endpoints?.[1]) {
        const endpoint = this.zclNode.endpoints[1];
        if (endpoint.clusters?.genBasic) {
          await endpoint.clusters.genBasic.readAttributes(['zclVersion']);
          this.log('[PAIRING] Device responded to ZCL ping');
          state.consecutiveFailures = 0;
          state.lastSuccess = Date.now();
          return;
        }
      }

      // Strategy 2: Request network rejoin
      state.rejoinAttempts++;
      if (state.rejoinAttempts <= state.maxRejoinAttempts) {
        this.log(`[PAIRING] Requesting network rejoin (${state.rejoinAttempts}/${state.maxRejoinAttempts})`);
        // The SDK handles rejoin internally, we just need to wait
        await new Promise(resolve => safeSetTimeout(this, resolve, 5000));
      }

    } catch (err) {
      this.log(`[PAIRING] Reconnection attempt failed: ${err.message}`);
      state.consecutiveFailures++;

      // Schedule next attempt if not exceeded
      if (state.consecutiveFailures <= state.maxRetries) {
        const backoffMs = Math.min(
          state.backoffBaseMs * Math.pow(2, state.consecutiveFailures - 1),
          state.backoffMaxMs
        );
        safeSetTimeout(this, () => { if (this._destroyed) {return;} this._attemptReconnection(); }, backoffMs);
      } else {
        await this._notifyPairingFailure();
      }
    }
  }

  /**
   * Notify user about persistent pairing failure
   */
  async _notifyPairingFailure() {
    try {
      if (this.safeApp) {
        // P3037b: startup grace + one notice per device per 24 h (forum 157537 Device Watchdog practice)
        const gate = shouldSendReconnectNotice({ lastNoticeAt: this.getStoreValue?.('last_reconnect_fail_notice_at') || 0 });
        if (!gate.send) {
          this.log(`[PAIRING] reconnect-failure notice skipped (${gate.reason})`);
          return;
        }
        Promise.resolve(this.setStoreValue?.('last_reconnect_fail_notice_at', Date.now())).catch(() => {});
        await this.homey.notifications.createNotification({
          excerpt: `[${this.getName()}] Device disconnected and could not reconnect. Please check battery or re-pair.`
        });
      }
    } catch (e) { /* notification failed, non-critical */ }
  }

  /**
   * Record successful communication - resets failure counters
   */
  _recordPairingSuccess() {
    this._pairingRetryState.consecutiveFailures = 0;
    this._pairingRetryState.rejoinAttempts = 0;
    this._pairingRetryState.lastSuccess = Date.now();
  }

  /**
   * [BOT] INTELLIGENT DRIVER ADAPTATION
   * Détecte automatiquement si le driver est correct et s'adapte
   */
  async runIntelligentAdaptation(opts = {}) {
    const force = Boolean(opts && opts.force);
    // Vérifier si l'adaptation est activée (par défaut: OUI)
    const enableSmartAdaptation = this.getSetting('enable_smart_adaptation');
    if (enableSmartAdaptation === false) {
      this.log('>> [SMART ADAPT] Disabled by user setting');
      return;
    }

    // WHY(P3690): in default diagnostic_only mode, re-running SmartDriverAdaptation +
    // ProbabilisticDeviceDetector + setSettings on every routine reboot burns ~270ms+
    // synchronous CPU and +25MB heap per restart and amplifies CPU Warning Limit crashes.
    const adaptMode = this.getSetting('smart_adapt_mode') || 'diagnostic_only';
    if (!force && adaptMode === 'diagnostic_only' && this.getSetting('smart_adaptation_date')) {
      this.log('>> [SMART ADAPT] Skipped on reboot (diagnostic_only already ran) - P3690');
      return;
    }

    // P2502 complementary (Peter 375def7f @ 9.0.895): SMART ADAPT storm under heap
    // pressure amplifies MaxListeners/OOM - defer until BootBudget allows heavy work.
    try {
      const BootBudget = require('../performance/BootBudget');
      if (BootBudget.isHeapCritical() || !BootBudget.shouldStartHeavyFeatures()) {
        this.log(`>> [SMART ADAPT] Deferred (heap ${BootBudget.heapUsedMb()}MB) - P2502`);
        return;
      }
    } catch (_e) { /* BootBudget optional in unit tests */ }

    this.log('[BOT] [SMART ADAPT] Starting intelligent driver adaptation...');

    try {
      // Attendre que le ZCL node soit prêt
      await this.waitForZclNode();

      // Créer l'instance d'adaptation avec base de données intelligente
      const identificationDatabase = this.safeApp?.identificationDatabase || null;
      const SmartDriverAdaptation = require('../managers/SmartDriverAdaptation');
      this.smartAdaptation = new SmartDriverAdaptation(this, identificationDatabase);

      // Exécuter l'analyse et l'adaptation
      const adaptResult = await this.smartAdaptation.analyzeAndAdapt();

      // Sauvegarder le résultat
      this.smartAdaptationResult = adaptResult;

      // Générer le rapport
      const adaptReport = this.smartAdaptation.generateReport(adaptResult);
      this.log(adaptReport);

      // Vérifier si une migration de driver est recommandée
      // WHY(P3690): skip heavy ProbabilisticDeviceDetector scan when SmartDriverAdaptation
      // already skipped migration (protected driver / no recommendation) or diagnostic_only
      // confirmed no adaptation is needed.
      const skipMigration = !force && (
        Boolean(adaptResult.skipped)
        || (adaptMode === 'diagnostic_only' && adaptResult.comparison && !adaptResult.comparison.needsAdaptation)
      );
      if (adaptResult.success && adaptResult.deviceInfo && !skipMigration) {
        await this.checkDriverMigration(adaptResult);
      }

      // Sauvegarder le rapport dans les settings
      try {
        await this.setSettings({
          smart_adaptation_report: adaptReport,
          smart_adaptation_date: new Date().toISOString(),
          smart_adaptation_success: adaptResult.success
        });
      } catch (err) {
        // Ignore si settings non disponibles
        this.log('[WARN]  [SMART ADAPT] Could not save report to settings');
      }

      this.log('[OK] [SMART ADAPT] Intelligent adaptation complete');

    } catch (err) {
      this.error('[ERR] [SMART ADAPT] Failed:', err.message);
      this.error('   Stack:', err.stack);
    }
  }

  /**
   * Vérifie si une migration de driver est nécessaire
   */
  async checkDriverMigration(adaptResult) {
    try {
      this.log('[SCAN] [MIGRATION] Checking if driver migration is needed...');

      // Créer le manager de migration avec base de données intelligente
      const identificationDatabase = this.safeApp?.identificationDatabase || null;
      const DriverMigrationManager = require('../managers/DriverMigrationManager');
      const migrationManager = new DriverMigrationManager(this.homey, identificationDatabase);

      // Déterminer le meilleur driver
      const bestDriver = migrationManager.determineBestDriver(
        adaptResult.deviceInfo,
        adaptResult.clusterAnalysis || {}
      );

      // Vérifier si migration nécessaire
      const needsMigration = migrationManager.needsMigration(
        this.driver.id,
        bestDriver.driverId,
        bestDriver.confidence
      );

      // Générer le rapport
      const migrationReport = migrationManager.generateMigrationReport(
        this.driver.id,
        bestDriver,
        needsMigration
      );

      this.log(migrationReport);

      // Si migration nécessaire, créer une notification
      if (needsMigration) {
        this.log('[WARN]  [MIGRATION] Driver migration RECOMMENDED!');
        await migrationManager.createMigrationNotification(this, bestDriver);

        // Sauvegarder dans settings
        try {
          await this.setSettings({
            recommended_driver: bestDriver.driverId,
            migration_confidence: bestDriver.confidence,
            migration_reasons: bestDriver.reason.join('; ')
          });
        } catch (err) {
          // Ignore
        }
      } else {
        this.log('[OK] [MIGRATION] Driver is CORRECT - No migration needed');
      }

    } catch (err) {
      this.error('[ERR] [MIGRATION] Failed to check migration:', err.message);
    }
  }

  /**
   * [LINK] v5.8.18: Scan and bind unknown/manufacturer-specific clusters
   * P102: prefers this.io.scanUnknownClusters when façade is installed.
   */
  async scanUnknownClusters() {
    try {
      await this.waitForZclNode(5000);
      if (this.io?.scanUnknownClusters) {
        const bound = await this.io.scanUnknownClusters(this.zclNode);
        if (bound.length > 0) {
          this.log(`[LINK] [UNKNOWN] Bound ${bound.length} dynamic clusters:`, bound.map(b => `0x${b.cid.toString(16)}`).join(', '));
        }
        return bound;
      }
      const UnknownClusterHandler = require('../clusters/UnknownClusterHandler');
      const bound = UnknownClusterHandler.scanAndBind(this.zclNode, this);
      if (bound.length > 0) {
        this.log(`[LINK] [UNKNOWN] Bound ${bound.length} dynamic clusters:`, bound.map(b => `0x${b.cid.toString(16)}`).join(', '));
      }
      this.unknownClustersBound = bound;
    } catch (err) {
      this.log(`[WARN] [UNKNOWN] Scan error: ${err.message}`);
    }
  }

  /**
   * [ZB] v7.3: ENFORCE CLUSTER BINDINGS (ADVERTISEMENT MODE)
   * Tuya devices often refuse to push updates (UDP-like advertisement) 
   * unless they are explicitly bound.
   */
  async enforceClusterBindings() {
    try {
      await this.waitForZclNode(5000);
      if (!this.zclNode?.endpoints) {return;}
      // WHY(P3677 / #767): sleepy battery end-devices are asleep on app restarts/auto-updates;
      // ZDO bind() on every non-firstInit boot guarantees TX errors and drains coin cells.
      try {
        const { isSleepyBattery } = require('../zigbee/sleepyBattery');
        if (isSleepyBattery(this) && typeof this.isFirstInit === 'function' && !this.isFirstInit()) {
          this.log('[LINK] [BIND] P3677 skip enforceClusterBindings on sleepy battery non-firstInit');
          return;
        }
      } catch (_e) { /* soft */ }

      const TARGET_CLUSTERS = [
        0xEF00, 'tuya', 'manuSpecificTuya', // Tuya DP
        0x0500, 'iasZone',                  // Sensors
        0x0006, 'onOff', 'genOnOff',        // Switches
        0x0008, 'levelControl',             // Dimmers
        0x0B04, 'haElectricalMeasurement',  // Energy
        0x0702, 'seMetering'                // Energy
      ];

      for (const [epId, endpoint] of Object.entries(this.zclNode.endpoints)) {
        if (!endpoint?.clusters) {continue;}
        
        for (const [clusterName, cluster] of Object.entries(endpoint.clusters)) {
          if (typeof cluster.bind === 'function') {
            const isTarget = TARGET_CLUSTERS.some(t => 
              t === clusterName || 
              (typeof t === 'string' && clusterName.toLowerCase() === t.toLowerCase()) || 
              t === cluster.ID
            );
            
            if (isTarget) {
              await cluster.bind().then(() => {
                this.log(`[LINK] [BIND] Successfully enforced bind on EP${epId} Cluster ${clusterName}`);
              }).catch(err => {
                this.log(`[WARN] [BIND] Failed bind on EP${epId} Cluster ${clusterName}: ${err?.message}`);
              });
            }
          }
        }
      }
    } catch (err) {
      this.log(`[WARN] [BIND] Enforce Cluster Bindings failed: ${err?.message}`);
    }
  }

  /**
   * Get emitter for a dynamically bound cluster
   */
  getClusterEmitter(clusterId) {
    const UnknownClusterHandler = require('../clusters/UnknownClusterHandler');
    return UnknownClusterHandler.getEmitter(clusterId);
  }

  /**
   * Attend que le ZCL node soit prêt
   */
  async waitForZclNode(maxWaitMs = 10000) {
    const startTime = Date.now();

    while (!this.zclNode && Date.now() - startTime < maxWaitMs) {
      await new Promise(resolve => safeSetTimeout(this, resolve, 500));
    }

    if (!this.zclNode) {
      throw new Error(`ZCL Node not ready after ${maxWaitMs}ms`);
    }

    return this.zclNode;
  }

  /**
   * [PKG] OTA UPDATE HANDLER (Maintenance Action UI)
   */
  async onMaintenanceAction(action) {
    if (action && action.id === 'ota_check') {
      return await this._checkOtaRoutine();
    }
    // Fallback for SDK3 signature changes
    if (typeof action === 'string' && action === 'ota_check') {
      return await this._checkOtaRoutine();
    }
    // v10.9.0: TUYA REVIVE - one-tap recovery for unresponsive devices
    // Re-bind + re-configure reporting (e.g. after the Homey 13.5.0 EmberZNet 9.1 NCP update).
    if ((action && action.id === 'zigbee_rebind') || action === 'zigbee_rebind') {
      const r = this._zbResilience || new (require('../reliability/ZigbeeResilience').ZigbeeResilience)(this);
      return await r.rebind('maintenance');
    }
    if ((action && action.id === 'tuya_revive') || action === 'tuya_revive') {
      return await this._tuyaReviveRoutine();
    }
    // v10.13.0 (P92.78): ENIGMA REPORT - opt-in, user-triggered only.
    // Generates a ready-to-paste GitHub issue for unknown/unsupported
    // device data. NO automatic telemetry: nothing ever leaves the device
    // unless the USER explicitly runs this action and pastes the report.
    if ((action && action.id === 'generate_issue_report') || action === 'generate_issue_report') {
      return await this._generateIssueReport();
    }
  }

  /**
   * v10.13.0 (P92.78): compile everything a maintainer needs to support an
   * unknown/misbehaving device - interview data + unknown DP summary -
   * into a ready-to-paste GitHub issue markdown. Opt-in by design.
   */
  async _generateIssueReport() {
    const mfr = this.getSetting?.('zb_manufacturer_name') || 'unknown';
    const mdl = this.getSetting?.('zb_model_id') || 'unknown';
    const driverId = this.driver?.id || 'unknown';
    const appVersion = this.homey.app?.manifest?.version || '?';

    // Unknown DPs collected by UnknownDPLogger from the store
    const unknownDps = [];
    try {
      const keys = this.getStoreKeys?.() || [];
      for (const k of keys) {
        if (!k.startsWith('_unknown_dp_')) {continue;}
        const e = this.getStoreValue?.(k);
        if (e) {unknownDps.push(`| DP${k.slice(12)} | ${e.t || '?'} | ${JSON.stringify(e.v)} | ${e.c || 1}x |`);}
      }
    } catch { /* store keys unavailable */ }

    // Interview data from zclNode (best-effort)
    let interview = '(available in Homey Developer Tools -> Zigbee -> device interview)';
    try {
      const eps = this.zclNode?.endpoints || {};
      const lines = [];
      for (const [epId, ep] of Object.entries(eps)) {
        const clusters = Object.keys(ep.clusters || {}).join(', ');
        lines.push(`EP${epId}: clusters [${clusters}]`);
      }
      if (lines.length) {interview = lines.join('\n');}
    } catch { /* no node */ }

    const md = [
      `## Device Support Request (auto-generated, user-triggered)`,
      ``,
      `**manufacturerName**: \`${mfr}\``,
      `**modelId**: \`${mdl}\``,
      `**Paired with driver**: \`${driverId}\` (app v${appVersion})`,
      ``,
      `### Endpoints / clusters`,
      '```',
      interview,
      '```',
      ``,
      unknownDps.length
        ? `### Unknown DPs observed\n| DP | Type | Last value | Count |\n|---|---|---|---|\n${unknownDps.join('\n')}`
        : `### Unknown DPs observed\n(none recorded)`,
      ``,
      `### What doesn't work`,
      `(describe here)`,
      ``,
      `### Diagnostics`,
      `(optional: Homey app diagnostics report ID)`
    ].join('\n');

    await Promise.resolve(this.setStoreValue?.('last_issue_report_md', md)).catch(() => {});
    this.log('[ENIGMA] [LIST] Rapport GitHub prêt à copier (store: last_issue_report_md)');
    this.log('\n' + md);

    // v10.15.0 (P92.83): OPTIONAL proxy channel - only when the USER has
    // explicitly configured `issue_report_endpoint` in the app settings
    // (default: empty = zero network egress, local-only as before).
    const endpoint = this.homey.app?.homey?.settings?.get?.('issue_report_endpoint')
      || this.homey.settings?.get?.('issue_report_endpoint');
    let posted = null;
    if (endpoint && /^https:\/\/[\w.-]+\.workers\.dev\/?$/.test(endpoint)) {
      try {
        const https = require('https');
        const body = JSON.stringify({
          mfr, model: mdl, driver: driverId,
          appVersion,
          logs: unknownDps.slice(0, 10)
        });
        const breaker = getEnigmaReportBreaker();
        if (!breaker.isAvailable) {
          this.log('[ENIGMA] proxy skip - circuit breaker open');
        } else {
          posted = await breaker.exec(() => new Promise((resolve) => {
            const url = new URL(endpoint.replace(/\/$/, '') + '/report');
            const MAX_RESPONSE = 65536;
            const req = https.request(url, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
              timeout: 10000
            }, (res) => {
              let data = '';
              let received = 0;
              res.on('data', (c) => {
                received += c.length;
                if (received <= MAX_RESPONSE) {data += c;}
              });
              res.on('end', () => {
                try { resolve(JSON.parse(data)); } catch { resolve(null); }
              });
            });
            req.on('error', () => resolve(null));
            req.on('timeout', () => { req.destroy(); resolve(null); });
            req.write(body);
            req.end();
          }));
        }
        if (posted?.ok) {
          this.log(`[ENIGMA] [OUT] Rapport envoyé via proxy -> issue #${posted.issue}`);
        }
      } catch (err) {
        this.log(`[ENIGMA] envoi proxy impossible (${err.message}) - rapport local conservé`);
      }
    }

    await this.homey.notifications.createNotification({
      excerpt: posted?.ok
        ? `${this.getName()}: rapport envoyé automatiquement (issue #${posted.issue}).`
        : `${this.getName()}: rapport de support généré - copiez-le depuis les logs de l'app (section [ENIGMA]) et collez-le dans une issue GitHub dlnraja/com.tuya.zigbee.`
    }).catch(() => {});
    return { success: true, report: md, posted: posted?.ok ? posted.issue : null };
  }

  /**
   * v10.9.0: Tuya Revive - full recovery sequence for devices that stopped
   * responding: magic packet (re-enchant after power loss), cluster re-bind,
   * DP re-query, scene-mode re-apply, battery read. Each step best-effort.
   */
  async _tuyaReviveRoutine() {
    this.log('[FIX] [REVIVE] Tuya Revive initiated from Device View');
    const steps = [];
    const run = async (name, fn) => {
      try {
        await fn();
        steps.push(`[OK] ${name}`);
        this.log(`[REVIVE] [OK] ${name}`);
      } catch (err) {
        steps.push(`[WARN] ${name}: ${err.message}`);
        this.log(`[REVIVE] [WARN] ${name}: ${err.message}`);
      }
    };

    await run('Magic packet (re-enchant)', async () => {
      const basic = this.zclNode?.endpoints?.[1]?.clusters?.basic;
      if (!basic?.readAttributes) {throw new Error('no basic cluster');}
      await basic.readAttributes(['manufacturerName', 'zclVersion', 'appVersion', 'modelId', 'powerSource', 0xfffe]);
    });
    await run('Cluster re-bind', async () => {
      await this.enforceClusterBindings();
    });
    await run('DP re-query', async () => {
      if ((this._protocolInfo?.isTuyaDP || this._protocolInfo?.protocol === 'HYBRID')
        && !shouldSkipIasOnlyEf00Tx(this)
        && !shouldSkipEf00Query(this)) {
        if (this.io?.queryAllDPs) {
          await this.io.queryAllDPs({ awake: true });
        } else if (this.tuyaEF00Manager?.queryAllDatapoints) {
          await this.tuyaEF00Manager.queryAllDatapoints({ awake: true });
        } else if (this.tuyaEF00Manager?.requestAllDPs) {
          await this.tuyaEF00Manager.requestAllDPs({ awake: true });
        }
      }
    });
    await run('Scene mode re-apply', async () => {
      if (typeof this._universalSceneModeSwitch === 'function') {
        await this._universalSceneModeSwitch();
      }
    });
    await run('Battery read', async () => {
      // WHY(P2665): mains HOBEIAN - skip genPowerCfg read storm
      if (shouldSkipEf00Query(this) || this._hobeianZg301z || this.mainsPowered) {
        this.log('[REVIVE] skip battery read (mains / mesh-calm)');
        return;
      }
      const power = this.zclNode?.endpoints?.[1]?.clusters?.genPowerCfg || this.zclNode?.endpoints?.[1]?.clusters?.powerConfiguration;
      if (power?.readAttributes) {
        const attrs = await power.readAttributes(['batteryPercentageRemaining', 'batteryVoltage']).catch(() => null);
        if (attrs) {this.log('[REVIVE] battery attrs:', JSON.stringify(attrs));}
      }
    });

    const succeeded = steps.filter(s => s.startsWith('[OK]')).length;
    const summary = `Tuya Revive: ${succeeded}/5 steps OK`;
    this.log(`[FIX] [REVIVE] ${summary} - ${steps.join(' | ')}`);
    await this.homey.notifications.createNotification({
      excerpt: `${this.getName()}: ${summary}`
    }).catch(() => {});
    return { success: succeeded > 0, steps };
  }

  async _checkOtaRoutine() {
    // WHY(P2357/P2359): Homey Device Updates installs native Zigbee OTA from
    // firmwareUpdates / assets/firmware. Prefer Homey UI over external flash.
    this.log('[GUARD] [OTA] Device Updates / maintenance check from Device View');
    let HDU = null;
    try { HDU = require('../ota/HomeyDeviceUpdates'); } catch { /* optional */ }
    try {
      const platform = HDU?.isDeviceUpdatesPlatformReady?.(this.homey);
      const hasNative = HDU?.driverHasNativeFirmwareUpdates?.(this) === true;
      const update = await (this.safeApp?.getOTAManager?.() || this.safeApp?.otaManager)?.checkUpdate(this);
      const available = !!(update && update.available);
      const payload = {
        available,
        newVersion: update?.newVersion,
        platform,
        hasNativeImages: hasNative,
      };
      const excerpt = HDU?.notificationExcerpt?.(this.getName(), payload)
        || (available
          ? `[${this.getName()}] Firmware v${update.newVersion} - open Homey -> Settings -> Device Updates.`
          : `${this.getName()} is on the latest firmware known to this app.`);
      await this.homey.notifications.createNotification({ excerpt }).catch(() => {});
      return HDU?.userGuidance?.(payload)
        || (available
          ? `Firmware v${update.newVersion} available via Homey Device Updates.`
          : 'Device is on the latest firmware known to this app.');
    } catch (err) {
      this.error('[OTA] Maintenance failed:', err.message);
      return `Error checking OTA: ${err.message}`;
    }
  }


  /**
   * Force une nouvelle adaptation (appelable manuellement)
   */
  async forceSmartAdaptation() {
    this.log('[SYNC] [SMART ADAPT] Forcing re-adaptation...');
    return await this.runIntelligentAdaptation({ force: true });
  }

  /**
   * Retourne le résultat de l'adaptation
   */
  getSmartAdaptationResult() {
    return this.smartAdaptationResult || null;
  }

  /**
   * [BAT][PWR] SMART BATTERY & ENERGY MANAGERS
   * Auto-detect and manage battery/energy capabilities
   */
  async initSmartManagers() {
    try {
      // Initialize Smart Battery Manager
      const SmartBatteryManager = require('../managers/SmartBatteryManager');
      this.smartBattery = new SmartBatteryManager(this);
      await this.smartBattery.init();

      // Initialize Smart Energy Manager
      const SmartEnergyManager = require('../managers/SmartEnergyManager');
      this.smartEnergy = new SmartEnergyManager(this);
      await this.smartEnergy.init();

      // v7.3: Smart Doorlock Handler
      const SmartDoorlockHandler = require('../dynamic/SmartDoorlockHandler');
      this.smartDoorlock = new SmartDoorlockHandler(this);

      // v7.3: Smart Biorhythm (Philips Sunlight) Handler
      const SmartBiorhythmHandler = require('../dynamic/SmartBiorhythmHandler');
      this.smartBiorhythm = new SmartBiorhythmHandler(this);
      await this.smartBiorhythm.init();

      // v7.3: Universal Smart Features Handler
      const UniversalSmartFeaturesHandler = require('../dynamic/UniversalSmartFeaturesHandler');
      this.smartFeatures = new UniversalSmartFeaturesHandler(this);
      await this.smartFeatures.init();

      this.log('[OK] [SMART] Battery, Energy, Doorlock, Biorhythm & Features managers initialized');
    } catch (err) {
      this.log(`[WARN] [SMART] Manager init error: ${err.message}`);
    }
  }

  async initUniversalBridge() {
    try {
      const TuyaUniversalBridge = require('../TuyaUniversalBridge');
      this._universalBridge = new TuyaUniversalBridge(this);
      await this._universalBridge.init();
      this.log('[BRIDGE] Universal bridge initialized');
    } catch (e) {
      this.log(`[BRIDGE] Init error: ${  e.message}`);
    }
  }

  /**
   * Handle Tuya DP for battery/energy (call from DP handlers)
   */
  async handleSmartDP(dpId, value) {
    let handled = false;
    
    if (this.smartBattery) {
      handled = await this.smartBattery.handleDP(dpId, value) || handled;
    }
    
    if (this.smartEnergy) {
      handled = await this.smartEnergy.handleDP(dpId, value) || handled;
    }

    if (this.smartDoorlock) {
      handled = await this.smartDoorlock.handleDP(dpId, value) || handled;
    }

    if (this.smartBiorhythm) {
      handled = await this.smartBiorhythm.handleDP(dpId, value) || handled;
    }

    if (this.smartFeatures) {
      handled = await this.smartFeatures.handleDP(dpId, value, typeof value) || handled;
    }

    // P2218: unknown / imprecise DP - soft realign (log + store), never guess TX
    if (!handled) {
      try {
        const { realignUnknownDp } = require('../helpers/UnknownCaseRealigner');
        realignUnknownDp(this, dpId, value, typeof value);
      } catch (_e) { /* optional enrichment helper */ }
    }
    
    return handled;
  }

  /**
   * P3065: Homey SimpleClass has log() and error() but no warn(). A few shared paths
   * (DP pool full, universal-init fallbacks, virtual buttons) call this.warn(); without this
   * they threw "this.warn is not a function" as unhandled rejections on every such frame.
   */
  warn(...args) {
    try { this.log('[WARN]', ...args); } catch (_e) { /* soft */ }
  }

  /**
   * onDeleted is called when the user deleted the device
   */
  async onDeleted() {
    this.log('TuyaZigbeeDevice has been deleted');
    // v9.1.2: Set _destroyed EARLY to prevent async callbacks from
    // attempting to use the device during teardown (race condition fix)
    this._destroyed = true;
    try { require('../utils/data-collector').stopDeviceCollection(this); } catch (_e) { /* soft */ } // P2960
    try { require('./TuyaZigbeeProfileOverlay').detach(this); } catch (_e) { /* optional */ }
    try { require('../zigbee/cluster/ClusterLayerAttach').detach(this); } catch (_e) { /* optional */ }
    try { require('../zigbee/UnknownLifecycle').releaseDevice(this, { deleted: true }); } catch (_e) { /* soft */ } // P3020
    try { require('../profile-engine/ProfileLayerAttach').detach(this); } catch (_e) { /* optional */ }
    try { require('../metering/EstimatedMeteringFleet').uninstall(this); } catch (_e) { /* P3593 */ }
    (this.telemetryEstimator || this.__deviceTelemetryEstimator)?.destroy?.(); // P2915: record() attaches without setting telemetryEstimator
    try { this.smartEnergy?.destroy?.(); } catch (_e) { /* noop */ }
    try { this._eventDedup?.destroy?.(); } catch (_e) { /* noop */ }
    this._eventDedup = null;
    // v9.0.40: Release capability map cache on device deletion
    CapabilityMapCache.invalidate(this);
    await this._destroyDevice();
    // P3065: safety net, clears intervals/timeouts still held by the device or its owned managers
    try { require('../utils/OwnedTimerSweep').sweepOwnedTimers(this, { deferred: true }); } catch (_e) { /* soft */ }
    // v9.0.349: Call parent onDeleted so ZigBeeDevice removes node/zclNode
    // listeners - otherwise late frames hit a disposed device and Homey core
    // crashes with "Cannot read properties of null (reading '_onDeleted')"
    if (super.onDeleted) {
      await super.onDeleted();
    }
  }

  /**
   * onUninit is called when the device is being uninitialized
   */
  async onUninit() {
    this.log('TuyaZigbeeDevice has been uninitialized');
    this._destroyed = true;
    try { require('../utils/data-collector').stopDeviceCollection(this); } catch (_e) { /* soft */ } // P2960
    try { require('./TuyaZigbeeProfileOverlay').detach(this); } catch (_e) { /* optional */ }
    try { require('../zigbee/cluster/ClusterLayerAttach').detach(this); } catch (_e) { /* optional */ }
    try { require('../zigbee/UnknownLifecycle').releaseDevice(this, { deleted: false }); } catch (_e) { /* soft */ } // P3020
    try { require('../profile-engine/ProfileLayerAttach').detach(this); } catch (_e) { /* optional */ }
    // P2914: app restart/update goes through onUninit, not onDeleted; release the shared resilience
    // registry entry here too so the module-level ticker never holds a dead device.
    try { if (this._zbResilience) { require('../reliability/ZigbeeResilience').detach(this._zbResilience); this._zbResilience = null; } } catch (_e) { /* soft */ }
    try { require('../metering/EstimatedMeteringFleet').uninstall(this); } catch (_e) { /* P3593 */ }
    (this.telemetryEstimator || this.__deviceTelemetryEstimator)?.destroy?.(); // P2915: record() attaches without setting telemetryEstimator
    try { this.smartEnergy?.destroy?.(); } catch (_e) { /* noop */ }
    try { this._eventDedup?.destroy?.(); } catch (_e) { /* noop */ }
    this._eventDedup = null;
    CapabilityMapCache.invalidate(this);
    // App restart/update uses onUninit, not onDeleted - timers and frame
    // hooks must tear down here or plugs stay stuck unavailable.
    await this._destroyDevice();
    // P3065: safety net, clears intervals/timeouts still held by the device or its owned managers
    try { require('../utils/OwnedTimerSweep').sweepOwnedTimers(this, { deferred: true }); } catch (_e) { /* soft */ }
    if (this._appCommandTimeout) {
      clearTimeout(this._appCommandTimeout);
    }
    if (this._deviceTimeout) {
      clearTimeout(this._deviceTimeout);
    }
    if (this._timeSyncInterval) {
      this.homey.clearInterval(this._timeSyncInterval);
    }
    if (this._frameDedupCache) {
      this._frameDedupCache.clear();
      this._frameDedupCache = null;
    }
    if (super.onUninit) {
      await super.onUninit();
    }
  }

  /**
   * enableDebug - Enable debug logging for this device
   */
  enableDebug() {
    // Can be overridden in child classes
  }

  /**
   * parseTuyaBatteryValue - Parse Tuya battery value (0-100 or 0-200)
   */
  parseTuyaBatteryValue(value) {
    if (typeof value !== 'number') {return null;}

    // Tuya devices report battery in 0-100 or 0-200 scale
    const percentage = value <= 100 ? value : value / 2;
    return Math.max(0, Math.min(100, Math.round(percentage)));
  }

  /**
   * registerBatteryCapability - Register battery capability with proper reporting
   */
  async registerBatteryCapability(options = {}) {
    const {
      cluster = 'genPowerCfg',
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
          getOnStart: true,
          getOnOnline: true
        },
        reportParser: value => {
          return this.parseTuyaBatteryValue(value);
        }
      });

      this.log('Battery capability registered successfully');
    } catch (err) {
      this.error('Error registering battery capability:', err);
    }
  }

  /**
   * registerOnOffCapability - Register onOff capability
   */
  async registerOnOffCapability() {
    try {
      await this.registerCapability('onoff', 'genOnOff', {
        getOpts: {
          getOnStart: true,
          getOnOnline: true
        }
      });

      this.log('OnOff capability registered successfully');
    } catch (err) {
      this.error('Error registering onoff capability:', err);
    }
  }

  /**
   * registerTemperatureCapability - Register temperature capability
   */
  async registerTemperatureCapability() {
    try {
      await this.registerCapability('measure_temperature', 'msTemperatureMeasurement', {
        get: 'measuredValue',
        report: 'measuredValue',
        reportParser: value => this._parseZclScaledValue(value),
        getOpts: {
          getOnStart: true
        }
      });

      this.log('Temperature capability registered successfully');
    } catch (err) {
      this.error('Error registering temperature capability:', err);
    }
  }

  /**
   * registerHumidityCapability - Register humidity capability
   */
  async registerHumidityCapability() {
    try {
      await this.registerCapability('measure_humidity', 'msRelativeHumidity', {
        get: 'measuredValue',
        report: 'measuredValue',
        reportParser: value => this._parseZclScaledValue(value),
        getOpts: {
          getOnStart: true
        }
      });

      this.log('Humidity capability registered successfully');
    } catch (err) {
      this.error('Error registering humidity capability:', err);
    }
  }

  /**
   * registerLuminanceCapability - Register luminance capability with proper LUX conversion
   */
  async registerLuminanceCapability() {
    try {
      await this.registerCapability('measure_luminance', 'msIlluminanceMeasurement', {
        get: 'measuredValue',
        report: 'measuredValue',
        getOpts: {
          getOnStart: true
        },
        reportParser: value => {
          this.log('Luminance raw value:', value);
          // Convert from illuminance to lux
          const lux = value > 0 ? Math.pow(10, (value - 1) / 10000) : 0;
          this.log('Luminance lux:', lux);
          return Math.round(lux);
        }
      });

      this.log('Luminance capability registered successfully');
    } catch (err) {
      this.error('Error registering luminance capability:', err);
    }
  }

  // ===========================================================================
  // v5.8.31: DEFENSIVE HELPERS (forum/GitHub user problem analysis)
  // ===========================================================================

  /**
   * safeRegisterCapability - Prevents "Missing Capability Listener" crashes
   * Falls back to no-op listener if cluster registration fails
   */
  async safeRegisterCapability(capability, cluster, opts = {}) {
    try {
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability).catch(() => {});
      }
      if (cluster) {
        await this.registerCapability(capability, cluster, opts);
        this.log(`[OK] [SAFE-REG] ${capability} via ${cluster}`);
        return true;
      }
    } catch (err) {
      this.log(`[WARN] [SAFE-REG] ${capability} cluster fail: ${err.message}`);
    }
    // Fallback: no-op listener
    try {
      if (this.hasCapability(capability)) {
        this.registerCapabilityListener(capability, async (value) => {
          this.log(`[SAFE-REG] ${capability} = ${value} (fallback)`);
          this.emit(`capability:${capability}`, value);
        });
        return true;
      }
    } catch (e) { /* already registered */ }
    return false;
  }

  /**
   * ensureCapabilityListeners - Register safety listeners for all settable capabilities
   * Prevents "Missing Capability Listener: onoff" errors (FrankP IR remote)
   */
  async ensureCapabilityListeners() {
    const settable = ['onoff', 'dim', 'target_', 'thermostat_', 'windowcoverings_', 'volume_', 'button', 'locked'];
    for (const cap of this.getCapabilities()) {
      if (settable.some(s => cap.startsWith(s)) && !this._capabilityListeners?.[cap]) {
        try {
          this.registerCapabilityListener(cap, async (value) => {
            this.log(`[ENSURE-CAP] ${cap} = ${value} (safety)`);
            this.emit(`capability:${cap}`, value);
          });
        } catch (e) { /* already registered */ }
      }
    }
  }

  /**
   * retryIASEnrollment - Retry IAS Zone enrollment with multiple strategies
   * Fixes contact/water sensors stuck at alarm:no (blutch32, Lasse_K)
   * v9.0.366: coordinator IEEE via IEEEAdvancedEnrollment (NEVER write the
   * zero address - a zeroed IAS_CIE_Address actively breaks enrollment),
   * early-exit when already enrolled.
   */
  async retryIASEnrollment(maxRetries = 3) {
    const iasCluster = this.zclNode?.endpoints?.[1]?.clusters?.iasZone;
    if (!iasCluster) {return false;}

    // Early exit: nothing to do if already enrolled
    try {
      const st = await iasCluster.readAttributes(['zoneState']).catch(() => null);
      if (st && (st.zoneState === 'enrolled' || st.zoneState === 1)) {
        this.log('[IAS-RETRY] Already enrolled');
        return true;
      }
    } catch { /* read failed, continue with strategies */ }

    // Coordinator IEEE (no fake/zero fallback)
    let cie = null;
    let sleepyMisses = 0;
    try {
      const IEEEAdvancedEnrollment = require('../managers/IEEEAdvancedEnrollment');
      cie = await new IEEEAdvancedEnrollment(this).getCoordinatorIeeeAddress();
    } catch (e) { this.log(`[IAS-RETRY] coordinator IEEE: ${e.message}`); }

    for (let i = 1; i <= maxRetries; i++) {
      try {
        if (this._destroyed) {return false;}
        this.log(`[IAS-RETRY] Attempt ${i}/${maxRetries}`);
        // Strategy 1: Write CIE address (only with a REAL coordinator address)
        // Attr MUST be iasCIEAddress (camelCase Homey/zigbee-clusters) - never
        // iasCieAddr / zero IEEE (breaks enrollment; forum #2134 Peter).
        if (cie) {
          try {
            await iasCluster.writeAttributes({ iasCIEAddress: cie });
          } catch (e) { this.log(`[IAS-RETRY] CIE write: ${e.message}`); }
        }

        // Strategy 2: Send enroll response (zoneId 10 = Homey/Peter pattern)
        try {
          const enroll = typeof iasCluster.zoneEnrollResponse === 'function'
            ? iasCluster.zoneEnrollResponse.bind(iasCluster)
            : typeof iasCluster.enrollResponse === 'function' ? iasCluster.enrollResponse.bind(iasCluster) : null;
          if (enroll) {
            await enroll({ enrollResponseCode: 0, zoneId: 10 });
            this.log('[IAS-RETRY] zoneEnrollResponse sent (zoneId: 10)');
          }
        } catch (e) {
          this.log(`[IAS-RETRY] zoneEnrollResponse: ${e.message}`);
          // P203: sleepy/offline devices (Gmail OOM 9.0.537) - stop retry storm early
          if (/reageert niet|does not respond|not respond|n'?est pas aliment|not powered|no response|ECONNRESET|ETIMEDOUT/i.test(String(e.message || ''))) {
            sleepyMisses += 1;
            if (sleepyMisses >= 2) {
              this.log('[IAS-RETRY] Aborting - device offline/sleepy (avoid retry OOM)');
              return false;
            }
          }
        }

        // Strategy 3: Read zone status to verify
        await new Promise(r => safeSetTimeout(this, r, 2000));
        try {
          const status = await iasCluster.readAttributes(['zoneStatus', 'zoneState']);
          this.log(`[IAS-RETRY] zoneState=${status.zoneState}, zoneStatus=${status.zoneStatus}`);
          if (status.zoneState === 1 || status.zoneState === 'enrolled') { this.log('[IAS-RETRY] [OK] Enrolled!'); return true; }
        } catch (e) {
          this.log(`[IAS-RETRY] read: ${e.message}`);
          if (/reageert niet|does not respond|not respond|n'?est pas aliment|not powered|no response|ECONNRESET|ETIMEDOUT/i.test(String(e.message || ''))) {
            sleepyMisses += 1;
            if (sleepyMisses >= 2) {
              this.log('[IAS-RETRY] Aborting - device offline/sleepy (avoid retry OOM)');
              return false;
            }
          }
        }

        await new Promise(r => safeSetTimeout(this, r, 3000));
      } catch (err) {
        this.log(`[IAS-RETRY] Attempt ${i} error: ${err.message}`);
      }
    }
    this.log('[IAS-RETRY] [WARN] Enrollment failed after retries');
    return false;
  }

  /**
   * _parseZclScaledValue - ZCL spec-exact parser for measuredValue attributes
   * (temperature & humidity are ALWAYS signed int16 in 0.01 units per ZCL spec).
   * v9.0.371: replaces the duplicated ad-hoc "smartDivisorDetect" heuristic -
   * Tuya DP scaling lives in lib/managers/SmartDivisorManager.js, ZCL scaling
   * is fixed by specification, no guessing needed.
   */
  _parseZclScaledValue(value) {
    if (typeof value !== 'number' || isNaN(value)) {return value;}
    return Math.round((value / 100) * 10) / 10;
  }

  /**
   * safeAddCapability - Add capability only if missing, with error guard
   */
  async safeAddCapability(capability) {
    if (!this.hasCapability(capability)) {
      try {
        await this.addCapability(capability);
        this.log(`[OK] [CAP] Added ${capability}`);
        return true;
      } catch (err) {
        this.log(`[WARN] [CAP] Cannot add ${capability}: ${err.message}`);
      }
    }
    return false;
  }

  /**
   * v5.13.1: TX tracking wrapper for outgoing commands
   */
  canSendCommand(commandType = 'command') {
    const result = trackTx(this.getData().id, commandType);
    if (!result.allowed) {
      this.log(`[WARN] [TX] Blocked: ${result.reason}`);
    }
    // v10.10.0: cumulative Tx counter in store (diagnostics) - throttled.
    this._txTotal = (this._txTotal || 0) + 1;
    if (this._txTotal % 25 === 0) {
      Promise.resolve(this.setStoreValue?.('stats_tx_total', this._txTotal)).catch(() => {});
    }
    return result.allowed;
  }

  /**
   * v5.13.1: RX tracking for incoming reports
   */
  trackIncomingReport() {
    const deviceId = this.getData().id;
    const modelId = this.getSettings().zb_model_id || null;

    // L13: Record health check-in
    if (this.safeApp?.healthMonitor) {
      this.safeApp?.healthMonitor.recordCheckIn(deviceId, modelId);
    }

    // v9.1.0: Record successful communication for pairing retry logic
    this._recordPairingSuccess();

    // WHY(P2389/P2401): classify mmWave/presence as radar RX budget (firmware chatty)
    const rxType = this._isRadarFloodCalmDevice() ? 'radar' : undefined;
    const result = trackRx(deviceId, rxType);
    if (result.exceeded) {
      this.log(`[WARN] [RX] High traffic: ${result.count}/min`);
    }
    // v10.10.0: cumulative Rx counter in store (diagnostics/UX) - throttled
    // write every 25 events to avoid store churn.
    this._rxTotal = (this._rxTotal || 0) + 1;
    if (this._rxTotal % 25 === 0) {
      Promise.resolve(this.setStoreValue?.('stats_rx_total', this._rxTotal)).catch(() => {});
    }
    return result;
  }

  /**
   * v5.13.5: Override setCapabilityValue to enforce L14 SanityFilter globally
   */
  async setCapabilityValue(capability, value) {
    // WHY(P2403 / diag 0e28d470): refuse DIY ghost caps BEFORE depth accounting -
    // leftover tuya_dp_* from older tips caused 90x "[P2308] recursion aborted" noise on radars.
    try {
      const cap = String(capability || '');
      if (/^tuya_dp_(raw|value|string|bitmap)$/.test(cap) || cap === 'tuya_cluster_event') {
        const diy = /universal|generic_diy|device_generic|fallback|catch.?all/i.test(String(this.driver?.id || ''));
        if (!diy) {return false;}
      }
    } catch (_e) { /* soft */ }

    // WHY(P2308 / Gmail #532): hard depth cap - SafeCapabilityMixin / child
    // overrides must never recurse set->safeSet->set into RangeError.
    // WHY(P3675): decrement __capSetDepth synchronously once safeSetCapabilityValue
    // yields its promise so concurrent async onoff/dim writes under load are never
    // misclassified as recursion, while true sync set->safeSet->set loops still abort.
    this.__capSetDepth = (this.__capSetDepth || 0) + 1;
    try {
      if (this.__capSetDepth > 3) {
        // DIY aborts stay soft-once; real caps keep error visibility
        const cap = String(capability || '');
        if (/^tuya_dp_/.test(cap) || cap === 'tuya_cluster_event') {
          if (!this._p2308DiyAbortLogged) {
            this._p2308DiyAbortLogged = true;
            this.log?.(`[P2308/P2403] DIY recursion aborted once: ${cap}`);
          }
        } else {
          this.error?.(`[P2308] setCapabilityValue recursion aborted: ${capability}`);
        }
        return false;
      }
      return this.safeSetCapabilityValue(capability, value);
    } finally {
      this.__capSetDepth -= 1;
    }
  }

  /**
   * v9.0.388: Gardes _destroyed centrales sur add/removeCapability -
   * empêche les crashs quand un callback différé tire après onDeleted.
   */
  async addCapability(capability) {
    if (this._destroyed) {
      this.log?.(`[GUARD] addCapability(${capability}) après destroy - ignoré`);
      return;
    }
    return super.addCapability(capability);
  }

  async removeCapability(capability) {
    if (this._destroyed) {
      this.log?.(`[GUARD] removeCapability(${capability}) après destroy - ignoré`);
      return;
    }
    return super.removeCapability(capability);
  }

  /**
   * safeSetCapabilityValue - Set capability value with existence check and SanityFilter
   * v5.13.6: Integrated advanced telemetry logic (anti-flood, calibration, generic flows)
   * P207: optional meta.source records into CrossLayer SmartCap / ReceptionManager
   * @param {string} capability
   * @param {*} value
   * @param {{ source?: string, confidence?: number }} [meta]
   */
  async safeSetCapabilityValue(capability, value, meta) {
    // v9.0.388: garde _destroyed CENTRALE - couvre tous les chemins d'appel
    // (raw setCapabilityValue -> override -> ici). Empêche les crashs
    // "Cannot read properties of null" quand un callback tire après onDeleted.
    if (this._destroyed) {
      this.log?.(`[GUARD] setCapabilityValue(${capability}) après destroy - ignoré`);
      return false;
    }

    // WHY(P2392): refuse firmware-ghost DIY caps + phantom mains battery fleet-wide
    try {
      const cap = String(capability || '');
      if (/^tuya_dp_(raw|value|string|bitmap)$/.test(cap) || cap === 'tuya_cluster_event') {
        const diy = /universal|generic_diy|device_generic|fallback|catch.?all/i.test(String(this.driver?.id || ''));
        if (!diy) {return false;}
      }
      if ((cap === 'measure_battery' || cap === 'alarm_battery') && this.mainsPowered === true) {
        return false;
      }
      // WHY(P2506 / Homey SDK): never keep native alarm_battery beside measure_battery -
      // we own tuya_battery_low instead (smart hysteresis).
      if (cap === 'alarm_battery' && this.hasCapability?.('measure_battery')) {
        try {
          const SmartBatteryLowAlarm = require('../battery/SmartBatteryLowAlarm');
          await SmartBatteryLowAlarm.stripNativeAlarmBattery(this);
          const pct = this.getCapabilityValue('measure_battery');
          if (typeof pct === 'number') {
            await SmartBatteryLowAlarm.applyFromPercent(this, pct, { emitFlows: false });
          }
        } catch (_e) { /* soft */ }
        return false;
      }
      if (Array.isArray(this._forbiddenCapabilities) && this._forbiddenCapabilities.includes(cap)) {
        return false;
      }
    } catch (_e) { /* fail-open */ }

    // P207/P211: multi-source bookkeeping + cross-layer fusion gate when source tagged
    try {
      if (meta && typeof meta === 'object' && meta.source) {
        let fusion;
        try { fusion = require('../layers/LayerSignalFusion'); } catch (_e) { fusion = null; }
        if (fusion) {
          const gate = fusion.decide(this, capability, value, meta.source, {
            confidence: meta.confidence ?? 0.85,
          });
          if (gate.commit === false) {
            // Echo / phantom / priority-hold - still learn SoftCap, no Homey spam
            this.receptionManager?.receive?.(capability, value, meta.source);
            const sc = this._smartCapabilities?.[capability];
            if (sc) {
              const src = fusion.normalizeSource(meta.source);
              if (!sc.validator.sources.has(src)) {
                sc.validator.addSource(src, { priority: 5, weight: 0.25, ttl: 120000 });
              }
              sc.record(src, value, meta.confidence ?? 0.85);
            }
            return true;
          }
        }
        this.receptionManager?.receive?.(capability, value, meta.source);
        const sc = this._smartCapabilities?.[capability];
        if (sc) {
          if (!sc.validator.sources.has(meta.source)) {
            sc.validator.addSource(meta.source, { priority: 5, weight: 0.25, ttl: 120000 });
          }
          sc.record(meta.source, value, meta.confidence ?? 0.85);
        }
        if (this.protocolOptimizer?.registerHit) {
          const src = String(meta.source);
          const proto = src === 'tuya-dp' || src === 'dp' ? 'tuya'
            : src === 'ias' ? 'ias'
              : src === 'raw' || src === 'raw_frame' ? 'raw' : 'zcl';
          this.protocolOptimizer.registerHit(proto, capability, value, capability);
        }
      }
    } catch (_e) { /* fail-open */ }

    // Historical restore: EventDedup (stable-v5 era) - 1 physical action = 1 Homey event
    // for hybrid ZCL+DP devices that report the same change twice.
    // P211: longer window + soft numeric compare (was 300ms exact-only).
    try {
      if (!this._eventDedup && EventDeduplicationLayer) {
        this._eventDedup = new EventDeduplicationLayer({
          windowMs: 1200,
          softNumeric: true,
          homey: this.homey,
        });
      }
      if (this._eventDedup) {
        const id = this.getData?.()?.id || this.getData?.()?.ieeeAddress || 'unknown';
        if (!this._eventDedup.shouldProcess(id, capability, value)) {
          return true;
        }
      }
    } catch (_e) { /* fail-open */ }

    // Forum #2092/#2093: defensive cumulative energy jump correction (/100 vs /1000 families)
    // Also covers meter_power.exported / import aliases used by DIN rail meters.
    if (typeof capability === 'string' && capability.startsWith('meter_power')) {
      value = EnergyJumpGuard.check(this, value);
    }
    // WHY(P3021c / forum #2092 Lucas360 54 W <-> 54 kWh/day): power-vs-energy physics
    // cross-check; corrects per device only after 3 consistent verdicts (sticky, stored).
    if (capability === 'measure_power' || capability === 'meter_power') {
      try {
        const PowerEnergySanity = require('../energy/PowerEnergySanity');
        if (capability === 'measure_power') {PowerEnergySanity.observePower(this, value);}
        else {value = PowerEnergySanity.checkEnergy(this, value);}
      } catch (_e) { /* fail-open */ }
    }
    try {
      // WHY(P2302): Homey rejects onoff/alarms when DP parsers hand number 0/1
      if (typeof capability === 'string'
          && (capability === 'onoff' || capability.startsWith('onoff.')
            || capability.startsWith('alarm_') || capability === 'child_lock'
            || capability === 'locked')
          && typeof value === 'number') {
        value = value !== 0;
      }

      // 1. Sanity Check - Block bizarre values (radar noise, sleepy jumps)
      if (this._blockBizarreValue(capability, value)) {return false;}

      // 2. Calibration - Apply offsets from settings
      // WHY(P3002): exactly once - a DP/ZCL handler that already calibrated this reading
      // left a mark; never add the offset a second time.
      const calibratedValue = CalibrationLedger.consume(this, capability, value)
        ? value
        : this._applyCalibration(capability, value, { forSet: true });

      // 3. Capability Guard - Add if missing
      // Route through hotSwap (budget + computed-cap guard + coherence) when available.
      // Computed caps (meter_*) are Homey-integrated - never add from a device report.
      if (!this.hasCapability(capability)) {
        if (this.hotSwap) {
          await this.hotSwap.hotSwapAddCapability(capability, 0.85).catch(() => {});
        } else {
          // Fallback: guard against meter_* computed caps before raw addCapability
          const COMPUTED = new Set(['meter_gas', 'meter_power', 'meter_rain', 'meter_water']);
          if (!COMPUTED.has(capability)) {
            await this.addCapability(capability).catch(() => {});
          }
        }
      }
      
      if (capability === 'meter_power.exported' && this.hasCapability(capability) && !this._exportEnergyChecked) {
        require('../energy/ExportEnergyConfig').ensureExportEnergy(this).catch(() => {});
      }
      if (this.hasCapability(capability)) {
        const previousValue = this.getCapabilityValue(capability);
        const now = Date.now();
        
        // 4. Anti-Flood Throttling & Significant Change Detection
        if (!this._capUpdateTracker) {this._capUpdateTracker = {};}
        const tracker = this._capUpdateTracker[capability];

        // v5.13.6: authoritative throttle windows (ms)
        // WHY(P2740 / GH#550 @ 9.0.1243): lux 10s + distance default 5s made light-off
        // lag several seconds and walk-away distance dip then jump (frames discarded).
        // WHY(P2744 / GH#550 @ 9.0.1250): keep snappy lux but EventDedup eats \u0394<8 noise.
        const THROTTLE = {
          'measure_battery': 300000, 'alarm_battery': 300000,
          'measure_temperature': 30000, 'measure_humidity': 30000,
          'measure_luminance': 400, 'measure_luminance.distance': 200,
          'alarm_motion': 2000,
          'alarm_contact': 2000, 'onoff': 500, 'dim': 500,
          // WHY(P3464): calculated tiles written at most once a minute / per real sample;
          // a dropped presence-clear would freeze the duration tile.
          'measure_presence_duration': 1, 'measure_temperature.dew_point': 1
        };
        const throttleMs = THROTTLE[capability] || 5000;

        // v5.13.6: significant change thresholds (bypass throttle)
        // WHY(P2740): lux sig 50 missed stepwise light-off; distance needs sub-meter bypass.
        // WHY(P2744): lux sig 8 - real light steps bypass; noise \u0394<8 handled by EventDedup.
        const SIGNIFICANT = {
          'measure_battery': 2, 'measure_temperature': 0.3,
          'measure_humidity': 2, 'measure_humidity.soil': 2, 'measure_luminance': 8,
          'measure_luminance.distance': 0.08
        };
        const sigThreshold = SIGNIFICANT[capability];

        if (tracker) {
          const elapsed = now - tracker.time;
          const valueChanged = previousValue !== calibratedValue;
          const sigChange = sigThreshold && typeof calibratedValue === 'number' && typeof previousValue === 'number'
            ? Math.abs(calibratedValue - previousValue) >= sigThreshold : false;

          // Skip if: same value OR within throttle window without significant change
          // Exception: Boolean changes (alarms) ALWAYS bypass throttle if state changed
          // WHY(P2740): any lux DROP bypasses (light-off must feel snappy)
          const isBooleanChange = typeof calibratedValue === 'boolean' && valueChanged;
          const isLuxDrop = capability === 'measure_luminance'
            && typeof calibratedValue === 'number' && typeof previousValue === 'number'
            && calibratedValue < previousValue;
          if (!valueChanged) {return true;} // No change, skip
          // A final FK_V02 position can arrive <5 s after the previous step.
          const valveStep = capability === 'valve_position' && this.isFrankeverFkV02;
          if (elapsed < throttleMs && !sigChange && !isBooleanChange && !isLuxDrop && !valveStep) {return true;} // Throttled
        }

        this._capUpdateTracker[capability] = { time: now, value: calibratedValue };

        // 5. L14: Apply SanityFilter (ROC/EMA)
        // WHY(P3684 / GH#850): Soil probes (e.g. QT-07S _TZE204_myd45weu) send a single
        // 0% -> 97% (or 97% -> 0%) step on watering/cup tests; allow bounded drivers to opt out.
        let filteredValue = calibratedValue;
        if (this.sanityFilter && typeof calibratedValue === 'number' && !(meta && meta.skipSanityFilter)) {
          filteredValue = this.sanityFilter.filter(this.getData().id, capability, calibratedValue);
        }

        // 6. SDK3 Reporting
        await super.setCapabilityValue(capability, filteredValue);

        // 7. Generic Flow Triggers
        await this._triggerCustomFlowsIfNeeded(capability, filteredValue, previousValue);

        // 7b. P2506: app-owned battery-low (never Homey alarm_battery + measure_battery)
        if (capability === 'measure_battery' && typeof filteredValue === 'number') {
          try {
            const SmartBatteryLowAlarm = require('../battery/SmartBatteryLowAlarm');
            await SmartBatteryLowAlarm.applyFromPercent(this, filteredValue);
          } catch (_e) { /* soft */ }
        }

        await DeviceTelemetryEstimator.record(this, capability, filteredValue, {
          previousValue,
          // WHY(P2557): forward origin/source so estimated/calculated never become silent "measured"
          ...meta && typeof meta === 'object' ? meta : {},
        }).catch(() => {});
        
        return true;
      }
    } catch (err) {
      this.log(`[WARN] [CAP] Set ${capability}=${value} failed: ${err.message}`);
    }
    return false;
  }

  /**
   * v5.13.6: Block bizarre values (radar noise floor, sleepy device battery artifacts)
   */
  _blockBizarreValue(capability, value) {
    if (typeof value !== 'number') {return false;}
    
    // Radar/Presence noise floor protection
    const driverId = String(this.driver?.id || '');
    const isPresenceRadar = driverId.includes('presence') || driverId.includes('radar') || driverId.includes('mmwave');

    if (isPresenceRadar && (capability === 'measure_temperature' || capability === 'measure_humidity')) {
      // WHY(P3675): Climate-capable radar multisensors (AY204T, ZG-204ZV, HS204ZV,
      // ZG-204ZH, ZG-204ZX, climate_sensor_presence, or any radar whose active dpMap
      // maps this capability) have real temperature/humidity sensors (Z2M hobeian.ts
      // + ZHA PR #5742). Pure radars without climate DPs remain blocked.
      let allowsClimate = driverId.includes('climate')
        || driverId.includes('temp')
        || driverId === 'presence_radar_aoyan_ay204t';
      if (!allowsClimate) {
        try {
          const modelId = String(
            this.getData?.()?.modelId
            || this.getSetting?.('zb_model_id')
            || this.getStoreValue?.('modelId')
            || ''
          ).trim();
          if (/^(AY204T|ZG-204ZV|HS204ZV|ZG-204ZH|ZG-204ZX)$/i.test(modelId)) {
            allowsClimate = true;
          }
        } catch (_e) { /* soft */ }
      }
      if (!allowsClimate && typeof this._getRadarConfig === 'function') {
        try {
          const dpMap = this._getRadarConfig()?.dpMap;
          if (dpMap && Object.values(dpMap).some((entry) => entry && entry.cap === capability)) {
            allowsClimate = true;
          }
        } catch (_e) { /* soft */ }
      }
      if (!allowsClimate) {
        this.log(`[SANITY] [NO] Blocked ${capability} on radar device (ghost data)`);
        return true;
      }
    }

    // Battery jump protection (0% artifact)
    if (capability === 'measure_battery') {
      const prev = this.getCapabilityValue('measure_battery');
      if (prev !== null && value === 0 && prev > 20) {
        this.log(`[SANITY] [NO] Blocked battery 0% drop (sleep artifact)`);
        return true;
      }
    }

    // Extreme range protection
    if (capability === 'measure_temperature' && (value < -40 || value > 85)) {return true;}
    if (capability === 'measure_humidity' && (value < 0 || value > 100)) {return true;}

    return false;
  }

  /**
   * v5.13.6: Apply calibration offsets from settings
   */
  _applyCalibration(capability, value, opts) {
    if (typeof value !== 'number') {return value;}
    // WHY(P3002): measured values only - includes('temperature') also offset target_temperature
    // (TRV/thermostat setpoint shown +offset) and includes('humidity') target_humidity.
    const isTemp = CalibrationLedger.isMeasuredTemperature(capability);
    if (!isTemp && !CalibrationLedger.isMeasuredHumidity(capability)) {return value;}
    const settings = this.getSettings() || {};
    const factor = settings.sensor_precision === '2' ? 100 : 10;
    const rawOffset = isTemp
      ? settings.temperature_calibration ?? settings.temperature_offset
      : settings.humidity_calibration ?? settings.humidity_offset;
    const offset = parseFloat(rawOffset) || 0;
    let out = value;
    if (offset !== 0) {
      out = Math.round((value + offset) * factor) / factor;
      if (!isTemp) {out = Math.max(0, Math.min(100, out));}
    } else if (factor === 100) {
      out = Math.round(value * factor) / factor;
    }
    if (!(opts && opts.forSet)) {CalibrationLedger.mark(this, capability, value, out);}
    return out;
  }


  /**
   * v5.13.6: Generic Flow Triggering for standard capabilities
   */
  async _triggerCustomFlowsIfNeeded(capability, value, previousValue) {
    if (value === previousValue) {return;}

    try {
      const driverId = this.driver.id;
      let cardId = null;

      // Map standard capabilities to possible flow cards
      if (capability === 'alarm_motion' && value === true) {cardId = 'alarm_motion_true';}
      else if (capability === 'alarm_contact') {cardId = value ? 'contact_opened' : 'contact_closed';}
      else if (capability === 'alarm_smoke' && value === true) {cardId = 'smoke_detected';}
      else if (capability === 'alarm_water' && value === true) {cardId = 'water_leak_detected';}

      if (cardId) {
        this._diagLogger.verbose('Triggering custom flow', { capability, cardId, value, previousValue });
        // Try specific card first, then generic
        await this.triggerFlowCard(`${driverId}_${cardId}`).catch(() => {
          return this.triggerFlowCard(cardId);
        }).catch((e) => {
          this._diagLogger.verbose('Flow card not found (expected if not defined)', { cardId, error: e.message });
        });
      }

      // WHY(P2449): declared *_brightness_changed cards for dim updates (fleet)
      if (capability === 'dim' || /^dim\.\d+$/.test(String(capability))) {
        try {
          const { emitBrightnessChanged } = require('../flow/DeclaredFlowCardAutoWire');
          const n = Number(value);
          const pct = !Number.isFinite(n) ? 0 : n > 1 ? Math.round(n) : Math.round(n * 100);
          await emitBrightnessChanged(this, pct);
        } catch (_e) { /* optional */ }
      }

      // WHY(P2747/P2748): Homey tag icon = tokens - fire declared *_changed cards
      try {
        const { emitCapabilityChangedFlows } = require('../flow/CapabilityChangedFlowEmitter');
        void emitCapabilityChangedFlows(this, capability, value, previousValue).catch(() => {});
      } catch (_e) { /* optional */ }

      // v9.2.0: Generic capability change trigger (Device Capabilities inspired)
      // This fires the capability_value_changed_generic flow card for ANY capability change
      try {
        const app = this.homey?.app;
        if (app?.featureFlowCards?.triggerCapabilityChanged) {
          const deviceId = this.getData?.()?.id || this.getId?.();
          app.featureFlowCards.triggerCapabilityChanged(deviceId, capability, value, previousValue);
        }
      } catch (_e) { /* non-critical */ }

    } catch (e) {
      this._diagLogger.operationFailed('_triggerCustomFlowsIfNeeded', e, { capability, value });
    }
  }

  /**
   * triggerFlowCard - Safe helper to trigger a device flow card using modern SDKv3 API
   * Follows strict SDK3 patterns for device-specific triggers.
   *
   * @param {string} cardId - Flow trigger card ID
   * @param {Object} [tokens={}] - Dynamic flow tokens
   * @param {Object} [state={}] - Flow card state
   * @returns {Promise<boolean>} - True if triggered successfully
   */
  /**
   * v9.0.410 (P92.114): UNIVERSAL button.N UI listeners.
   * Pressing button.N in the Homey UI toggles the matching gang when the
   * device exposes onoff.gangN (or onoff for gang 1), and is a safe no-op
   * log otherwise - this kills "Missing Capability Listener: Button N" on
   * every driver. Shared flag with ButtonDevice/UnifiedSwitchBase versions
   * so registration happens exactly once whichever runs first.
   */
  async _registerButtonCapabilityListeners() {
    if (this._buttonCapListenersRegistered) { return; }
    // WHY(P2397/P2492): soft-ensure gang UI + Homey charter titles/maintenanceAction
    try {
      const { ensureGangUiCapabilities } = require('../utils/ensureGangUiCapabilities');
      await ensureGangUiCapabilities(this);
    } catch (_e) { /* soft */ }
    try {
      const { applyHomeyButtonUiCharter } = require('../utils/HomeyButtonUiCharter');
      await applyHomeyButtonUiCharter(this);
    } catch (_e) { /* soft */ }
    this._buttonCapListenersRegistered = true;
    const caps = (typeof this.getCapabilities === 'function' && this.getCapabilities()) || [];
    for (const cap of caps) {
      const m = /^button\.(\d+)$/.exec(cap);
      if (!m) { continue; }
      const gang = parseInt(m[1], 10);
      try {
        this.registerCapabilityListener(cap, async () => {
          this.log(`[BUTTON-UI] ${cap} pressed (virtual)`);
          try {
            const { handleVirtualUiPress } = require('../utils/HomeyButtonUiCharter');
            const r = await handleVirtualUiPress(this, gang);
            this.log(`[BUTTON-UI] path=${r.path} role=${r.role || '?'}`);
          } catch (e) {
            this.log('[BUTTON-UI] action failed:', e.message);
          }
          return true;
        });
      } catch (e) {
        this.log(`[BUTTON-UI] could not register ${cap}: ${e.message}`);
      }
    }

    // v9.0.411 (P92.119): named maintenance buttons (button.toggle,
    // button.identify, button.push, button.feed, ...). Rich versions
    // (VirtualButtonMixin, pet_feeder) always win - see NamedButtonFallback.
    try {
      registerNamedButtonFallbacks(this);
    } catch (e) {
      this.log(`[BUTTON-UI] named-button fallback error: ${e.message}`);
    }
  }


  async triggerFlowCard(cardId, tokens = {}, state = {}) {
    // v8.5.0: Guard against destroyed device
    if (this._destroyed) {
      this._diagLogger.verbose('Skipping flow trigger: device destroyed', { cardId });
      return false;
    }

    // P2770: first "*_changed" value right after app/device init only sets the baseline
    try {
      if (require('../flow/TriggerGuards').shouldSuppressChanged(this, cardId)) {
        this._diagLogger?.verbose?.('Init baseline: changed trigger skipped', { cardId });
        return false;
      }
    } catch (_e) { /* non-critical */ }

    // v9.0.402 (P92.105): sensor suppression - muted motion/presence cards
    // do not fire while the device is suppressed (Hue-style "suppress sensor").
    try {
      const supMgr = this.homey.app && this.homey.app.sensorSuppressionManager;
      if (supMgr && supMgr.isSuppressibleCard(cardId)) {
        const devId = (typeof this.getData === 'function' && this.getData() && this.getData().id) || this.id;
        if (devId && supMgr.isSuppressed(devId)) {
          this.log(`[SUPPRESS] flow ${cardId} muted (sensor suppressed)`);
          return false;
        }
        // v9.0.408 (P92.110): motion cascade - linked lights follow motion
        // (only when the sensor is NOT suppressed, consistent with flows).
        const cascMgr = this.homey.app && this.homey.app.motionCascadeManager;
        if (devId && cascMgr && cascMgr.isLinked(devId)) {
          cascMgr.onMotion(devId).catch(() => {});
        }
      }
    } catch (_e) { /* non-critical */ }

    // Do not query SDK3 for speculative fallback IDs absent from the manifest.
    // Homey reports those lookups as invalid Flow IDs even when caught here.
    try {
      const { collectDeclaredFlowIds, findDeclaredCI } = require('../flow/FlowCardHeuristics');
      const declared = collectDeclaredFlowIds(this.homey);
      if (declared.size) {
        const hit = findDeclaredCI(declared, cardId);
        if (!hit) {
          this._diagLogger.verbose('Skipping undeclared flow card', { cardId });
          return false;
        }
        cardId = hit;
      }
    } catch (_e) {
      const declaredTriggers = this.homey?.manifest?.flow?.triggers;
      if (Array.isArray(declaredTriggers)) {
        const isDeclared = declaredTriggers.some((entry) =>
          typeof entry === 'string' ? entry === cardId : entry?.id === cardId
        );
        if (!isDeclared) {
          this._diagLogger.verbose('Skipping undeclared flow card', { cardId });
          return false;
        }
      }
    }

    this._diagLogger.info('Triggering flow card', { cardId, tokens: Object.keys(tokens) });
    try {
      let card = null;
      const flow = this._safeHomey?.flow;
      const { safeGetFlowCard, isNoopFlowCard } = require('../io/HomeyCompensationLayer');
      try {
        const { collectDeclaredFlowIds } = require('../flow/FlowCardHeuristics');
        const declared = collectDeclaredFlowIds(this.homey);
        card = safeGetFlowCard(this.homey, cardId, 'trigger', declared.size ? declared : null);
        if (isNoopFlowCard(card)) {card = null;}
      } catch (_e) {
        if (flow && typeof flow.getDeviceTriggerCard === 'function') {
          try {
            card = flow.getDeviceTriggerCard(cardId);
          } catch (e) {
            this._diagLogger.verbose('Card not found as device trigger', { cardId, error: e.message });
          }
        }
      }

      if (!card) {
          this._diagLogger.verbose('Card not found in driver or app', { cardId });
      }

      if (card && typeof card.trigger === 'function') {
        await card.trigger(this, tokens, state);
        this._diagLogger.verbose('Flow card triggered successfully', { cardId });
        return true;
      } else {
        this._diagLogger.warn('Flow card not found or trigger not a function', { cardId });
      }
    } catch (err) {
      this._diagLogger.operationFailed(`triggerFlowCard(${cardId})`, err, { tokens, state });
    }
    return false;
  }

  /**
   * v8.5.0: Safe setCapabilityValue with destruction guard
   * Prevents "Cannot access this.homey" crash after onDeleted/onUninit
   */
  async _safeSetCapability(capability, value) {
    if (this._destroyed) {
      this._diagLogger.verbose('Skipping setCapabilityValue: device destroyed', { capability, value });
      return this;
    }
    try {
      await this.setCapabilityValue(capability, value);
      this._diagLogger.capabilityChange(capability, value, undefined);
    } catch (err) {
      if (!this._destroyed) {
        this._diagLogger.operationFailed(`setCapabilityValue(${capability})`, err, { value });
      }
    }
    return this;
  }

  /**
   * v8.5.0: Cleanup method for onDeleted/onUninit
   * Call this at the START of onDeleted or onUninit in device classes
   */
  async _destroyDevice() {
    // v10.6.0 FIX: the guard used `this._destroyed`, but onDeleted sets
    // `_destroyed = true` BEFORE calling us (race-condition fix v9.1.2) -
    // so cleanup NEVER ran since v9.1.2 (dead code, timers leaked on every
    // device delete). Use a dedicated idempotence flag instead.
    if (this._destroyDeviceDone) {return;}
    this._destroyDeviceDone = true;
    this._destroyed = true;

    this._diagLogger.info('Device cleanup started');

    // P2321: stop quiet avail poll + unregister availability (sync, before store races)
    try { this._stopQuietMainsAvailPoll(); } catch (_e) { /* noop */ }
    try {
      const availMgr = this.homey?.app?.availabilityManager;
      if (availMgr && typeof availMgr.unregisterDevice === 'function') {
        const devId = (typeof this.getData === 'function' && this.getData()?.id) || this.id;
        if (devId) { availMgr.unregisterDevice(devId); }
      }
    } catch (_e) { /* app may already be tearing down */ }

    // Clear all listeners and timers
    this._antigravityIsolator.stats = { isolations: 0, lastIsolation: null };

    // Clean up any registered intervals/timeouts
    if (this._pollInterval) {
      clearInterval(this._pollInterval);
      this._pollInterval = null;
    }
    if (this._appCommandTimeout) {
      clearTimeout(this._appCommandTimeout);
      this._appCommandTimeout = null;
    }
    if (this._metricsSyncInterval) {
      clearInterval(this._metricsSyncInterval);
      this._metricsSyncInterval = null;
    }
    // WHY: 23 drivers set _timeSyncInterval (6 h TimeSync) and TuyaModernExtend sets
    // _tuyaTimeSyncInterval; they were only cleared in onUninit, so a deleted device
    // kept a live interval closure (heap retained until app restart).
    for (const key of ['_timeSyncInterval', '_tuyaTimeSyncInterval']) {
      if (this[key]) {
        try { this.homey?.clearInterval?.(this[key]); } catch (_e) { /* noop */ }
        try { clearInterval(this[key]); } catch (_e) { /* noop */ }
        this[key] = null;
      }
    }
    if (this._deviceTimeout) {
      try { this.homey?.clearTimeout?.(this._deviceTimeout); } catch (_e) { /* noop */ }
      try { clearTimeout(this._deviceTimeout); } catch (_e) { /* noop */ }
      this._deviceTimeout = null;
    }
    if (this._frameDedupCache && typeof this._frameDedupCache.clear === 'function') {
      this._frameDedupCache.clear();
      this._frameDedupCache = null;
    }

    // Clean up smart adaptation
    if (this.smartAdaptation && typeof this.smartAdaptation.destroy === 'function') {
      try {
        this.smartAdaptation.destroy();
      } catch (e) {
        this._diagLogger.warn('Error destroying smart adaptation', { error: e.message });
      }
    }

    // Clean up hot-swap engine
    if (this.hotSwap && typeof this.hotSwap.onDestroy === 'function') {
      try { this.hotSwap.onDestroy(); } catch { /* non-blocking */ }
      this.hotSwap = null;
    }

    // Export logs before cleanup if verbose logging was enabled
    if (this._isVerboseEnabled && this._diagLogger) {
      const logCount = this._diagLogger.getStats().total;
      if (logCount > 0) {
        this.log(`[DESTROY] Exporting ${logCount} diagnostic log entries`);
      }
    }

    this._diagLogger.info('Device cleanup completed');
    this.log('[DESTROY] Device resources cleaned up');
  }

  /**
   * Get diagnostic logger instance for use by subclasses
   * @returns {DiagnosticLogger}
   */
  get diagLogger() {
    return this._diagLogger;
  }

  /**
   * Export all diagnostic logs for this device
   * @returns {string}
   */
  exportDiagnosticLogs() {
    return this._diagLogger.exportLogs();
  }

  /**
   * Get diagnostic log statistics
   * @returns {Object}
   */
  getDiagnosticLogStats() {
    return this._diagLogger.getStats();
  }

  /**
   * P2321 - Quiet mains availability poll (HomeSuite idea, MIT reimplementation).
   * ZBMINIR2 / MINI-ZBD / BASICZBR3 often stay silent for hours; a cheap
   * genBasic.zclVersion read every 5 min feeds DeviceAvailabilityManager.
   * Mains-only; never for battery / measure_battery devices.
   */
  _isQuietMainsAvailCandidate() {
    const { isQuietMainsAvailCandidate } = require('../helpers/QuietMainsAvailPoll');
    return isQuietMainsAvailCandidate(this);
  }

  _maybeStartQuietMainsAvailPoll() {
    if (this._quietAvailPollTimer || this._destroyed) { return; }
    if (!this._isQuietMainsAvailCandidate()) { return; }
    const { safeSetInterval } = require('../utils/safe-timers');
    const INTERVAL_MS = 5 * 60 * 1000;
    this._quietAvailPollTimer = safeSetInterval(this, () => {
      this._quietMainsAvailTick().catch(() => {});
    }, INTERVAL_MS);
    this.log('[AVAIL] quiet-mains poll started (5 min zclVersion)');
  }

  _stopQuietMainsAvailPoll() {
    if (!this._quietAvailPollTimer) { return; }
    const { safeClearInterval } = require('../utils/safe-timers');
    safeClearInterval(this, this._quietAvailPollTimer);
    this._quietAvailPollTimer = null;
  }

  async _quietMainsAvailTick() {
    if (this._destroyed) { return; }
    try {
      const ep = this.zclNode?.endpoints?.[1];
      const basic = ep?.clusters?.basic || ep?.clusters?.genBasic;
      if (!basic || typeof basic.readAttributes !== 'function') { return; }
      await basic.readAttributes(['zclVersion']);
      const availMgr = this.homey?.app?.availabilityManager;
      if (availMgr) {
        const devId = (typeof this.getData === 'function' && this.getData()?.id) || this.id;
        if (devId) { availMgr.markSeen(devId); }
      }
    } catch (_e) {
      try {
        const availMgr = this.homey?.app?.availabilityManager;
        const devId = (typeof this.getData === 'function' && this.getData()?.id) || this.id;
        if (availMgr && typeof availMgr.notePollFailure === 'function' && devId) {
          availMgr.notePollFailure(devId);
        }
      } catch (_e2) { /* noop */ }
    }
  }

}

module.exports = TuyaZigbeeDevice;

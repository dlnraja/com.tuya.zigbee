'use strict';
try { require('./lib/utils/parse-trace').bootMark('app-js'); } catch (_) { /* boot mark only */ }
const { localMsg } = require('./lib/utils/LocalizedMessage');

// v5.11.185: Suppress punycode DEP0040 deprecation from transitive deps
require('./lib/suppress-punycode');

const Homey = require('homey');
// P3439: Homey's real key is zb_product_id; alias empty zb_model_id reads to it (see module).
try { require('./lib/utils/ZbIdentityAlias').install(Homey); } catch (_) { /* best-effort */ }

// P2931: make Cluster.addCluster idempotent and merge-by-ID (drivers re-registering the legacy
// 0xEF00 class used to replace the richer canonical one). See lib/zigbee/cluster/ClusterRegistry.
try { require('./lib/zigbee/cluster/ClusterRegistry').install(); } catch (_) { /* best-effort */ }

// Time cluster attributes, finite transition durations and the dim read-back fix from newer
// Athom libraries, applied before any driver creates a ZCL node (see lib/zigbee/ZigbeeLibBackports).
try { require('./lib/zigbee/ZigbeeLibBackports').apply(); } catch (_) { /* best-effort */ }
// P3593: estimated metering fallback for drivers extending the bare ZigBeeDevice (e.g. P3594 pilot_wire_nodon)
try { require('./lib/metering/EstimatedMeteringFleet').installZigBeePrototypeHook(); } catch (_) { /* best-effort */ }
// P3011: per-device memory of unsupported ZCL ops + unknown incoming frames -> Flows (see file).
try { require('./lib/zigbee/ZclUnsupportedGuard').install(); } catch (_) { /* best-effort */ }
// P3029: one ZCL TSN per device, continued across restarts (Aqara topic 156, makleso6/Jan_Z/TedTolboom)
try { require('./lib/zigbee/ZclTsnContinuity').install(); } catch (_) { /* best-effort */ }

// WHY(P2306/P2351/P2373): Homey flow serializer can embed foreign driver URIs
// (Hue ZG9101SAC_HP, virtualdriverzigbee) OR Homey class names (`light`).
// ManagerDrivers.getDriver throws "Invalid Driver ID" and crashes the whole
// app process (Gmail 9.0.730/743/746). Soft-fail so flow deserialize continues.
// Install AFTER Homey require so ManagerDrivers.prototype exists when available.
try {
  require('./lib/utils/safe-get-driver-patch').installFromHomeyModule();
} catch (_) { /* best-effort */ }

// v5.8.25: Patch color-space module to fix Homey sandbox require('./rgb') error
try {
  const colorShim = require('./lib/shims/color-space-shim');
  require.cache[require.resolve('color-space/hsv')] = { exports: colorShim.hsv };
  require.cache[require.resolve('color-space/rgb')] = { exports: colorShim.rgb };
  require.cache[require.resolve('color-space/xyz')] = { exports: colorShim.xyz };
  require.cache[require.resolve('color-space/xyy')] = { exports: colorShim.xyy };
} catch (e) { /* Shim not critical if color-space works */ }

// v5.3.62: Prevent MaxListenersExceededWarning for apps with many devices
const { EventEmitter } = require('events');
EventEmitter.defaultMaxListeners = 50;

// WHY(P2676 / Bastien cb3c0c87): never hard-require this patch - MODULE_NOT_FOUND
// of homey-zigbeedriver aborted the whole app -> zero lights/relays.
try {
  require('./lib/drivers/ZigBeeDriverFlowCardPatch');
} catch (e) {
  try {
    console.error('[BOOT] ZigBeeDriverFlowCardPatch soft-skip:', e && e.message);
  } catch (_e) { /* soft */ }
}
const { registerCustomClusters } = require('./lib/zigbee/registerClusters');
const FlowCardManager = require('./lib/flow/FlowCardManager');
const UniversalFlowCardLoader = require('./lib/flow/UniversalFlowCardLoader');
const FeatureFlowCards = require('./lib/flow/FeatureFlowCards');

// v9.0.240 (P58): Install safeSetCapabilityValue + smartCap mixin globally on
// every ZigBeeDevice subclass (Universal, Tuya, Light, Specific, ...).
// Doing it at app-load ensures the method is on the prototype before any driver
// instance is constructed.
try {
  const { ZigBeeDevice } = require('homey-zigbeedriver');
  const { installSafeCapabilityMixin } = require('./lib/utils/SafeCapability');
  const SmartCapability = require('./lib/data/SmartCapability');
  installSafeCapabilityMixin(ZigBeeDevice);
  SmartCapability.installSmartCapMixin(ZigBeeDevice);
} catch (e) {
  // Best-effort - mixin is additive, missing it is non-fatal
}

// v9.0.249 (P59): Install getManufacturerName() globally on ZigBeeDevice.
// Forum crash reference (topic 140352):
//   - #2044 "this.getManufacturerName is not a function" (presence radar)
//   - #2045 dlnraja v8.1.5 fix
//   - #2033 #2046 multiple users with presence-sensor crashes
// Drivers historically used `MfrHelper.getManufacturerName(this)` (a free
// function). A few wrote `this.getManufacturerName()` thinking it was a method.
// Patching the prototype covers all 431 drivers at once.
try {
  const { ZigBeeDevice } = require('homey-zigbeedriver');
  const { installManufacturerNameAccessor } = require('./lib/utils/ManufacturerNameAccessor');
  installManufacturerNameAccessor(ZigBeeDevice);
} catch (e) {
  // Best-effort - additive, missing it falls back to helper import
}

// v9.0.253 (P62): Install safeSetTimeout() globally on ZigBeeDevice.
// Gmail crash analysis (2026-07-15): 89x "Cannot read properties of
// undefined (reading 'setTimeout')" + 48x "...reading '_destroyed'".
// Root cause: `this.homey.setTimeout(...)` where this.homey is
// undefined. Patching the prototype with safe wrappers covers all
// 431 drivers in one shot. Existing lib/utils/safe-timers.js is
// re-used.
try {
  const { ZigBeeDevice } = require('homey-zigbeedriver');
  const { installSafeTimerAccessor } = require('./lib/utils/SafeTimerAccessor');
  installSafeTimerAccessor(ZigBeeDevice);
} catch (e) {
  // Best-effort - additive
}
const CapabilityManager = require('./lib/utils/CapabilityManager');
const AdvancedAnalytics = require('./lib/analytics/AdvancedAnalytics');
const SmartDeviceDiscovery = require('./lib/discovery/SmartDeviceDiscovery');
const PerformanceOptimizer = require('./lib/performance/PerformanceOptimizer');
const UnknownDeviceHandler = require('./lib/helpers/UnknownDeviceHandler');
const SystemLogsCollector = require('./lib/diagnostics/SystemLogsCollector');
const DeviceIdentificationDatabase = require('./lib/helpers/DeviceIdentificationDatabase');
const DiagnosticAPI = require('./lib/diagnostics/DiagnosticAPI');
const { LogBuffer } = require('./lib/utils/LogBuffer');
const SuggestionEngine = require('./lib/smartadapt/SuggestionEngine');
const { processMigrationQueue } = require('./lib/utils/migration-queue');
// P2915: OTA (~0.95 MB) and Tuya WiFi UDP discovery (~0.5 MB + dgram) load on first need, not at app start.
const loadOTAUpdateManager = () => require('./lib/ota/OTAUpdateManager');
const QuirksDatabase = require('./lib/quirks/QuirksDatabase');
const EmergencyDeviceFix = require('./lib/emergency/EmergencyDeviceFix');

// v9.1.0: Feature modules for flow cards (SolarElevation, TransitionEngine, etc.)
const SolarElevation = require('./lib/features/SolarElevation');
const TransitionEngine = require('./lib/features/TransitionEngine');
const EnergyHistoryStore = require('./lib/features/EnergyHistoryStore');
const TariffCalculator = require('./lib/features/TariffCalculator');
const ScheduleManager = require('./lib/features/ScheduleManager');
const ConditionEngine = require('./lib/features/ConditionEngine');
const PredictiveHealthEngine = require('./lib/features/PredictiveHealthEngine');
const NetworkTopologyCollector = require('./lib/features/NetworkTopologyCollector');

let SourceCredits = {};
try {
  SourceCredits = require('./lib/data/SourceCredits');
} catch (_e) {
  SourceCredits = {
    contributors: [],
    licenses: { MIT: 'https://opensource.org/licenses/MIT' },
    attribution: 'Based on work by Johan Bendz and community contributors'
  };
}

const loadTuyaUDPDiscovery = () => require('./lib/tuya-local/TuyaUDPDiscovery');
const SessionManager = require('./lib/session/SessionManager');
const HealthMonitor = require('./lib/health/HealthMonitor');
const SanityFilter = require('./lib/filter/SanityFilter');

// v9.1.0: New feature modules (Ideas #41, #44, #86, #87, #96, #98, #99)
const DeviceGroupManager = require('./lib/groups/DeviceGroupManager');
const DeviceHealthDashboard = require('./lib/health/DeviceHealthDashboard');
const AutoDetectionPairingWizard = require('./lib/pairing/AutoDetectionPairingWizard');
const UserFriendlyErrors = require('./lib/errors/UserFriendlyErrors');
const { TestFramework } = require('./lib/testing');
const ConfigSchemaValidator = require('./lib/validation/ConfigSchemaValidator');
const CentralizedDPRegistry = require('./lib/registry/CentralizedDPRegistry');
const BootBudget = require('./lib/performance/BootBudget');

class TuyaUnifiedZigbeeApp extends Homey.App {
  _flowCardsRegistered = false;
  flowCardManager = null;
  capabilityManager = null;
  analytics = null;
  discovery = null;
  optimizer = null;
  unknownHandler = null;
  systemLogsCollector = null;
  identificationDatabase = null;
  diagnosticAPI = null;
  logBuffer = null;
  suggestionEngine = null;
  otaManager = null;
  quirksDatabase = null;
  _tuyaUDPDiscovery = null;
  developerDebugMode = false;
  experimentalSmartAdapt = false;

  sessionManager = null;
  healthMonitor = null;
  sanityFilter = null;

  // v9.1.0: New feature managers (Ideas #41, #44, #86, #87, #96, #98, #99)
  groupManager = null;
  healthDashboard = null;
  pairingWizard = null;
  errorTranslator = null;
  configValidator = null;
  dpRegistry = null;

  // v9.1.0: Feature module instances for flow cards
  featureFlowCards = null;
  solarElevation = null;
  transitionEngine = null;
  energyHistoryStore = null;
  tariffCalculator = null;
  scheduleManager = null;
  conditionEngine = null;
  predictiveHealthEngine = null;
  networkTopologyCollector = null;

  async onInit() {
    this.homey.__tuyaApp = this;
    try {
      const tr = require('./lib/utils/parse-trace');
      const ver = String(this.homey?.manifest?.version || 'na').replace(/[^0-9.]/g, '').slice(0, 16) || 'na';
      tr.phase('oninit-start', ver);
      const t0 = Date.now();
      setImmediate(() => { try { tr.phase('oninit-sync', String(Date.now() - t0)); } catch (_) { /* trace only */ } });
    } catch (_) { /* trace only */ }
    // Homey memwarn: run registered cache cleaners before Homey kills the app (additive).
    try {
      const MemwarnGuard = require('./lib/utils/MemwarnGuard');
      this.memwarnGuard = new MemwarnGuard({ log: (...a) => this.log(...a), error: (...a) => this.error(...a) });
      this.memwarnGuard.attach(this.homey);
      try { require('./lib/utils/memwarn-cleaners').registerAppCleaners(this.memwarnGuard, this.homey); } catch (_) { /* soft */ }
    } catch (_) { /* best-effort */ }
    // P3023: app-wide memory budget (heap sampling -> graded cache trims, slower re-probes).
    try {
      require('./lib/memory/budget-hooks').install(this.homey, {
        log: (...a) => this.log(...a),
        allDevices: (h) => require('./lib/utils/memwarn-cleaners')._allDevices(h),
      });
    } catch (_) { /* best-effort */ }
    // P3650: adaptive CPU/memory/event-loop resource manager + Homey Pro mini profile.
    try {
      const arm = require('./lib/utils/AdaptiveResourceManager');
      arm.attach(this.homey, { log: (...a) => this.log(...a) });
      if (this.memwarnGuard && typeof this.memwarnGuard.run === 'function') {
        arm.registerCachePruner('app-memwarn-cleaners', (reason) => {
          try { this.memwarnGuard.run(`arm:${reason}`); } catch (_e) { /* soft */ }
        });
      }
      this.adaptiveResourceManager = arm;
    } catch (_e) { /* best-effort */ }
    // P3312: an oversized setting is parsed again on every start (Bastien OOM in JsonParser); drop it once, named in the log.
    try {
      require('./lib/memory/SettingsBudget').enforceSettingsBudget(this.homey, { log: (...a) => this.log(...a) });
    } catch (_e) { /* best-effort */ }
    try {
      this.initializeSettings();
    } catch (err) {
      try { this.log('[WARN] initializeSettings soft-fail:', err?.message); } catch (_) {}
    }

    // P2351/P2373: re-bind soft getDriver on the live ManagerDrivers instance
    // (prototype patch at module load may miss Homey's runtime instance).
    try {
      const { installSafeGetDriver } = require('./lib/utils/safe-get-driver-patch');
      const logFn = this.error?.bind(this) || this.log?.bind(this);
      installSafeGetDriver(this.homey.drivers, logFn, { force: true });
      installSafeGetDriver(Object.getPrototypeOf(this.homey.drivers), logFn, { force: true });
    } catch (_) { /* best-effort */ }

    // v10.2.1 / P2398 crash guard: wrap OR polyfill flow-card getters so a
    // missing card id OR an SDK without getDeviceActionCard/ConditionCard
    // cannot kill a driver's onInit.
    // WHY (P2398): Homey SDK3 often lacks getDeviceConditionCard /
    // getDeviceActionCard. Old polyfill returned a silent noop that still
    // looked like a real card - BaseZigBeeDriver then never fell through to
    // getConditionCard/getActionCard (meter91 2b0b4e4f / water_valve_garden
    // FLOW-GUARD spam on 9.0.743). Prefer sibling alias; mark true noops.
    try {
      const flow = this.homey.flow;
      const noopCard = {
        __flowGuardNoop: true,
        registerRunListener() { return this; },
        registerArgumentAutocompleteListener() { return this; },
        register() { return this; },
        async trigger() { return false; },
        async getValue() { return false; },
      };
      const sibling = {
        getDeviceActionCard: 'getActionCard',
        getActionCard: 'getDeviceActionCard',
        getDeviceConditionCard: 'getConditionCard',
        getConditionCard: 'getDeviceConditionCard',
        getDeviceTriggerCard: 'getTriggerCard',
        getTriggerCard: 'getDeviceTriggerCard',
      };
      const missingLogged = global.__tuyaFlowGuardMissingLogged || (global.__tuyaFlowGuardMissingLogged = new Set());
      // P3068: negative cache - an id Homey rejected once ("Invalid Flow Card ID") is answered with the noop
      // card on every later call, without calling Homey again (no throw + stack capture per capability event).
      const failedIds = global.__tuyaFlowGuardFailed || (global.__tuyaFlowGuardFailed = new Set());
      for (const m of ['getActionCard', 'getDeviceActionCard', 'getTriggerCard', 'getDeviceTriggerCard', 'getConditionCard', 'getDeviceConditionCard']) {
        const orig = flow[m];
        if (typeof orig === 'function' && orig.__crashGuarded) {continue;}
        const wrapped = (...args) => {
          if (typeof orig === 'function') {
            if (failedIds.has(`${m}:${args[0]}`)) { return noopCard; }
            try { return orig.apply(flow, args); }
            catch (e) {
              if (failedIds.size < 2000) { failedIds.add(`${m}:${args[0]}`); }
              // WHY(#560 / Bastien diag): the same missing card id was logged on every call
              // (home_mode_changed, capability_value_changed_generic, device_interaction). Log once per
              // method+id, then skip quietly with the noop card.
              const missKey = `${m}:${args[0]}`;
              if (!missingLogged.has(missKey)) {
                if (missingLogged.size < 2000) { missingLogged.add(missKey); } // P3533: mirror failedIds cap
                this.log('[FLOW-GUARD]', m, args[0], e.message, '(further misses for this card are silent)');
              }
              return noopCard;
            }
          }
          const altName = sibling[m];
          const alt = altName && flow[altName];
          // Prefer real sibling (unwrap guarded alias) when Device* is absent.
          if (typeof alt === 'function' && !alt.__flowGuardNoopFn) {
            try {
              const raw = alt.__crashGuarded && typeof alt.__flowGuardOrig === 'function'
                ? alt.__flowGuardOrig
                : alt;
              if (typeof raw === 'function' && !raw.__flowGuardNoopFn) {
                return raw.apply(flow, args);
              }
            } catch (e) {
              // P3045: sibling-path misses are logged once per card id too (was once per event).
              const sk = `${m}>${altName}:${args[0]}`;
              if (!missingLogged.has(sk)) {
                missingLogged.add(sk);
                this.log('[FLOW-GUARD]', m, '->', altName, args[0], e.message, '(logged once)');
              }
              return noopCard;
            }
          }
          if (!missingLogged.has(m)) {
            missingLogged.add(m);
            this.log('[FLOW-GUARD]', m, 'not a function on this SDK - noop (once)');
          }
          return noopCard;
        };
        wrapped.__crashGuarded = true;
        wrapped.__flowGuardOrig = typeof orig === 'function' ? orig : null;
        wrapped.__flowGuardNoopFn = typeof orig !== 'function';
        try { flow[m] = wrapped; } catch (_e) { /* flow methods may be non-writable */ }
      }
    } catch (e) { /* flow guard is best-effort */ }

    // P2774: post-init baseline guard for direct device trigger-card calls (first *_changed
    // value after a device init only sets the baseline).
    try { require('./lib/flow/TriggerGuards').installTriggerCardGuard(this.homey.flow); } catch (_e) { /* soft */ }

    // P3011: expected Zigbee outcomes (unsupported/READ_ONLY/timeout/transient) -> one quiet,
    // rate-limited line; real bugs keep the error-level log.
    let rejectionTriage = null;
    try {
      rejectionTriage = require('./lib/zigbee/RejectionTriage').createTriage({
        log: (...a) => this.log(...a),
        error: (...a) => this.error(...a),
      });
    } catch (_e) { rejectionTriage = null; }
    process.on('unhandledRejection', (reason, promise) => {
      try {
        if (rejectionTriage) { rejectionTriage.handle(reason, promise); } else { this.error('UNHANDLED REJECTION at:', promise, 'reason:', reason); }
      } catch (e) {
        console.error('Error logging unhandledRejection', e);
      }
    });

    process.on('uncaughtException', (err) => {
      try {
        this.error('UNCAUGHT EXCEPTION:', err && (err.stack || err.message || err));
      } catch (e) {
        console.error('Error logging uncaughtException', e);
      }
    });

    if (this._flowCardsRegistered) {
      this.log('[SKIP]  Flow cards already registered');
      return;
    }
    this._flowCardsRegistered = true;

    // WHY(P2586): enable RSS gates only inside Homey app process (not unit-test hosts)
    try { process.env.BOOTBUDGET_LIVE_RSS = '1'; } catch (_e) { /* soft */ }

    this.log('Tuya Unified Zigbee App is initializing...');
    this.log(`[STAT] Mode: ${this.developerDebugMode ? 'DEVELOPER (verbose)' : 'PRODUCTION (minimal logs)'}`);
    this.log(`[BOT] Smart-Adapt: ${this.experimentalSmartAdapt ? 'EXPERIMENTAL (modifies)' : 'READ-ONLY (safe)'}`);

    try {
      this.capabilityManager = new CapabilityManager(this.homey);
      this.log('[OK] CapabilityManager initialized');
    } catch (err) {
      this.error('[WARN] CapabilityManager init failed (non-critical):', err?.message);
    }

    try {
      this.identificationDatabase = new DeviceIdentificationDatabase(this.homey);
      this.log(`[SKIP] ID database deferred (${BootBudget.heapUsedMb()} MB heap) - devices start first`);
    } catch (err) {
      this.error('[WARN] DeviceIdentificationDatabase init failed (non-critical):', err?.message);
    }

    try {
      registerCustomClusters(this);
      this.log('[OK] Custom Zigbee clusters registered');
      // P3011: guard the clusters registered just now too (idempotent)
      try {
        const zclGuard = require('./lib/zigbee/ZclUnsupportedGuard');
        zclGuard.install();
        if (this.homey.settings && this.homey.settings.get('zcl_unsupported_guard') === false) { zclGuard.setEnabled(false); }
        try { if (this.homey.settings && this.homey.settings.get('zcl_tsn_continuity') === false) { require('./lib/zigbee/ZclTsnContinuity').setEnabled(false); } } catch (_e) { /* best-effort */ }
      } catch (_e) { /* best-effort */ }
    } catch (err) {
      this.error('[ERR] Failed to register custom clusters:', err);
    }

    // P3585: optional ZCL frame trace (OFF by default; setting zcl_debug_trace or env ZCL_DEBUG) + diag ring of recent ZCL writes.
    // Inspired by gpmachado setupZclDebug (MIT). Observation only, never touches detection.
    try { require('./lib/diagnostics/ZclFrameTrace').install(this); } catch (_e) { /* best-effort */ }

    try {
      this.flowCardManager = new FlowCardManager(this.homey);
      this.flowCardManager.registerAll();
      this.log('[OK] Flow cards registered');
    } catch (err) {
      this.error('[WARN] FlowCardManager failed (non-critical):', err.message);
    }

    try {
      this.universalFlowLoader = new UniversalFlowCardLoader(this.homey);
      await this.universalFlowLoader.initialize();
      this.log('[OK] Universal Flow Card Loader initialized (sub-capabilities + DP)');
    } catch (err) {
      this.error('[WARN] Universal Flow Loader failed (non-critical):', err.message);
    }

    try {
      this.analytics = new AdvancedAnalytics(this.homey);
      this.log('[SKIP] Analytics insights deferred (boot budget)');
    } catch (err) {
      this.error('[WARN] Analytics failed (non-critical):', err.message);
    }

    try {
      this.discovery = new SmartDeviceDiscovery(this.homey);
      this.log('[SKIP] Smart discovery deferred (boot budget)');
    } catch (err) {
      this.error('[WARN] Discovery failed (non-critical):', err.message);
    }

    try {
      this.optimizer = new PerformanceOptimizer({
        maxCacheSize: BootBudget.adaptiveCacheSize(),
        maxCacheMemory: BootBudget.adaptiveCacheMemory(),
      });
      this.log('[OK] Performance Optimizer initialized');
    } catch (err) { this.error('[WARN] Optimizer failed:', err.message); }

    try {
      this.unknownHandler = new UnknownDeviceHandler(this.homey);
      this.log('[OK] Unknown Device Handler initialized');
    } catch (err) { this.error('[WARN] UnknownHandler failed:', err.message); }

    try {
      this.systemLogsCollector = new SystemLogsCollector(this.homey);
      this.log('[OK] System Logs Collector initialized');
    } catch (err) { this.error('[WARN] SystemLogs failed:', err.message); }

    try {
      this.diagnosticAPI = new DiagnosticAPI(this);
      this.log('[OK] Diagnostic API initialized (MCP-ready)');
    } catch (err) { this.error('[WARN] DiagnosticAPI failed:', err.message); }

    try {
      this.logBuffer = new LogBuffer(this.homey);
      this.log('[OK] LogBuffer initialized (accessible via ManagerSettings)');
    } catch (err) { this.error('[WARN] LogBuffer failed:', err.message); }

    try {
      this.suggestionEngine = new SuggestionEngine(this.homey, this.logBuffer);
      this.log('[OK] SuggestionEngine initialized (non-destructive mode)');
    } catch (err) { this.error('[WARN] SuggestionEngine failed:', err.message); }

    try {
      // P2915: constructed by _ensureOTAManager() on first need (device present / flow card / scan).
      this.log('[SKIP] OTA Update Manager deferred until a device needs it');
    } catch (err) { this.error('[WARN] OTA Manager failed:', err.message); }

    try {
      this.log(`\u{1f4dc} Data sources: ${SourceCredits.getAllSources().length} contributors credited`);
    } catch (err) { this.error('[WARN] SourceCredits failed:', err.message); }

    try {
      this.quirksDatabase = QuirksDatabase;
      this.log('[OK] Quirks Database initialized');
    } catch (err) { this.error('[WARN] Quirks failed:', err.message); }

    try {
      // P2915: created by ensureTuyaUDPDiscovery() only when a WiFi Tuya device exists or first inits.
      this.log('[SKIP] Tuya WiFi UDP discovery deferred until a WiFi device exists');
    } catch (err) {
      this.log('[WARN] Tuya UDP Discovery init failed (non-critical):', err.message);
    }

    try {
      this.sessionManager = new SessionManager();
      this.healthMonitor = new HealthMonitor(this.homey);
      this.sanityFilter = new SanityFilter({ maxDeviation: 0.60 });

      this.sanityFilter.on('discard', ({ deviceId, capability, value, fallback, reason }) => {
        if (this.developerDebugMode) {
          this.log(`[GUARD] [SANITY] Discarded ${capability} spike: ${value} (Fallback: ${fallback}, Reason: ${reason}) for ${deviceId}`);
        }
      });

      this.healthMonitor.on('checkIn', ({ deviceId, status }) => {
        if (status === HealthMonitor.STATUS.DEAD || status === HealthMonitor.STATUS.SILENT) {
          this.log(`[BEAT] [HEALTH] Device ${deviceId} is back online`);
        }
      });

      this.log('[OK] L12-L14 Architectural Layers initialized');
    } catch (err) {
      this.error('[ERR] Failed to initialize architectural layers:', err.message);
    }

    try {
      this.homey.flow.getActionCard('ota_check_updates').registerRunListener(async (args) => {
        this.log('[OTA] Manual check initiated via Flow');
        if (!args.device) return false;
        try {
          // WHY(P2357/P2359): fuse app OTA check with Homey Device Updates UX
          let HDU = null;
          try { HDU = require('./lib/ota/HomeyDeviceUpdates'); } catch { /* optional */ }
          const update = await this._ensureOTAManager()?.checkUpdate(args.device);
          const platform = HDU?.isDeviceUpdatesPlatformReady?.(this.homey);
          const hasNative = HDU?.driverHasNativeFirmwareUpdates?.(args.device) === true;
          const payload = {
            available: !!update?.available,
            newVersion: update?.newVersion,
            platform,
            hasNativeImages: hasNative,
          };
          await this.homey.notifications.createNotification({
            excerpt: HDU?.notificationExcerpt?.(args.device.getName(), payload)
              || (update?.available
                ? `Firmware v${update.newVersion} for ${args.device.getName()} - Settings -> Device Updates.`
                : `${args.device.getName()} is on the latest firmware known to this app.`),
          });
          return true;
        } catch (err) {
          this.error('[OTA] Check failed:', err.message);
          return false;
        }
      });
      this.log('[OK] Registered OTA Update Manual Check flow card');
    } catch (err) {
      this.error('[WARN] Could not register OTA check card:', err.message);
    }

    try {
      this._registerPresenceFlowCards();
      this.log('[OK] Virtual Presence Detection flow cards registered');
    } catch (err) {
      this.error('[WARN] Presence flow cards failed (non-critical):', err.message);
    }

    try {
      this._registerCommunitySmartFlowCards();
      this.log('[OK] Community smart flow cards registered');
    } catch (err) {
      this.error('[WARN] Community smart flow cards failed (non-critical):', err.message);
    }

    try {
      this._registerOtaFlowCards();
      this.log('[OK] OTA flow cards registered');
    } catch (err) {
      this.error('[WARN] OTA flow cards failed (non-critical):', err.message);
    }

    // WHY: Peter #2183 - 93.8 MB + greyed Flows. Let sleepy devices finish
    // onNodeInit before MASTER_ONLY engines, UDP, and catalog scans.
    this._scheduleDeferredMasterFeatures();

    // WHY(P3198 / diag fb5be1fe): log one anonymised line per device (mfr/pid/
    // clusters/DPs) so every diagnostic report carries what is needed.
    try {
      const DDS = require('./lib/diagnostics/DeviceDiagSnapshot');
      this._p3198BootTimer = this.homey.setTimeout(() => {
        this._p3198BootTimer = null;
        try { DDS.dumpAll(this, { reason: 'boot', force: true }); } catch (_e) { /* soft */ }
      }, 90 * 1000);
      this._p3198Interval = this.homey.setInterval(() => {
        try { DDS.dumpAll(this, { reason: 'periodic' }); } catch (_e) { /* soft */ }
      }, DDS.REDUMP_MS);
    } catch (_e) { /* soft */ }

    try {
      const tr = require('./lib/utils/parse-trace');
      const ver = String(this.homey?.manifest?.version || 'na').replace(/[^0-9.]/g, '').slice(0, 16) || 'na';
      tr.phase('oninit-end', ver);
      tr.noteBudget(require('./lib/tuya/DeviceFingerprintDB').runtimeBudgetSnapshot());
    } catch (_) { /* trace only */ }
    this.log(`[OK] Tuya Unified Zigbee App initialized (${BootBudget.heapUsedMb()} MB heap / ${BootBudget.rssUsedMb()} MB rss)`);
    this._clearMigrationQueue();
  }

  _scheduleDeferredMasterFeatures() {
    if (this._heavyInitTimer || this._heavyInitStarted) {return;}
    const delay = BootBudget.DEFER_MS;
    this.log(`[SKIP] Heavy features in ${Math.round(delay / 1000)}s (boot budget)`);
    try {
      this._heavyInitTimer = this.homey.setTimeout(() => {
        this._heavyInitTimer = null;
        this._initDeferredMasterFeatures().catch((err) => {
          this.error('[WARN] Deferred features failed (non-critical):', err.message);
        });
      }, delay);
    } catch (err) {
      this.error('[WARN] Could not schedule deferred features:', err.message);
    }
  }

  _scheduleDeferredMasterFeaturesRetry() {
    if (this._heavyRetryScheduled || this._destroyed) {return;}
    this._heavyRetryScheduled = true;
    const delay = BootBudget.RETRY_MS;
    this.log(`[SKIP] Heavy features retry in ${Math.round(delay / 1000)}s (heap still high)`);
    try {
      this._heavyRetryTimer = this.homey.setTimeout(() => {
        this._heavyRetryTimer = null;
        this._initDeferredMasterFeatures({ retry: true }).catch((err) => {
          this.error('[WARN] Deferred features retry failed (non-critical):', err.message);
        });
      }, delay);
    } catch (err) {
      this.log('[WARN] Could not schedule heavy-feature retry:', err.message);
    }
  }

  async _initDeferredMasterFeatures(opts = {}) {
    if (this._destroyed) {return;}
    const retry = opts.retry === true;
    if (this._heavyInitStarted && !retry) {return;}
    this._heavyInitStarted = true;
    const allowHeavy = BootBudget.shouldStartHeavyFeatures();
    this.log(`[BOOT-BUDGET] deferred pass heap=${BootBudget.heapUsedMb()} MB rss=${BootBudget.rssUsedMb()} MB heavy=${allowHeavy} retry=${retry}`);
    try {
      const Lazy = require('./lib/performance/IntelligentLazyLoad');
      Lazy.trimLazyCacheUnderPressure();
    } catch (_e) { /* soft */ }

    if (!allowHeavy && !retry) {
      this._scheduleDeferredMasterFeaturesRetry();
    }

    if (allowHeavy) {
      try {
        await this.identificationDatabase?.buildDatabase?.();
        this.log('[OK] Intelligent Device Identification Database built');
      } catch (err) {
        this.error('[WARN] Device ID Database build failed (non-critical):', err.message);
      }

      try {
        await this.analytics?.initialize?.();
        this.log('[OK] Advanced Analytics initialized');
      } catch (err) {
        this.error('[WARN] Analytics failed (non-critical):', err.message);
      }

      try {
        await this.discovery?.initialize?.();
        this.log('[OK] Smart Device Discovery initialized');
      } catch (err) {
        this.error('[WARN] Discovery failed (non-critical):', err.message);
      }

      try {
        if (this._countAppDevices() > 0) { this._ensureOTAManager()?.startAutoDiscovery?.(6 * 60 * 60 * 1000); }
        this.log('[OK] OTA Auto-Discovery started (6h interval)');
      } catch (e) {
        this.log('[WARN] OTA Auto-Discovery failed to start (non-critical):', e.message);
      }

      try {
        this.groupManager = new DeviceGroupManager(this.homey);
        await this.groupManager.initialize();
        this.log('[OK] Device Group Manager initialized');
      } catch (err) {
        this.error('[WARN] GroupManager failed (non-critical):', err.message);
      }

      try {
        this.healthDashboard = new DeviceHealthDashboard(this.homey, this.healthMonitor);
        this.log('[OK] Device Health Dashboard initialized');
      } catch (err) {
        this.error('[WARN] HealthDashboard failed (non-critical):', err.message);
      }

      try {
        this.pairingWizard = new AutoDetectionPairingWizard(this.homey);
        this.errorTranslator = new UserFriendlyErrors();
        this.configValidator = new ConfigSchemaValidator();
        this.dpRegistry = new CentralizedDPRegistry();
      } catch (err) {
        this.error('[WARN] Pairing/DP helpers failed (non-critical):', err.message);
      }

      try {
        await this.initializeInsights();
      } catch (err) { this.error('[WARN] Insights failed:', err.message); }

      try {
        if (this._hasWifiLocalDevices()) { await this.ensureTuyaUDPDiscovery(); } else { this.log('[SKIP] Tuya WiFi UDP discovery not started: no WiFi device (starts when one inits)'); }
      } catch (err) {
        this.log('[WARN] Tuya UDP Discovery failed (non-critical):', err.message);
      }
    } else {
      this.log('[SKIP] Skipping catalog/UDP/analytics - heap still high');
    }

    try {
      if (retry && this.featureFlowCards) {
        if (allowHeavy) {
          try { this.scheduleManager?.start?.(); } catch (_e) { /* already started */ }
          try { this.predictiveHealthEngine?.start?.(); } catch (_e) { /* already started */ }
          try { this.homeModeManager?.start?.(); } catch (_e) { /* already started */ }
          try { this.solarElevation?.startObserving?.(); } catch (_e) { /* already started */ }
          if (this.availabilityManager && !this._availabilityStarted) {
            for (const driver of Object.values(this.homey.drivers.getDrivers())) {
              for (const device of driver.getDevices()) {
                this.availabilityManager.registerDevice(device);
              }
            }
            this.availabilityManager.start();
            this._availabilityStarted = true;
          }
          if (!this.liveDataUpdater) {
            try {
              const LiveDataUpdater = require('./lib/dynamic/LiveDataUpdater');
              this.liveDataUpdater = new LiveDataUpdater(this.homey, this.log.bind(this));
              await this.liveDataUpdater.start();
              const FingerprintMatcher = require('./lib/utils/fingerprint-matcher');
              FingerprintMatcher.setOverlayProvider(() => this.liveDataUpdater?.getOverlay?.() || null);
              this.log('[OK] LiveDataUpdater started (retry pass)');
            } catch (err) {
              this.log('[WARN] LiveDataUpdater retry skipped:', err.message);
            }
          }
          this.log('[OK] Deferred feature engines started (retry, heap recovered)');
        }
        await this._scanForPhantomDevices();
        return;
      }

      this.solarElevation = new SolarElevation({ homey: this.homey, logger: this.log.bind(this) });
      this.transitionEngine = new TransitionEngine({ homey: this.homey });
      this.energyHistoryStore = new EnergyHistoryStore(this.homey);
      if (allowHeavy) {
        await this.energyHistoryStore.initialize();
      }
      this.tariffCalculator = new TariffCalculator({ logger: this.log.bind(this) });
      this.scheduleManager = new ScheduleManager(this.homey);
      if (allowHeavy) {this.scheduleManager.start();}
      this.conditionEngine = new ConditionEngine(this.homey);
      this.predictiveHealthEngine = new PredictiveHealthEngine(this.homey);
      if (allowHeavy) {this.predictiveHealthEngine.start();}

      if (allowHeavy) {
        try {
          const LiveDataUpdater = require('./lib/dynamic/LiveDataUpdater');
          this.liveDataUpdater = new LiveDataUpdater(this.homey, this.log.bind(this));
          await this.liveDataUpdater.start();
          const FingerprintMatcher = require('./lib/utils/fingerprint-matcher');
          FingerprintMatcher.setOverlayProvider(() => this.liveDataUpdater?.getOverlay?.() || null);
          this.log('[OK] LiveDataUpdater started (gh-pages feed, 24h cycle)');
        } catch (err) {
          this.error('[WARN] LiveDataUpdater failed (non-critical, local data only):', err.message);
        }
      } else {
        this.log('[SKIP] LiveDataUpdater skipped (heap budget)');
      }

      if (retry && this.featureFlowCards) {
        if (allowHeavy) {
          try { this.scheduleManager?.start?.(); } catch (_e) { /* already started */ }
          try { this.predictiveHealthEngine?.start?.(); } catch (_e) { /* already started */ }
          try { this.homeModeManager?.start?.(); } catch (_e) { /* already started */ }
          try { this.solarElevation?.startObserving?.(); } catch (_e) { /* already started */ }
          if (this.availabilityManager && !this._availabilityStarted) {
            for (const driver of Object.values(this.homey.drivers.getDrivers())) {
              for (const device of driver.getDevices()) {
                this.availabilityManager.registerDevice(device);
              }
            }
            this.availabilityManager.start();
            this._availabilityStarted = true;
          }
          if (!this.liveDataUpdater) {
            try {
              const LiveDataUpdater = require('./lib/dynamic/LiveDataUpdater');
              this.liveDataUpdater = new LiveDataUpdater(this.homey, this.log.bind(this));
              await this.liveDataUpdater.start();
              const FingerprintMatcher = require('./lib/utils/fingerprint-matcher');
              FingerprintMatcher.setOverlayProvider(() => this.liveDataUpdater?.getOverlay?.() || null);
              this.log('[OK] LiveDataUpdater started (retry pass)');
            } catch (err) {
              this.log('[WARN] LiveDataUpdater retry skipped:', err.message);
            }
          }
          this.log('[OK] Deferred feature engines started (retry, heap recovered)');
        }
        await this._scanForPhantomDevices();
        return;
      }

      this.networkTopologyCollector = new NetworkTopologyCollector(this.homey);
      if (allowHeavy && this.solarElevation.startObserving) {
        this.solarElevation.startObserving();
      }

      const DeviceAvailabilityManager = require('./lib/managers/DeviceAvailabilityManager');
      this.availabilityManager = new DeviceAvailabilityManager(this.homey, {
        logger: (...a) => this.log(...a),
      });
      if (allowHeavy) {
        for (const driver of Object.values(this.homey.drivers.getDrivers())) {
          for (const device of driver.getDevices()) {
            this.availabilityManager.registerDevice(device);
          }
        }
        this.availabilityManager.start();
        this._availabilityStarted = true;
      } else {
        this.log('[SKIP] Availability scan skipped (heap budget) - retry later');
      }
      this.homey.on('device.create', (device) => this.availabilityManager.registerDevice(device));

      const SensorSuppressionManager = require('./lib/managers/SensorSuppressionManager');
      this.sensorSuppressionManager = new SensorSuppressionManager(this.homey, {
        logger: (...a) => this.log(...a),
      });

      const PresenceSimulationManager = require('./lib/managers/PresenceSimulationManager');
      this.presenceSimulationManager = new PresenceSimulationManager(this.homey, {
        logger: (...a) => this.log(...a),
      });

      const FeatureFallbackRouter = require('./lib/managers/FeatureFallbackRouter');
      this.featureFallbackRouter = new FeatureFallbackRouter(this.homey, {
        logger: (...a) => this.log(...a),
      });

      const CircadianEngine = require('./lib/managers/CircadianEngine');
      this.circadianEngine = new CircadianEngine(this.homey, {
        solarElevation: this.solarElevation,
        logger: (...a) => this.log(...a),
      });
      // P3067: adaptive lighting - ONE owned app-level 60 s tick for every opted-in light
      // (default ON per device, global kill switch adaptive_lighting_global, no write until next ON).
      try {
        const AdaptiveLightingEngine = require('./lib/lighting/AdaptiveLightingEngine');
        this.adaptiveLightingEngine = new AdaptiveLightingEngine(this.homey, {
          solarElevation: this.solarElevation,
          logger: (...a) => this.log(...a),
        });
        this.adaptiveLightingEngine.start();
      } catch (e) { this.log('[ADAPTIVE] engine not started:', e.message); }
      const MotionCascadeManager = require('./lib/managers/MotionCascadeManager');
      this.motionCascadeManager = new MotionCascadeManager(this.homey, {
        logger: (...a) => this.log(...a),
      });

      const HomeModeManager = require('./lib/managers/HomeModeManager');
      this.homeModeManager = new HomeModeManager(this.homey, {
        solarElevation: this.solarElevation,
        logger: (...a) => this.log(...a),
      });
      if (allowHeavy) {this.homeModeManager.start();}

      // P3016: app-level cards for unknown commands/DPs (registered only when declared)
      try { require('./lib/flow/UnknownCommandFlowCards').register(this.homey, (...a) => this.log(...a)); } catch (_e) { /* non-critical */ }
      this.featureFlowCards = new FeatureFlowCards(this.homey);
      this.featureFlowCards.setSolarElevation(this.solarElevation);
      this.featureFlowCards.setTransitionEngine(this.transitionEngine);
      this.featureFlowCards.setEnergyHistoryStore(this.energyHistoryStore);
      this.featureFlowCards.setTariffCalculator(this.tariffCalculator);
      this.featureFlowCards.setScheduleManager(this.scheduleManager);
      this.featureFlowCards.setConditionEngine(this.conditionEngine);
      this.featureFlowCards.setPredictiveHealthEngine(this.predictiveHealthEngine);
      this.featureFlowCards.setNetworkTopologyCollector(this.networkTopologyCollector);
      this.featureFlowCards.setAvailabilityManager(this.availabilityManager);
      this.featureFlowCards.setSensorSuppressionManager(this.sensorSuppressionManager);
      this.featureFlowCards.setPresenceSimulationManager(this.presenceSimulationManager);
      this.featureFlowCards.setFeatureFallbackRouter(this.featureFallbackRouter);
      this.featureFlowCards.setCircadianEngine(this.circadianEngine);
      this.featureFlowCards.setMotionCascadeManager(this.motionCascadeManager);
      this.featureFlowCards.setHomeModeManager(this.homeModeManager);
      this.featureFlowCards.registerAll();

      // P2563 - Soft Daylight Fade + Lamp Mesh Occupancy hub (MASTER_ONLY)
      if (allowHeavy) {
        try {
          const SmartGatewayFeatureHub = require('./lib/features/SmartGatewayFeatureHub');
          this.smartGatewayHub = new SmartGatewayFeatureHub(this).start();
          this.log('[SmartGateway] Soft Daylight Fade + Lamp Mesh Occupancy ready');
        } catch (hubErr) {
          this.error('[SmartGateway] hub failed (non-critical):', hubErr.message);
        }
      }

      this.log('[OK] Feature modules and flow cards initialized (deferred)');
      try { BootBudget.maybeGc(); } catch (_e) { /* best-effort */ }
      await this._scanForPhantomDevices();
    } catch (err) {
      this.error('[WARN] Feature modules failed (non-critical):', err.message);
    }
  }

  async _clearMigrationQueue() {
    try {
      await this.homey.settings.set('__migration_queue__', []);
    } catch (err) { /* non-critical */ }
  }

  async processMigrations() {
    try {
      this.log('[MIGRATION-WORKER] [SYNC] Starting...');
      const processed = await processMigrationQueue(this.homey);
      this.log(`[MIGRATION-WORKER] [OK] Processed ${processed} migrations`);
      const fixResults = await EmergencyDeviceFix.runAll(this.homey);
      this.log(`[EMERGENCY-FIX] [OK] Fixed: migrations=${fixResults.migrationFixed}, devices=${fixResults.devicesFixed}`);
    } catch (err) {
      this.error('[MIGRATION-WORKER] [ERR] Error:', err.message);
    }
  }

  async _scanForPhantomDevices() {
    try {
      this.log('[PHANTOM-SCAN] [SCAN] Scanning for phantom sub-devices...');
      const drivers = this.homey.drivers.getDrivers();
      let phantomCount = 0;
      let realCount = 0;
      const noSubDeviceDrivers = [
        'climate_sensor', 'motion_sensor', 'contact_sensor', 'water_leak_sensor',
        'smoke_sensor', 'gas_sensor', 'co_sensor', 'plug_smart', 'plug_energy_monitor',
        'bulb_dimmable', 'bulb_rgb', 'bulb_rgbw', 'bulb_white', 'bulb_tunable_white',
        'led_strip', 'radiator_valve', 'thermostat'
      ];
      for (const driver of Object.values(drivers)) {
        const driverId = driver.id || '';
        const devices = driver.getDevices() || [];
        for (const device of devices) {
          try {
            const data = device.getData?.() || {};
            const hasSubDeviceId = data.subDeviceId !== undefined;
            const isNoSubDeviceDriver = noSubDeviceDrivers.some(d => driverId.includes(d));
            if (hasSubDeviceId && isNoSubDeviceDriver) {
              phantomCount++;
              if (typeof device.setUnavailable === 'function') {
                device.setUnavailable(`[WARN] ${localMsg(device, 'phantom', 'Phantom device. Please delete it manually.')}`).catch(() => {});
              }
            } else {
              realCount++;
            }
          } catch (err) { /* skip */ }
        }
      }
      if (phantomCount > 0) {
        this.log(`[PHANTOM-SCAN] [WARN] Found ${phantomCount} phantom devices - marked unavailable`);
      } else {
        this.log(`[PHANTOM-SCAN] [OK] No phantom devices (${realCount} OK)`);
        // P3213 (diag fb5be1fe/8742e6bd): 0 app devices while a user reports a paired device = it was adopted by Homey's generic Zigbee driver or another app
        if (realCount === 0) this.log('[PHANTOM-SCAN] [INFO] 0 devices in this app: a device reported as paired is most likely bound to the generic Zigbee driver or another app (couple not matched at pairing)');
      }
    } catch (err) { this.error('[PHANTOM-SCAN] Error:', err.message); }
  }

  async onDiagnostic() {
    this.log('[STAT] Generating diagnostic report...');
    try {
      const systemLogsReport = await this.systemLogsCollector.formatForDiagnosticReport();
      const report = [
        '===============================================',
        '[STAT] UNIVERSAL TUYA ZIGBEE - DIAGNOSTIC REPORT',
        '===============================================',
        `Generated: ${new Date().toISOString()}`,
        `App: ${this.homey.manifest.id} v${this.homey.manifest.version}`,
        systemLogsReport,
        '==============================================='
      ].join('\n');
      return report;
    } catch (err) {
      return `Error generating diagnostic report: ${err.message}`;
    }
  }

  /** P2915: number of devices across all drivers (0 on any SDK error). */
  _countAppDevices() {
    try { return Object.values(this.homey.drivers.getDrivers()).reduce((n, d) => n + ((d.getDevices && d.getDevices()) || []).length, 0); } catch (_e) { return 0; }
  }

  /** P2915: true when at least one WiFi (Tuya local) device is paired. */
  _hasWifiLocalDevices() {
    try {
      return Object.entries(this.homey.drivers.getDrivers())
        .some(([id, d]) => /^wifi_|_wifi(_|$)/.test(id) && ((d.getDevices && d.getDevices()) || []).length > 0);
    } catch (_e) { return false; }
  }

  /** P2915: lazy OTA manager; null (never throws) if it cannot be built. */
  _ensureOTAManager() {
    if (this.otaManager) { return this.otaManager; }
    if (this._otaManagerFailed) { return null; }
    try {
      const OTAUpdateManager = loadOTAUpdateManager();
      this.otaManager = new OTAUpdateManager(this.homey);
      this.log('[OK] OTA Update Manager initialized (on first need)');
    } catch (err) {
      this._otaManagerFailed = true;
      this.error('[WARN] OTA Manager failed:', err.message);
    }
    return this.otaManager || null;
  }

  /** P2915: create + start Tuya WiFi UDP discovery once; WiFi devices call this from onInit. */
  async ensureTuyaUDPDiscovery() {
    if (this._tuyaUDPDiscoveryStarted) { return this._tuyaUDPDiscovery; }
    this._tuyaUDPDiscoveryStarted = true;
    try {
      if (!this._tuyaUDPDiscovery) {
        const TuyaUDPDiscovery = loadTuyaUDPDiscovery();
        this._tuyaUDPDiscovery = new TuyaUDPDiscovery({ log: this.log.bind(this) });
      }
      if (this._tuyaUDPDiscovery && typeof this._tuyaUDPDiscovery.start === 'function') {
      const updateDeviceIP = async (info) => {
        // P3072b: bounded, rate-limited rebind (all IP keys + live client); old loop kept as fallback
        try {
          if (!this._lanRebindRouter) {
            const { LanRebindRouter } = require('./lib/wifi/LanRebindRouter');
            this._lanRebindRouter = new LanRebindRouter({
              listDevices: () => Object.values(this.homey.drivers.getDrivers()).flatMap((d) => d.getDevices() || []),
              log: this.log.bind(this),
            });
          }
          await this._lanRebindRouter.handle(info);
          return;
        } catch (e) {
          this.log('[LAN-REBIND] router unavailable, legacy path:', e && e.message);
        }
        try {
          const drivers = Object.values(this.homey.drivers.getDrivers());
          for (const driver of drivers) {
            const devices = driver.getDevices() || [];
            for (const device of devices) {
              const settings = device.getSettings();
              if (settings && settings.device_id === info.deviceId) {
                const currentIp = settings.ip || settings.ip_address || settings.device_ip;
                if (currentIp !== info.ip) {
                  this.log(`[SYNC] [SMART-HEAL] IP change: ${currentIp || '-'} -> ${info.ip}`);
                  await device.setSettings({ ip: info.ip, ip_address: info.ip }).catch((e) => this.error('[SMART-HEAL] Settings update failed', e));
                }
              }
            }
          }
        } catch (err) {
          this.error('[SMART-HEAL] Error updating IP:', err.message);
        }
      };
      this._tuyaUDPDiscovery.on('device-updated', updateDeviceIP);
      this._tuyaUDPDiscovery.on('device-found', updateDeviceIP);
      await this._tuyaUDPDiscovery.start();
      this.log('[OK] Tuya WiFi UDP Discovery started (ports 6666/6667/6668/7000)');
    }
    } catch (err) {
      this.log('[WARN] Tuya UDP Discovery failed (non-critical):', err.message);
    }
    return this._tuyaUDPDiscovery;
  }

  getOTAManager() { return this._ensureOTAManager(); }
  getQuirksDatabase() { return this.quirksDatabase; }

  // v9.1.0: Getters for new feature modules (Ideas #41, #44, #86, #87, #98, #99)
  getGroupManager() { return this.groupManager; }
  getHealthDashboard() { return this.healthDashboard; }
  getPairingWizard() { return this.pairingWizard; }
  getErrorTranslator() { return this.errorTranslator; }
  getConfigValidator() { return this.configValidator; }
  getDPRegistry() { return this.dpRegistry; }

  // ===========================================================================
  // Community smart features (Daylight Atmosphere / Path Light / Dawn / Dusk)
  // Flow card IDs keep legacy hue_* keys so existing Homey flows do not break.
  // UI titles are brand-free - see config/architecture/smart-features-ssot.json
  // ===========================================================================

  async _hueSetLight(light, { onoff, dim, temperature } = {}) {
    const set = async (cap, value) => {
      if (value === undefined || !light.hasCapability?.(cap)) {return;}
      const safe = light.safeSetCapabilityValue?.bind(light);
      if (safe) {await safe(cap, value).catch(() => {});}
      else {await light.setCapabilityValue?.(cap, value).catch(() => {});}
    };
    if (onoff !== undefined) {await set('onoff', onoff);}
    if (dim !== undefined) {await set('dim', dim);}
    if (temperature !== undefined) {
      if (light.hasCapability?.('light_temperature')) {await set('light_temperature', temperature);}
      else if (light.hasCapability?.('light_color_temp')) {await set('light_color_temp', temperature);}
    }
  }

  _hueCircadianCurve(date = new Date(), lux = null) {
    try {
      const DaylightAtmosphere = require('./lib/features/DaylightAtmosphere');
      const curve = DaylightAtmosphere.compute({
        date,
        solar: this.solarElevation,
        lux,
      });
      return { dim: curve.dim, temperature: curve.temperature, kelvin: curve.kelvin, source: curve.source };
    } catch {
      const h = date.getHours() + date.getMinutes() / 60;
      if (h < 5) {return { dim: 0.1, temperature: 1.0 };}
      if (h < 8) {return { dim: 0.3, temperature: 0.75 };}
      if (h < 17) {return { dim: 1.0, temperature: 0.15 };}
      if (h < 21) {return { dim: 0.5, temperature: 0.7 };}
      return { dim: 0.2, temperature: 0.95 };
    }
  }

  /** @deprecated alias - use _registerCommunitySmartFlowCards */
  _registerHueStyleFlowCards() {
    return this._registerCommunitySmartFlowCards();
  }

  _registerCommunitySmartFlowCards() {
    // -- Path Light (motion) -------------------------------------------------
    this.homey.flow.getActionCard('hue_motion_lighting')
      .registerRunListener(async (args) => {
        const { motion_sensor: sensor, light, brightness = 80, timeout = 5, lux_threshold = 0, quiet_start, quiet_end } = args;
        if (!sensor || !light) {return false;}

        if (quiet_start && quiet_end && /^\d{1,2}:\d{2}$/.test(quiet_start) && /^\d{1,2}:\d{2}$/.test(quiet_end)) {
          const QuietHoursGuard = require('./lib/features/QuietHoursGuard');
          if (QuietHoursGuard.isInQuietHours(quiet_start, quiet_end)) {
            this.log(`[PATH-LIGHT] skipped: quiet hours ${quiet_start}-${quiet_end}`);
            return false;
          }
        }

        let lux = null;
        if (sensor.hasCapability?.('measure_luminance')) {
          lux = sensor.getCapabilityValue?.('measure_luminance');
          if (lux_threshold > 0 && typeof lux === 'number' && lux >= lux_threshold) {
            this.log(`[PATH-LIGHT] skipped: lux ${lux} >= ${lux_threshold}`);
            return false;
          }
        }
        if (sensor.hasCapability?.('alarm_motion')) {
          const motion = sensor.getCapabilityValue?.('alarm_motion');
          if (motion === false) {return false;}
        }

        // Seed Room Balance lux for Solar Sync on this light
        if (typeof lux === 'number') {
          light.setStoreValue?.('room_balance_lux', lux).catch(() => {});
        }

        const curve = this._hueCircadianCurve(new Date(), typeof lux === 'number' ? lux : null);
        const NightPathBias = require('./lib/features/NightPathBias');
        let dim = Math.max(1, Math.min(100, brightness)) / 100;
        dim = NightPathBias.applyNightBias(dim, this);
        await this._hueSetLight(light, {
          onoff: true,
          dim,
          temperature: curve.temperature,
        });
        this.log(`[PATH-LIGHT] ${light.getName?.()} ON ${Math.round(dim * 100)}% CT=${curve.temperature}`);

        this.homey.clearTimeout?.(light._hueMotionTimer);
        light._hueMotionTimer = this.homey.setTimeout(async () => {
          await this._hueSetLight(light, { onoff: false });
          this.log(`[PATH-LIGHT] ${light.getName?.()} OFF after ${timeout} min`);
        }, Math.max(1, timeout) * 60 * 1000);
        return true;
      });

    // -- Solar Sync apply (legacy id hue_circadian_apply) ---------------------
    this.homey.flow.getActionCard('hue_circadian_apply')
      .registerRunListener(async (args) => {
        const { light } = args;
        if (!light) {return false;}
        const lux = light.getStoreValue?.('room_balance_lux');
        const curve = this._hueCircadianCurve(new Date(), typeof lux === 'number' ? lux : null);
        await this._hueSetLight(light, { onoff: true, dim: curve.dim, temperature: curve.temperature });
        this.log(`[SOLAR-SYNC] ${light.getName?.()}: dim=${curve.dim} temp=${curve.temperature} (${curve.source || 'ssot'})`);
        return true;
      });

    // -- Dawn Ramp (P2564 - SoftDaylightFade full ease engine) ---------------
    this.homey.flow.getActionCard('hue_wakeup')
      .registerRunListener(async (args) => {
        const { light, ramp_minutes: duration = 15, target = 100 } = args;
        if (!light) {return false;}
        const SoftDaylightFade = require('./lib/features/SoftDaylightFade');
        const targetDim = Math.max(10, Math.min(100, target)) / 100;
        SoftDaylightFade.startDawnRamp(this, light, {
          minutes: Math.max(1, Number(duration) || 15),
          targetDim,
        });
        this.log(`[DAWN-RAMP] start ${light.getName?.()} -> ${Math.round(targetDim * 100)}%`);
        return true;
      });

    // -- Dusk Fade (P2564 - SoftDaylightFade) --------------------------------
    this.homey.flow.getActionCard('hue_sleep')
      .registerRunListener(async (args) => {
        const { light, ramp_minutes: duration = 15 } = args;
        if (!light) {return false;}
        const SoftDaylightFade = require('./lib/features/SoftDaylightFade');
        SoftDaylightFade.startDuskFade(this, light, {
          minutes: Math.max(1, Number(duration) || 15),
        });
        this.log(`[DUSK-FADE] start ${light.getName?.()}`);
        return true;
      });

    // -- Scene Slots ---------------------------------------------------------
    this.homey.flow.getActionCard('scene_capture')
      .registerRunListener(async (args) => {
        const { light, slot = 1 } = args;
        if (!light) {return false;}
        const scene = {
          onoff: light.getCapabilityValue?.('onoff'),
          dim: light.getCapabilityValue?.('dim'),
          temperature: light.getCapabilityValue?.('light_temperature')
            ?? light.getCapabilityValue?.('light_color_temp'),
          capturedAt: Date.now(),
        };
        await light.setStoreValue?.(`hue_scene_${slot}`, scene).catch(() => {});
        this.log(`[SCENE-SLOT] captured ${slot} for ${light.getName?.()}`);
        return true;
      });

    this.homey.flow.getActionCard('scene_apply')
      .registerRunListener(async (args) => {
        const { light, slot = 1 } = args;
        if (!light) {return false;}
        const scene = await light.getStoreValue?.(`hue_scene_${slot}`);
        if (!scene) {
          this.log(`[SCENE-SLOT] empty slot ${slot} for ${light.getName?.()}`);
          return false;
        }
        await this._hueSetLight(light, {
          onoff: scene.onoff !== false,
          dim: scene.dim,
          temperature: scene.temperature,
        });
        this.log(`[SCENE-SLOT] applied ${slot} to ${light.getName?.()}`);
        return true;
      });

    // -- Soft Fade -----------------------------------------------------------
    this.homey.flow.getActionCard('dim_to_level')
      .registerRunListener(async (args) => {
        const { light, target = 50, ramp_minutes: duration = 5 } = args;
        if (!light) {return false;}
        const targetDim = Math.max(0, Math.min(100, target)) / 100;
        const current = light.getCapabilityValue?.('dim');
        const startDim = typeof current === 'number' && current >= 0 ? current : 0;
        if (duration <= 0) {
          await this._hueSetLight(light, { onoff: targetDim > 0, dim: targetDim });
          return true;
        }
        const steps = Math.max(5, Math.min(30, Math.ceil(duration * 2)));
        const stepMs = (duration * 60 * 1000) / steps;
        this.homey.clearInterval?.(light._hueWakeupTimer);
        let step = 0;
        if (targetDim > 0 && startDim === 0) {await this._hueSetLight(light, { onoff: true, dim: 0.01 });}
        light._hueWakeupTimer = this.homey.setInterval(async () => {
          step++;
          const dim = startDim + (targetDim - startDim) * (step / steps);
          await this._hueSetLight(light, { dim: Math.round(Math.max(0.01, dim) * 100) / 100 });
          if (step >= steps) {
            this.homey.clearInterval?.(light._hueWakeupTimer);
            light._hueWakeupTimer = null;
            if (targetDim === 0) {await this._hueSetLight(light, { onoff: false });}
            this.log(`[SOFT-FADE] done ${light.getName?.()}: ${targetDim * 100}%`);
          }
        }, stepMs);
        return true;
      });

    // -- Next Scene Slot -----------------------------------------------------
    this.homey.flow.getActionCard('scene_cycle')
      .registerRunListener(async (args) => {
        const { light, slots = 3 } = args;
        if (!light) {return false;}
        const count = Math.max(1, Math.min(5, slots));
        const current = (await light.getStoreValue?.('hue_scene_cycle_pos')) || 0;
        const next = (current % count) + 1;
        const scene = await light.getStoreValue?.(`hue_scene_${next}`);
        await light.setStoreValue?.('hue_scene_cycle_pos', next).catch(() => {});
        if (!scene) {
          this.log(`[SCENE-SLOT] cycle empty ${next} for ${light.getName?.()}`);
          return false;
        }
        await this._hueSetLight(light, {
          onoff: scene.onoff !== false,
          dim: scene.dim,
          temperature: scene.temperature,
        });
        this.log(`[SCENE-SLOT] cycle ${next}/${count} -> ${light.getName?.()}`);
        return true;
      });

    // -- Cover Setpoint ------------------------------------------------------
    this.homey.flow.getActionCard('cover_set_position')
      .registerRunListener(async (args) => {
        const { cover, position = 50 } = args;
        if (!cover) {return false;}
        const target = Math.max(0, Math.min(100, position)) / 100;
        const set = cover.safeSetCapabilityValue?.bind(cover);
        if (cover.hasCapability?.('windowcoverings_set')) {
          if (set) {await set('windowcoverings_set', target).catch(() => {});}
          else {await cover.setCapabilityValue?.('windowcoverings_set', target).catch(() => {});}
          this.log(`[COVER] ${cover.getName?.()} -> ${position}%`);
          return true;
        }
        this.log(`[COVER] ${cover.getName?.()} missing windowcoverings_set`);
        return false;
      });

    // -- Curtain limit calibration (Tuya DP16) -------------------------------
    this.homey.flow.getActionCard('cover_limit_calibration')
      .registerRunListener(async (args) => {
        const { cover, command } = args;
        if (!cover || !command) {return false;}
        const DP16 = { set_upper: 0, set_lower: 1, delete_upper: 2, delete_lower: 3, remove_all: 4 };
        const value = DP16[command];
        if (value === undefined) {return false;}
        try {
          if (typeof cover._sendTuyaDP === 'function') {
            await cover._sendTuyaDP(16, value, 'enum');
            this.log(`[CURTAIN] DP16 '${command}' (${value}) -> ${cover.getName?.()}`);
            return true;
          }
          this.log(`[CURTAIN] ${cover.getName?.()} no _sendTuyaDP`);
          return false;
        } catch (err) {
          this.error('[CURTAIN] DP16 failed:', err.message);
          return false;
        }
      });

    // -- All Lights Off ------------------------------------------------------
    this.homey.flow.getActionCard('hue_all_off')
      .registerRunListener(async () => {
        let count = 0;
        try {
          const drivers = Object.values(this.homey.drivers?.getDrivers?.() || {});
          for (const driver of drivers) {
            for (const device of driver.getDevices?.() || []) {
              const isLight = device.getClass?.() === 'light'
                || (device.hasCapability?.('dim') && device.hasCapability?.('onoff'));
              if (!isLight) {continue;}
              await this._hueSetLight(device, { onoff: false });
              count++;
            }
          }
        } catch (err) {
          this.error('[ALL-OFF] error:', err.message);
        }
        this.log(`[ALL-OFF] ${count} lights`);
        return true;
      });

    // -- P2563 Soft Daylight Fade + Lamp Mesh Occupancy (branding-free) ------
    this._registerSmartGatewayFlowCards();
  }

  /**
   * P2563/P2564 - Soft Daylight / Lamp Mesh / Soft Ambient Sync flow cards.
   * WHY: full Homey-feasible gateway smart features without commercial UI names.
   */
  _ensureSmartGatewayHub() {
    if (this.smartGatewayHub) return this.smartGatewayHub;
    const SmartGatewayFeatureHub = require('./lib/features/SmartGatewayFeatureHub');
    this.smartGatewayHub = new SmartGatewayFeatureHub(this).start();
    return this.smartGatewayHub;
  }

  _registerSmartGatewayFlowCards() {
    const soft = (fn) => {
      try { fn(); } catch (err) { this.error?.('[SmartGateway] card wire:', err.message); }
    };

    soft(() => {
      this.homey.flow.getActionCard('soft_daylight_fade_start')
        .registerRunListener(async (args) => {
          const light = args.light;
          if (!light) return false;
          const minutes = Math.max(5, Math.min(120, Number(args.minutes) || 30));
          const plan = this._ensureSmartGatewayHub().startSoftDaylightFade(light, { minutes });
          this.log(`[SOFT-DAYLIGHT] ${light.getName?.()} fade ${minutes}min steps=${plan?.steps?.length || 0}`);
          return !!plan;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('soft_daylight_fade_stop')
        .registerRunListener(async (args) => {
          if (!args.light) return false;
          this.smartGatewayHub?.stopSoftDaylightFade?.(args.light);
          return true;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('soft_daylight_fade_enable_auto')
        .registerRunListener(async (args) => {
          if (!args.light) return false;
          const ok = this._ensureSmartGatewayHub().enableSoftDaylightAuto(args.light, {
            intervalMinutes: Number(args.interval_minutes) || 5,
          });
          this.log(`[SOFT-DAYLIGHT] auto ON ${args.light.getName?.()}`);
          return !!ok;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('soft_daylight_fade_disable_auto')
        .registerRunListener(async (args) => {
          if (!args.light) return false;
          this._ensureSmartGatewayHub().disableSoftDaylightAuto(args.light);
          return true;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('lamp_mesh_occupancy_enroll')
        .registerRunListener(async (args) => {
          const zone = String(args.zone || 'living').slice(0, 64);
          const lights = [args.light_a, args.light_b, args.light_c].filter(Boolean);
          if (lights.length < 2) {
            this.log('[LAMP-MESH] need >=2 lights');
            return false;
          }
          const res = this._ensureSmartGatewayHub().enrollMeshZone(zone, lights);
          this.log(`[LAMP-MESH] enrolled zone=${res.zoneId} lights=${res.lightCount}`);
          return res.lightCount >= 2;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('lamp_mesh_occupancy_auto_enroll')
        .registerRunListener(async (args) => {
          const zone = String(args.zone || 'home').slice(0, 64);
          const res = this._ensureSmartGatewayHub().autoEnrollMesh(zone, {
            max: Number(args.max_lights) || 6,
          });
          this.log(`[LAMP-MESH] auto-enroll zone=${res.zoneId} lights=${res.lightCount}`);
          return res.lightCount >= 2;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('lamp_mesh_occupancy_enroll_sensor')
        .registerRunListener(async (args) => {
          if (!args.sensor) return false;
          const zone = String(args.zone || 'living').slice(0, 64);
          const res = this._ensureSmartGatewayHub().enrollMeshSensors(zone, [args.sensor]);
          this.log(`[LAMP-MESH] sensor -> zone=${res.zoneId}`);
          return true;
        });
    });

    soft(() => {
      this.homey.flow.getConditionCard('lamp_mesh_zone_is_occupied')
        .registerRunListener(async (args) => {
          const zone = String(args.zone || 'living').slice(0, 64);
          return this._ensureSmartGatewayHub().isMeshOccupied(zone);
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('soft_ambient_sync_apply')
        .registerRunListener(async (args) => {
          const lights = [args.light_a, args.light_b, args.light_c].filter(Boolean);
          const res = this._ensureSmartGatewayHub().applySoftAmbient(lights, {
            hue: Number(args.hue),
            saturation: Number(args.saturation),
            dim: Number(args.dim),
          });
          this.log(`[SOFT-AMBIENT] applied=${res.applied} skip=${res.skipped || 'none'}`);
          return res.applied > 0;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('soft_ambient_sync_stop')
        .registerRunListener(async () => {
          this.smartGatewayHub?.stopSoftAmbient?.();
          return true;
        });
    });

    soft(() => {
      this.homey.flow.getTriggerCard('lamp_mesh_occupancy_changed');
    });

    // -- P2565 - multi-vendor unbranded gateway features ---------------------
    soft(() => {
      this.homey.flow.getActionCard('soft_device_link_enroll')
        .registerRunListener(async (args) => {
          if (!args.source || !args.light_a) return false;
          const res = this._ensureSmartGatewayHub().enrollDeviceLink({
            source: args.source,
            targets: [args.light_a, args.light_b].filter(Boolean),
            mode: args.mode || 'toggle',
          });
          this.log(`[SOFT-LINK] ${res?.linkId} targets=${res?.targets}`);
          return !!res;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('lux_adaptive_dim_enroll')
        .registerRunListener(async (args) => {
          if (!args.light) return false;
          const res = this._ensureSmartGatewayHub().enrollLuxAdaptive(
            args.light,
            args.lux_sensor || null,
          );
          this.log(`[LUX-DIM] enrolled ${args.light.getName?.()}`);
          return !!res;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('mirror_light_sync_enroll')
        .registerRunListener(async (args) => {
          if (!args.master || !args.follower_a) return false;
          const res = this._ensureSmartGatewayHub().enrollMirror(
            args.master,
            [args.follower_a, args.follower_b].filter(Boolean),
          );
          this.log(`[MIRROR] followers=${res?.followers}`);
          return !!res;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('welcome_home_soft_enroll')
        .registerRunListener(async (args) => {
          const lights = [args.light_a, args.light_b].filter(Boolean);
          if (!lights.length) return false;
          const res = this._ensureSmartGatewayHub().enrollWelcome(
            String(args.zone || 'home'),
            lights,
          );
          this.log(`[WELCOME-HOME] zone=${res.zoneId} lights=${res.lights}`);
          return res.lights > 0;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('absence_energy_soft_enroll')
        .registerRunListener(async (args) => {
          const devices = [args.device_a, args.device_b].filter(Boolean);
          if (!devices.length) return false;
          const res = this._ensureSmartGatewayHub().enrollAbsence(
            String(args.zone || 'home'),
            devices,
            { mode: args.mode || 'dim' },
          );
          this.log(`[ABSENCE-ENERGY] zone=${res.zoneId} devices=${res.devices}`);
          return res.devices > 0;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('staggered_leave_off')
        .registerRunListener(async (args) => {
          const res = this._ensureSmartGatewayHub().staggeredLeaveOff(null, {
            staggerMs: Number(args.stagger_ms) || 180,
          });
          this.log(`[LEAVE-OFF] scheduled=${res.scheduled} stagger=${res.staggerMs}ms`);
          return res.scheduled > 0;
        });
    });

    // -- P2566 - more improvement vectors ------------------------------------
    soft(() => {
      this.homey.flow.getConditionCard('quiet_hours_is_active')
        .registerRunListener(async (args) => {
          return this._ensureSmartGatewayHub().isInQuietHours(
            args.quiet_start || '22:00',
            args.quiet_end || '07:00',
          );
        });
    });

    soft(() => {
      this.homey.flow.getConditionCard('night_path_is_active')
        .registerRunListener(async () => {
          const NightPathBias = require('./lib/features/NightPathBias');
          return NightPathBias.isNightMode(this);
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('contact_entry_soft_enroll')
        .registerRunListener(async (args) => {
          if (!args.contact || !args.light_a) return false;
          const res = this._ensureSmartGatewayHub().enrollContactEntry(
            args.contact,
            [args.light_a, args.light_b].filter(Boolean),
            { quietStart: args.quiet_start || null, quietEnd: args.quiet_end || null },
          );
          this.log(`[CONTACT-ENTRY] lights=${res?.lights}`);
          return !!res;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('shade_daylight_soft_enroll')
        .registerRunListener(async (args) => {
          if (!args.cover) return false;
          const ok = this._ensureSmartGatewayHub().enrollShadeDaylight(args.cover);
          this.log(`[SHADE-DAYLIGHT] enrolled ${args.cover.getName?.()}`);
          return !!ok;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('peak_load_soft_shed_enroll')
        .registerRunListener(async (args) => {
          if (!args.meter || !args.light_a) return false;
          const res = this._ensureSmartGatewayHub().enrollPeakShed(
            args.meter,
            [args.light_a, args.light_b].filter(Boolean),
            { thresholdW: Number(args.threshold_w) || 2500 },
          );
          this.log(`[PEAK-SHED] lights=${res.lights} thr=${res.thresholdW}W`);
          return res.lights > 0;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('idle_auto_off_soft_enroll')
        .registerRunListener(async (args) => {
          if (!args.light) return false;
          const res = this._ensureSmartGatewayHub().enrollIdleAutoOff(args.light, {
            idleMinutes: Number(args.idle_minutes) || 30,
          });
          this.log(`[IDLE-AUTO-OFF] ${args.light.getName?.()} ${res?.idleMinutes}m`);
          return !!res;
        });
    });

    // -- P2567/P2568 - 200-vector Soft Feature catalog (finalize end-to-end) -
    soft(() => {
      this.homey.flow.getActionCard('soft_feature_enable')
        .registerRunListener(async (args) => {
          const id = String(args.feature_id || '').trim();
          if (!id) return false;
          const res = this._ensureSmartGatewayHub().enableSoftFeature(id, {});
          this.log(`[SOFT-FEATURE] enable ${id} ok=${res.ok} type=${res.type || '?'}`);
          return !!res.ok;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('soft_feature_disable')
        .registerRunListener(async (args) => {
          const id = String(args.feature_id || '').trim();
          if (!id) return false;
          const ok = this._ensureSmartGatewayHub().disableSoftFeature(id);
          this.log(`[SOFT-FEATURE] disable ${id} ok=${ok}`);
          return ok;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('soft_feature_enable_family')
        .registerRunListener(async (args) => {
          const family = String(args.family || '').trim();
          if (!family) return false;
          const res = this._ensureSmartGatewayHub().enableSoftFeatureFamily(family, {}, { apply: false });
          this.log(`[SOFT-FEATURE] family ${family} enabled=${res.enabled}/${res.total}`);
          return !!res.ok && res.enabled > 0;
        });
    });

    soft(() => {
      this.homey.flow.getActionCard('soft_feature_enable_all')
        .registerRunListener(async () => {
          const res = this._ensureSmartGatewayHub().enableAllSoftFeatures({}, { apply: false });
          this.log(`[SOFT-FEATURE] enableAll ${res.enabled}/${res.total}`);
          return !!res.ok && res.enabled >= 200;
        });
    });

    soft(() => {
      this.homey.flow.getConditionCard('soft_feature_count_is')
        .registerRunListener(async (args) => {
          const min = Math.max(1, Number(args.min) || 200);
          return this._ensureSmartGatewayHub().softFeatureCount() >= min;
        });
    });

    soft(() => {
      this.homey.flow.getConditionCard('soft_feature_is_enabled')
        .registerRunListener(async (args) => {
          const id = String(args.feature_id || '').trim();
          if (!id) return false;
          return this._ensureSmartGatewayHub().isSoftFeatureEnabled(id);
        });
    });
  }

  // ===========================================================================
  // v9.0.378: OTA flow cards (condition + manual discovery action)
  // ===========================================================================
  _registerOtaFlowCards() {
    this.homey.flow.getConditionCard('ota_has_update')
      .registerRunListener(async (args) => {
        try {
          const device = args.device;
          if (!device || !this._ensureOTAManager()) {return false;}
          const id = device.getData?.()?.id;
          return !!(id && this.otaManager.discoveredUpdates?.has(id));
        } catch (err) { return false; }
      });

    this.homey.flow.getActionCard('ota_run_discovery')
      .registerRunListener(async () => {
        try {
          if (!this._ensureOTAManager()) {return false;}
          await this.otaManager.runFullDiscoveryScan();
          return true;
        } catch (err) {
          this.error('[OTA] discovery failed:', err.message);
          return false;
        }
      });
  }

  /**
   * v9.1.0: Register app-level flow card listeners for Virtual Presence Detection.
   * These complement the driver-level listeners in PresenceDetectorDriver.
   */
  _registerPresenceFlowCards() {
    // Condition: Any room is occupied
    this.homey.flow.getConditionCard('virtual_presence_any_room_occupied')
      .registerRunListener(async (args) => {
        try {
          const driver = this.homey.drivers.getDriver('presence_detector');
          if (!driver) return false;
          const devices = driver.getDevices() || [];
          return devices.some(d => typeof d.isPresent === 'function' && d.isPresent());
        } catch (err) {
          return false;
        }
      });

    // P2556 - Provenance conditions: measured | estimated | calculated
    this._registerTelemetryProvenanceFlowCards();

    // Action: Force clear ALL rooms
    this.homey.flow.getActionCard('virtual_presence_force_clear_all')
      .registerRunListener(async () => {
        try {
          const driver = this.homey.drivers.getDriver('presence_detector');
          if (!driver) return false;
          const devices = driver.getDevices() || [];
          for (const device of devices) {
            if (typeof device.forceClear === 'function') {
              await device.forceClear();
            }
          }
          return true;
        } catch (err) {
          this.error('[PRESENCE] Force clear all failed:', err.message);
          return false;
        }
      });
  }

  /**
   * P2556 - Flow cards that distinguish measured vs intelligent estimate vs calculated.
   * WHY: users must not treat profile estimates or P/V derivations as live meter reads.
   */
  _registerTelemetryProvenanceFlowCards() {
    const DataProvenance = require('./lib/telemetry/DataProvenance');

    const originOf = async (device, capability) => {
      if (!device || !capability) return null;
      try {
        return await DataProvenance.readOrigin(device, capability);
      } catch (_e) {
        return null;
      }
    };

    const registerOriginCondition = (cardId, matchFn) => {
      try {
        this.homey.flow.getConditionCard(cardId)
          .registerRunListener(async (args) => {
            try {
              const origin = await originOf(args.device, args.capability);
              return matchFn(origin);
            } catch (_err) {
              return false;
            }
          });
      } catch (err) {
        this.error(`[P2556] Could not register ${cardId}:`, err.message);
      }
    };

    registerOriginCondition('telemetry_is_estimated', (o) => DataProvenance.isEstimated(o));
    registerOriginCondition('telemetry_is_measured', (o) => DataProvenance.isMeasured(o));
    registerOriginCondition('telemetry_is_calculated', (o) => DataProvenance.isCalculated(o));
    registerOriginCondition('telemetry_is_predicted', (o) => DataProvenance.isPredicted(o));
    registerOriginCondition('telemetry_is_not_measured', (o) => DataProvenance.isNonMeasured(o));

    // Trigger is device-fired from DeviceTelemetryEstimator - register card presence only
    try {
      const trigger = this.homey.flow.getDeviceTriggerCard('telemetry_source_changed');
      if (trigger && typeof trigger.registerRunListener === 'function') {
        trigger.registerRunListener(async () => true);
      }
    } catch (err) {
      this.error('[P2556] telemetry_source_changed register failed:', err.message);
    }
  }

  async initializeInsights() {
    this.log('[STAT] Initializing Homey Insights...');
    try {
      await this.homey.insights.createLog('battery_health', { title: { en: 'Battery Health' }, type: 'number', units: '%', decimals: 0 }).catch(() => {});
      await this.homey.insights.createLog('device_uptime', { title: { en: 'Device Uptime' }, type: 'number', units: '%', decimals: 1 }).catch(() => {});
      await this.homey.insights.createLog('zigbee_lqi', { title: { en: 'Zigbee Link Quality' }, type: 'number', units: '', decimals: 0 }).catch(() => {});
      await this.homey.insights.createLog('command_success_rate', { title: { en: 'Command Success Rate' }, type: 'number', units: '%', decimals: 1 }).catch(() => {});
      await this.homey.insights.createLog('ota_updates', { title: { en: 'OTA Updates Available' }, type: 'number', units: '', decimals: 0 }).catch(() => {});
      await this.homey.insights.createLog('devices_offline', { title: { en: 'Devices Offline' }, type: 'number', units: '', decimals: 0 }).catch(() => {});
      this.log('[OK] Homey Insights initialized (6 logs)');
    } catch (err) {
      this.error('[WARN] Error initializing insights:', err.message);
    }
  }

  initializeSettings() {
    try {
      this.developerDebugMode = this.homey?.settings?.get('developer_debug_mode') ?? false;
      this.experimentalSmartAdapt = this.homey?.settings?.get('experimental_smart_adapt') ?? false;
      this.homey?.settings?.on('set', (key) => {
        try {
          if (key === 'developer_debug_mode') {
            this.developerDebugMode = this.homey.settings.get('developer_debug_mode');
          }
          if (key === 'experimental_smart_adapt') {
            this.experimentalSmartAdapt = this.homey.settings.get('experimental_smart_adapt');
          }
        } catch (_e) { /* ignore */ }
      });
    } catch (err) {
      try { this.log('[WARN] initializeSettings safe fallback:', err?.message); } catch (_) {}
    }
  }

  async onUninit() {
    try { require('./lib/utils/parse-trace').traceDevice('lifecycle', this, { driver: 'app', dir: 'uninit' }); } catch (_) { /* trace only */ }
    try { await require('./lib/utils/energy-kpi').flushKpi(this.homey); } catch (_e) { /* soft */ } // P2961
    try { require('./lib/memory/budget-hooks').uninstall(); } catch (_e) { /* soft */ } // P3023
    try { require('./lib/utils/AdaptiveResourceManager').destroy(); } catch (_e) { /* soft */ } // P3650
    try { require('./lib/utils/UniversalThrottleManager').stopCleanup(); } catch (_e) { /* soft */ } // P3650
    this._destroyed = true;
    this.log('[WARN] App uninitializing...');
    try { if (this._p3198BootTimer) {this.homey.clearTimeout(this._p3198BootTimer);} if (this._p3198Interval) {this.homey.clearInterval(this._p3198Interval);} } catch (_e) { /* soft */ } // P3198
    try {
      if (this._heavyInitTimer) {
        this.homey.clearTimeout(this._heavyInitTimer);
        this._heavyInitTimer = null;
      }
      if (this._heavyRetryTimer) {
        this.homey.clearTimeout(this._heavyRetryTimer);
        this._heavyRetryTimer = null;
      }
    } catch (e) {}
    // WHY(P2321): tear down availability first (sync flag) so device onUninit
    // cannot race store writes after app teardown - HomeSuite idea, MIT reimpl.
    try {
      if (this.availabilityManager?.destroy) {
        this.availabilityManager.destroy();
      }
      this.availabilityManager = null;
      this._availabilityStarted = false;
    } catch (e) {}
    try { if (this._tuyaUDPDiscovery) { await this._tuyaUDPDiscovery.stop(); this._tuyaUDPDiscovery = null; } } catch (e) {}
    try { if (this.analytics?.destroy) { this.analytics.destroy(); this.analytics = null; } } catch (e) {}
    try { if (this.healthMonitor?.destroy) { this.healthMonitor.destroy(); this.healthMonitor = null; } } catch (e) {}
    try { if (this.discovery?.stop) { await this.discovery.stop(); this.discovery = null; } } catch (e) {}
    try { if (this.liveDataUpdater?.stop) { this.liveDataUpdater.stop(); this.liveDataUpdater = null; } } catch (e) {}

    // v9.1.0: Cleanup new feature modules
    try { if (this.groupManager?.destroy) { this.groupManager.destroy(); this.groupManager = null; } } catch (e) {}
    try { if (this.healthDashboard?.destroy) { this.healthDashboard.destroy(); this.healthDashboard = null; } } catch (e) {}
    this.pairingWizard = null;
    this.errorTranslator = null;
    this.configValidator = null;
    this.dpRegistry = null;

    // v9.1.0: Cleanup feature flow cards and modules
    try { if (this.smartGatewayHub?.stop) { this.smartGatewayHub.stop(); } } catch (e) {}
    this.smartGatewayHub = null;
    try { if (this.featureFlowCards?.destroy) { this.featureFlowCards.destroy(); } } catch (e) {}
    try { if (this.adaptiveLightingEngine?.destroy) { this.adaptiveLightingEngine.destroy(); } } catch (_e) { /* teardown best effort */ }
    this.adaptiveLightingEngine = null;
    try { if (this.solarElevation?.destroy) { this.solarElevation.destroy(); } } catch (e) {}
    try { if (this.transitionEngine?.destroy) { this.transitionEngine.destroy(); } } catch (e) {}
    try { if (this.energyHistoryStore?.destroy) { this.energyHistoryStore.destroy(); } } catch (e) {}
    try { if (this.tariffCalculator?.destroy) { this.tariffCalculator.destroy(); } } catch (e) {}
    try { if (this.scheduleManager?.destroy) { this.scheduleManager.destroy(); } } catch (e) {}
    try { if (this.conditionEngine?.destroy) { this.conditionEngine.destroy(); } } catch (e) {}
    try { if (this.predictiveHealthEngine?.destroy) { this.predictiveHealthEngine.destroy(); } } catch (e) {}
    try { if (this.networkTopologyCollector?.destroy) { this.networkTopologyCollector.destroy(); } } catch (e) {}
    this.featureFlowCards = null;
    this.solarElevation = null;
    this.transitionEngine = null;
    this.energyHistoryStore = null;
    this.tariffCalculator = null;
    this.scheduleManager = null;
    this.conditionEngine = null;
    this.predictiveHealthEngine = null;
    this.networkTopologyCollector = null;
    try { this.homey.__tuyaApp = null; } catch (e) {}

    this.flowCardManager = null;
    this.capabilityManager = null;
    this.optimizer = null;
    this.unknownHandler = null;
    this.systemLogsCollector = null;
    this.identificationDatabase = null;
    this.diagnosticAPI = null;
    this.logBuffer = null;
    this.suggestionEngine = null;
    try { if (this.otaManager?.cleanup) { this.otaManager.cleanup(); } } catch (e) {}
    this.otaManager = null;
    this.quirksDatabase = null;
    this.sessionManager = null;
    this.sanityFilter = null;
    this.log('[OK] App uninit complete');
    try { await super.onUninit(); } catch (e) {}
  }
}

module.exports = TuyaUnifiedZigbeeApp;

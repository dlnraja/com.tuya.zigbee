'use strict';
const { boundedJson } = require('../utils/boundedJson');
const { localMsg } = require('../utils/LocalizedMessage');
const { lazy } = require('../utils/lazyRequire');

const TuyaZigbeeDevice = require('../tuya/TuyaZigbeeDevice');
const CalibrationLedger = require('../helpers/CalibrationLedger'); // P3002: calibrate once
const { safeSetTimeout, safeClearTimeout, isDestroyed } = require('../utils/safe-timers');
const TuyaEF00Manager = lazy(() => require('../tuya/TuyaEF00Manager'), { name: 'TuyaEF00Manager' }); // P2931 lazy
const { getAppVersionPrefixed } = require('../utils/AppVersion');
const greenPower = require('../green_power');
const UniversalDataHandler = lazy(() => require('../UniversalDataHandler'), { name: 'UniversalDataHandler' }); // P2931 lazy; P3618: real EventEmitter class (lib/utils one is a static facade without initialize/on)
const ProtocolAutoOptimizer = lazy(() => require('../ProtocolAutoOptimizer'), { name: 'ProtocolAutoOptimizer' }); // P2931 lazy
const ManufacturerVariationManager = lazy(() => require('../ManufacturerVariationManager'), { name: 'ManufacturerVariationManager' }); // P2931 lazy
const { ProductValueValidator } = require('../ProductValueValidator');
const { normalize: normalizeCI } = require('../utils/CaseInsensitiveMatcher');
const { readAttributesSmart, configureReportingSmart } = require('../zigbee/UnsupportedRegistry');
const { readSensorWithFallbacks } = require('../zigbee/FallbackChains');
const { getModelId, getManufacturer } = require('../helpers/DeviceDataHelper');
const MfrHelper = require('../helpers/ManufacturerNameHelper');
const {
  tuyaDataQuery,
  safeTuyaDataQuery,
  isSleepyEndDevice,
  updateRadioActivity,
  DP_PRESETS
} = require('../tuya/TuyaDataQuery');
const {
  syncDeviceTime,
  syncDeviceTimeTuya,
  TuyaTimeSyncMixin,
  TUYA_EPOCH_OFFSET
} = require('../tuya/TuyaTimeSync');
const DataRecoveryManager = lazy(() => require('../tuya/DataRecoveryManager').DataRecoveryManager, { name: 'DataRecoveryManager' }); // P2931 lazy
const TuyaSpecificCluster = require('../clusters/TuyaSpecificCluster');
const { DataQuery, ZigbeeDataQuery } = require('../zigbee/ZigbeeDataQuery');
const { isSleepyBattery } = require('../zigbee/sleepyBattery');
const { normalizeZclBatteryPercent, manufacturerOf } = require('../battery/zcl-percent');
const IEEEAdvancedEnrollment = require('../managers/IEEEAdvancedEnrollment');
const IntelligentDPAutoDiscovery = require('../sensors/IntelligentDPAutoDiscovery');

// v5.8.18: Universal unknown cluster support
let UnknownClusterHandler = null;
try {
  UnknownClusterHandler = require('../clusters/UnknownClusterHandler');
} catch (e) { /* ignore */ }

// ===============================================================================
// v5.5.793: VALIDATION CONSTANTS - Centralized thresholds for data validation
// ===============================================================================
const VALIDATION = {
  TEMP_MIN: -40,
  TEMP_MAX: 100,
  HUMIDITY_MIN: 0,
  HUMIDITY_MAX: 100,
  BATTERY_MIN: 0,
  BATTERY_MAX: 100,
  LUX_MIN: 0,
  LUX_MAX: 100000,
};

// v5.5.848: SDK3 COMPLIANCE CONSTANTS - Per Homey Developer Documentation
// Source: https://apps.developer.homey.app/wireless/zigbee
const SDK3_COMPLIANCE = {
  // Don't communicate with nodes in onInit/onNodeInit - Zigbee may not be ready
  // P2547: keep delay aligned with Sdk3ZclSafe (Athom SDK3 docs)
  INIT_COMMUNICATION_DELAY_MS: (() => {
    try { return require('../utils/Sdk3ZclSafe').INIT_COMMUNICATION_DELAY_MS || 2000; } catch (_e) { return 2000; }
  })(),
  // SEDs wake up on variable intervals - only one request at a time
  SED_REQUEST_TIMEOUT_MS: 10000,
  // Configure attribute reporting for sleepy devices (heartbeat detection)
  REPORTING_MIN_INTERVAL: 60,      // 1 minute minimum
  REPORTING_MAX_INTERVAL: 3600,    // 1 hour maximum (heartbeat)
  // IAS Zone enrollment - send proactive response on init
  IAS_ZONE_ID: 1,
  IAS_ENROLL_SUCCESS: 0,
};

// v5.5.793: Timing constants for throttling and retries
const TIMING = {
  BATTERY_THROTTLE_MS: 300000,     // 5 minutes between battery reports
  BATTERY_SIGNIFICANT_CHANGE: 5,   // 5% change threshold
  DATA_RETRY_DELAY_MS: 30000,      // 30s initial retry (was 4min)
  FAST_RETRY_DELAY_MS: 10000,      // 10s fast retry for immediate feedback
  SECOND_RETRY_DELAY_MS: 60000,    // 60s second retry (was 2min)
  OPTIMIZATION_LOG_DELAY_MS: 14400000, // 4 hours
  CAPABILITY_STATUS_DELAY_MS: 1800000, // 30 minutes
};
// v5.5.84: Universal parser for intelligent multi-format support
// v5.5.143: Added context-aware DP/ZCL mapping by manufacturerName/driverType
const {
  parseTuyaFrame,
  getUniversalDPMapping,
  setupUniversalZCLListeners,
  UNIVERSAL_DP_PATTERNS,
  UNIVERSAL_ZCL_CLUSTERS,
  // v5.5.143: Context-aware mapping functions
  getContextualDpMapping,
  getIasZoneCapability,
  usesIasAceCluster,
  DEVICE_PROFILES,
  ZCL_DEVICE_PROFILES
} = require('../tuya/TuyaUnifiedParser');

/**
 * +==============================================================================+
 * |          UnifiedSensorBase - Dynamic version from app.json                  |
 * +==============================================================================+
 * |                                                                              |
 * |  THE ULTIMATE SENSOR BASE CLASS                                              |
 * |                                                                              |
 * |  v5.5.299: SLEEPY DEVICE COMMUNICATION OPTIMIZATION                         |
 * |  - Smart ZCL timeout management for battery devices                          |
 * |  - Wake state tracking and intelligent query scheduling                      |
 * |  - Tuya DP prioritization over ZCL for sleepy sensors                       |
 * |                                                                              |
 * |  - Uses UniversalDataHandler for ALL data types                              |
 * |  - Uses TuyaEF00Manager as fallback                                          |
 * |  - TuyaDataQuery for standardized DP queries                                 |
 * |  - safeTuyaDataQuery for sleepy device handling                              |
 * |  - DataRecoveryManager for automatic data recovery                           |
 * |  - Multiple fallback strategies                                              |
 * |  - Phantom device prevention                                                 |
 * |  - Auto-detection of protocol (Tuya DP / ZCL /)                       |
 * |                                                                              |
 * |  SUPPORTED SENSOR TYPES:                                                     |
 * |  - Climate (temperature, humidity)                                           |
 * |  - Motion / PIR / Presence / Radar                                           |
 * |  - Contact / Door / Window                                                   |
 * |  - Water leak / Smoke / Gas / CO                                             |
 * |  - Illuminance / Vibration / Soil                                            |
 * |  - Air quality (PM2.5, VOC, CO2, formaldehyde)                              |
 * +==============================================================================+
 */
class UnifiedSensorBase extends TuyaZigbeeDevice {

  /**
   * v10.7.0 (z2m #28987 / GH #516): manufacturers whose humidity cluster reports
   * raw% ×10 in the 0.01%-units field (TS0201-clone firmwares).
   * Keys are LOWERCASE manufacturerName.
   * Example: measuredValue=580 means 58% -> divide by 10 (not 100).
   */
  static ZCL_HUMIDITY_X10_MFRS = new Set([
    '_tz3000_isw9u95y',
    '_tz3000_xr3htd96',
    '_tz3000_zl1kmjqx',
    '_tz3000_yupc0pb7',
    '_tz3210_ncw88jfq',
    // WHY(P2791): LCD sensor shows 47% while reporting raw 470 (JohanBendz/com.tuya.zigbee#846)
    '_tz3000_ywagc4rj',
  ]);

  /** Resolve mfr for ZCL humidity scale (settings -> store -> data -> node). */
  _resolveZclHumidityMfr() {
    try {
      const MfrHelper = require('../helpers/ManufacturerNameHelper');
      const m = MfrHelper.getManufacturerName(this);
      if (m) {return String(m).toLowerCase();}
    } catch (_) { /* optional */ }
    return String(
      this.getSetting?.('zb_manufacturer_name')
      || this.getStoreValue?.('manufacturerName')
      || this.getData?.()?.manufacturerName
      || this.zclNode?.manufacturerName
      || this._manufacturerName
      || ''
    ).toLowerCase();
  }

  /**
   * Scale ZCL relativeHumidity measuredValue -> Homey %RH.
   * P127: shared by listener + DATA-RETRY so GH #516 cannot regress via /100 path.
   */
  _scaleZclHumidity(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) {return null;}
    const X10 = UnifiedSensorBase.ZCL_HUMIDITY_X10_MFRS;
    if (X10 && X10.has(this._resolveZclHumidityMfr())) {
      return Math.round(n / 10);
    }
    // Adaptive fallback: values in 0-1000 with typical indoor RH look like ×10 quirk
    if (n > 0 && n <= 1000 && n % 1 === 0) {
      const asStd = n / 100;
      if (asStd > 0 && asStd < 15 && n >= 100) {
        // 580 -> 5.8% is implausible indoor RH; prefer /10 -> 58%
        return Math.round(n / 10);
      }
    }
    return Math.round(n / 100);
  }

  // ===========================================================================
  // CONFIGURATION (override in subclasses if needed)
  // ===========================================================================

  /** Battery powered by default */
  get mainsPowered() { return false; }

  /** v5.8.67: Non-linear voltage-to-percent (CR2032 curve, mV input) */
  _voltageToPercentCurve(mV) {
    const c = [[3000,100],[2950,95],[2900,90],[2850,85],[2800,80],[2750,70],[2700,60],[2650,50],[2600,40],[2550,30],[2500,20],[2400,10],[2300,5],[2100,0]];
    if (mV >= c[0][0]) {return 100;}
    if (mV <= c[c.length - 1][0]) {return 0;}
    for (let i = 0; i < c.length - 1; i++) {
      if (mV >= c[i + 1][0] && mV <= c[i][0]) {
        return Math.round(c[i + 1][1] + ((mV - c[i + 1][0]) / (c[i][0] - c[i + 1][0])) * (c[i][1] - c[i + 1][1]));
      }
    }
    return 0;
  }

  /** Max listeners per cluster */
  get maxListeners() { return 50; }

  /** Capabilities this sensor supports (override in subclass) */
  get sensorCapabilities() {
    return ['measure_temperature', 'measure_humidity', 'measure_battery'];
  }

  /**
   * v5.5.401: FAST INIT MODE for sleepy devices (smoke detectors, etc.)
   * When true, defers complex initialization to prevent pairing timeout
   * Override to true in device classes that need fast pairing
   */
  get fastInitMode() { return false; }

  /** DP mappings for Tuya EF00 devices (override in subclass) */
  get dpMappings() {
    return {
      1: { capability: 'measure_temperature', smartDivisor: true },
      2: { capability: 'measure_humidity', smartDivisor: true },
      4: { capability: 'measure_battery', divisor: 1 },
      15: { capability: 'measure_battery', divisor: 1 }
    };
  }

  /**
   * v5.5.199: ZHA/Hubitat-style battery enum converter
   * Many Tuya devices report battery as enum: 0=low, 1=medium, 2=high
   * Convert to percentage like ZHA TuyaQuirkBuilder does
   */
  get batteryEnumMap() {
    return { 0: 10, 1: 50, 2: 100 };
  }

  /**
   * v5.5.199: Hubitat-style health status tracking
   * Track packet statistics for debugging connectivity issues
   */
  get healthStatus() {
    return {
      txCtr: this._txCounter || 0,
      rxCtr: this._rxCounter || 0,
      lastRx: this._lastRxTimestamp || null,
      lastTx: this._lastTxTimestamp || null,
      online: this.getAvailable?.() ?? true
    };
  }

  // ===========================================================================
  // INITIALIZATION
  // ===========================================================================

  
  /** Safe app getter to prevent proxy crash */
  get safeApp() {
    try { if (!this.homey || this.homey.isDestroyed) {return null;} return this.homey.app; } catch(e) { return null; }
  }

  _registerCapabilityListeners() {
    return undefined;
  }

  async onNodeInit({ zclNode }) {
    // v9.0.420 (P92.128): a crash in the base init must NOT kill sensor
    // init - a partially initialized sensor must still report. The base
    // registers the universal button listeners; on failure we continue
    // with our own minimal setup so the device keeps working.
    if (super.onNodeInit) {
      try {
        await super.onNodeInit({ zclNode });
      } catch (e) {
        this.error(`[HYBRID-SENSOR] [WARN] base onNodeInit failed (continuing with partial init): ${e.message}`);
        this.zclNode = this.zclNode || zclNode;
      }
    }

    // v5.12.0: Concise init log (was DIAGNOSTIC-MASSIF)
    this.log(`[HYBRID-SENSOR] onNodeInit: ${this.getName()} (${this.driver?.id || 'unknown'})`);

    // -------------------------------------------------------------------------
    // GUARD 1: Prevent double initialization
    // -------------------------------------------------------------------------
    if (this.SensorInited) {
      this.log('[HYBRID-SENSOR] [WARN] Already initialized, skipping');
      return;
    }
    this.SensorInited = true;

    // v5.8.57: Ensure zb_manufacturer_name / zb_model_id settings populated
    await MfrHelper.ensureManufacturerSettings(this).catch(() => {});

    // -------------------------------------------------------------------------
    // GUARD 2: CRITICAL - Block phantom sub-devices COMPLETELY
    // v5.3.85: Aggressive fix - don't even initialize phantom devices
    // -------------------------------------------------------------------------
    const deviceData = this.getData();
    if (deviceData.subDeviceId !== undefined) {
      this.error(`[PHANTOM] [ERR] BLOCKED phantom sub-device (subDeviceId: ${deviceData.subDeviceId})`);
      this.error('[PHANTOM] [ERR] SENSORS DO NOT HAVE SUB-DEVICES!');
      this.error('[PHANTOM] [ERR] Please delete this device manually from Homey app');

      // Set unavailable with clear instructions
      await this.setUnavailable(`[ERR] ${localMsg(this, 'phantom', 'Phantom device. Please delete it manually.')}`).catch(() => { });

      // CRITICAL: Throw error to completely stop initialization
      // This prevents memory leaks and excessive listeners
      throw new Error(`PHANTOM_DEVICE_BLOCKED: subDeviceId=${deviceData.subDeviceId}`);
    }

    // Store zclNode reference
    this.zclNode = zclNode;

    // v5.8.18: Scan and bind unknown clusters
    if (UnknownClusterHandler) {
      try {
        const bound = UnknownClusterHandler.scanAndBind(zclNode, this);
        if (bound.length > 0) {
          this.log(`[HYBRID-SENSOR] [LINK] Bound ${bound.length} dynamic clusters`);
        }
      } catch (e) { /* ignore */ }
    }

    // v5.13.2: UNIVERSAL TX/RX FALLBACK HANDLER
    this._setupRawFrameFallback();

    // v8.0.0: INTELLIGENT DP AUTO-DISCOVERY
    this._discovery = new IntelligentDPAutoDiscovery(this);

    // -------------------------------------------------------------------------
    // v5.5.825: CRITICAL FIX - Configure reporting after updates too!
    // Previously only ran on isFirstInit(), causing sensors to stop working after updates
    // Now uses version tracking like BaseUnifiedDevice
    // -------------------------------------------------------------------------
    const needsReportingConfig = this._shouldConfigureReportingSensor();
    if (needsReportingConfig) {
      this.log('[SDK3] [FIX] Configuring attribute reporting...');
      await this._safeInvoke(async () => await this._configureAttributeReportingSDK3(zclNode), 'configureAttributeReportingSDK3');
      // Store version to detect future updates
      await this.setStoreValue('lastConfiguredVersion', this._getCurrentSensorAppVersion()).catch(() => {});
    }

    // -------------------------------------------------------------------------
    // v5.5.401: FAST INIT MODE for sleepy devices (smoke detectors, etc.)
    // Defers complex initialization to prevent pairing timeout
    // -------------------------------------------------------------------------
    if (this.fastInitMode) {
      this.log('[FAST-INIT] [PWR] Fast init mode enabled for sleepy device');
      await this._fastInit(zclNode);
      return;
    }

    // -------------------------------------------------------------------------
    // STEP 0: v5.6.0 - Apply dynamic manufacturerName configuration
    // -------------------------------------------------------------------------

    await this._applyManufacturerConfig();

    // v5.6.2: Initialize intelligent value validator
    const driverType = this.driver?.id || 'climate_sensor';
    const productType = ProductValueValidator.detectProductType(driverType);
    this._valueValidator = ProductValueValidator.createDeviceValidator(this, productType);
    this.log(`[VALIDATOR] [GOAL] Initialized for productType: ${productType}`);

    // -------------------------------------------------------------------------
    // STEP 0.5: v5.5.103 - Detect available clusters FIRST (Peter's fix)
    // This prevents trying to read non-existent clusters (causes timeouts)
    // -------------------------------------------------------------------------
    this.log('[SCAN] [DIAGNOSTIC-MASSIF] STEP 0.5: Détection clusters...');
    this._detectAvailableClusters();
    this.log(`[SCAN] [DIAGNOSTIC-MASSIF] Clusters détectés: ${JSON.stringify(Object.keys(this._availableClusters || {}))}`);

    // -------------------------------------------------------------------------
    // STEP 1: Detect protocol
    // -------------------------------------------------------------------------
    this.log('[SCAN] [DIAGNOSTIC-MASSIF] STEP 1: Détection protocole...');
    this._protocolInfo = this._detectProtocol();
    this._isPureTuyaDP = this._protocolInfo.isTuyaDP;
    this.log(`[SCAN] [DIAGNOSTIC-MASSIF] Protocole: ${JSON.stringify(this._protocolInfo)}`);

    this.log('');
    this.log('+==============================================================+');
    this.log(`${`|          HYBRID SENSOR BASE ${getAppVersionPrefixed()}`.padEnd(62)  }|`);
    this.log('+==============================================================+');
    this.log(`| Model:        ${this._protocolInfo.modelId || '(unknown)'}`);
    this.log(`| Manufacturer: ${this._protocolInfo.mfr || '(unknown)'}`);
    this.log(`| Protocol:     ${this._protocolInfo.protocol}`);
    this.log(`| Mode:         ${this._protocolInfo.isTuyaDP ? 'TUYA DP (0xEF00)' : 'ZCL STANDARD'}`);
    this.log('+==============================================================+');
    this.log('');

    // -------------------------------------------------------------------------
    // STEP 2: Migrate capabilities (add missing ones)
    // -------------------------------------------------------------------------
    await this._migrateCapabilities();
    // v6.0: Intelligent Power Source Detection (Replaced with BatteryHybridManager)
    this.log('');
    this.log('[SYNC] STEP 2.1: Initializing Battery Hybrid Manager...');
    try {
      const { UnifiedBatteryHandler } = require('../battery');
      this.batteryHandler = new UnifiedBatteryHandler(this);
      await this.batteryHandler.initialize(zclNode);
    } catch (e) {
      this.log(`[WARN] UnifiedBatteryHandler initialization failed: ${e.message}`);
    }

    // -------------------------------------------------------------------------
    // STEP 2.5: Initialize PROTOCOL AUTO-OPTIMIZER (v5.5.63)
    // After 15 min, pauses protocols that don't receive data
    // -------------------------------------------------------------------------
    this.log('');
    this.log('[SYNC] STEP 2.5: Initializing Protocol Auto-Optimizer...');
    try {
      this.protocolOptimizer = new ProtocolAutoOptimizer(this, { verbose: true });
      await this.protocolOptimizer.initialize(zclNode);

      // Listen to optimization decision
      this.protocolOptimizer.on('decision', (mode, stats) => {
        this.log(`[AUTO-OPT] [OK] Decision made: ${mode}`);
        this.log(`[AUTO-OPT] Stats: Tuya=${stats.protocols.tuya.hits}, ZCL=${stats.protocols.zcl.hits}`);
      });
    } catch (e) {
      this.log(`[AUTO-OPT] Init failed (non-critical): ${e.message}`);
    }

    // -------------------------------------------------------------------------
    // STEP 3: Initialize UNIVERSAL DATA HANDLER (handles ALL data types)
    // -------------------------------------------------------------------------
    this.log('[SCAN] [DIAGNOSTIC-MASSIF] STEP 3: Initializing Universal Data Handler...');
    this.log(`[SCAN] [DIAGNOSTIC-MASSIF] zclNode endpoints: ${JSON.stringify(Object.keys(zclNode?.endpoints || {}))}`);
    this.log(`[SCAN] [DIAGNOSTIC-MASSIF] Device capabilities: ${JSON.stringify(this.getCapabilities())}`);
    try {
      this.universalDataHandler = new UniversalDataHandler(this, { verbose: true });
      // P3604/P3618: the require above now loads lib/UniversalDataHandler (EventEmitter with initialize/on).
      // It previously loaded lib/utils/UniversalDataHandler, a static facade, so initialize() threw on every
      // UnifiedSensorBase device (diag ZG-204Z v9.0.1695) and the UDH listener path never ran. Guard kept as safety net.
      if (typeof this.universalDataHandler?.initialize !== 'function' || typeof this.universalDataHandler?.on !== 'function') {
        this.log('[SCAN] [DIAGNOSTIC-MASSIF] UniversalDataHandler is a static facade here (no initialize/on) - instance handler skipped');
        this.universalDataHandler = null;
      } else {
        this.log('[SCAN] [DIAGNOSTIC-MASSIF] UniversalDataHandler cree, initialisation...');
        await this.universalDataHandler.initialize(zclNode);
        this.log('[SCAN] [DIAGNOSTIC-MASSIF] UniversalDataHandler initialise avec succes');

        // Listen to ALL events from UniversalDataHandler
        this.universalDataHandler.on('dp', (dpId, value, dataType) => {
          // v5.5.63: Register hit with optimizer
          if (this.protocolOptimizer) {
            this.protocolOptimizer.registerHit('tuya', dpId, value);
          }
          // Only process if protocol is still active
          if (!this.protocolOptimizer || this.protocolOptimizer.isActive('tuya')) {
            this.log(`[UDH->SENSOR] DP${dpId} received: ${value} (type: ${dataType})`);
            this._handleDP(dpId, value);
          }
        });

        this.universalDataHandler.on('zcl', (cluster, attr, value) => {
          // v5.5.63: Register hit with optimizer
          if (this.protocolOptimizer) {
            this.protocolOptimizer.registerHit('zcl', cluster, value);
          }
          // Only process if protocol is still active
          if (!this.protocolOptimizer || this.protocolOptimizer.isActive('zcl')) {
            this.log(`[UDH->SENSOR] ZCL ${cluster}.${attr} received: ${value}`);
            this._handleZCLData(cluster, attr, value);
          }
        });

        this.universalDataHandler.on('capability', (capability, value) => {
          this.log(`[UDH->SENSOR] Capability ${capability} = ${value}`);
          this._setAlarmOrSafeCapability(capability, value).catch(() => {});
        });

        this.log('[OK] Universal Data Handler initialized and listening');
      }
    } catch (err) {
      this.log(`[WARN] Universal Data Handler failed: ${err.message}`);
      this.log('[PKG] Falling back to legacy handlers...');
    }

    // -------------------------------------------------------------------------
    // STEP 4: Bump maxListeners on clusters
    // -------------------------------------------------------------------------
    this._bumpMaxListeners(zclNode);

    // -------------------------------------------------------------------------
    // STEP 5: v5.3.93 CRITICAL - Setup ALL protocols SIMULTANEOUSLY
    // Some devices send via BOTH ZCL and Tuya DP - we must listen to ALL!
    // -------------------------------------------------------------------------
    this.log('[HYBRID] ========================================================');
    this.log('[HYBRID] v5.3.93: Setting up ALL protocols simultaneously');
    this.log('[HYBRID] ========================================================');

    // Track which methods actually receive data
    this._protocolStats = {
      tuyaDP: { received: 0, lastTime: null },
      zcl: { received: 0, lastTime: null },
      iasZone: { received: 0, lastTime: null },
      raw: { received: 0, lastTime: null }
    };

    // v5.5.199: Hubitat-style packet counters for health tracking
    this._txCounter = 0;
    this._rxCounter = 0;
    this._lastRxTimestamp = null;
    this._lastTxTimestamp = null;

    // Setup ALL listeners - let the device decide which one sends data
    await Promise.all([
      this._setupTuyaDPMode().catch(e => this.log('[HYBRID] Tuya DP setup skipped:', e.message)),
      this._setupZCLMode(zclNode).catch(e => this.log('[HYBRID] ZCL setup skipped:', e.message)),
      this._setupIASZoneListeners(zclNode).catch(e => this.log('[HYBRID] IAS Zone setup skipped:', e.message))
    ]);

    this.log('[HYBRID] [OK] All protocol listeners active - waiting for ANY data');

    // -------------------------------------------------------------------------
    // STEP 6: Initialize value storage and smart optimization timer
    // -------------------------------------------------------------------------
    this._sensorValues = {};
    this._lastUpdate = null;

    // After 4 hours, log which protocols actually sent data (for debugging)
    this._optimizationTimer = safeSetTimeout(this, () => {
      if (this._destroyed) {return;}
      this._logProtocolStats();
    }, 4 * 60 * 60 * 1000); // 4 hours

    // v5.5.30: Delayed data retry - if no data received after 4 minutes, force query
    this._setupDelayedDataRetry();

    // v5.5.31: Initialize comprehensive DataRecoveryManager
    this._initDataRecoveryManager();

    // v5.5.33: InitializeDataQuery for TRUE HYBRID (ZCL + Tuya)
    this._initHybridDataQuery();

    // v5.8.69: Restore stored battery for sleeping devices that couldn't be read
    if (this.hasCapability('measure_battery') && this.getCapabilityValue('measure_battery') === null) {
      const stored = this.getStoreValue('last_battery_percentage');
      if (stored !== null && stored !== undefined && typeof stored === 'number') {
        await this.safeSetCapabilityValue('measure_battery', parseFloat(stored)).catch(() => {});
        this.log(`[BATTERY] [BAT] Restored stored battery: ${stored}% (sleeping device)`);
      }
    }

    this.log('[HYBRID-SENSOR] [OK] Initialization complete - TRUE HYBRID MODE');

    // -------------------------------------------------------------------------
    // v5.5.848: SDK3 COMPLIANCE - Defer initial communication
    // Per SDK3 docs: "Avoid initiating communication with the node in onInit/onNodeInit"
    // Schedule initial data query AFTER initialization completes
    // -------------------------------------------------------------------------
    safeSetTimeout(this, () => {
      if (this._destroyed) {return;}
      this._performDeferredInitCommunication().catch(e => 
        this.log(`[SDK3] [WARN] Deferred init communication: ${e.message}`)
      );
    }, SDK3_COMPLIANCE.INIT_COMMUNICATION_DELAY_MS);
  }

  /**
   * v5.5.848: SDK3 COMPLIANT - Deferred initial communication
   * Per Homey SDK3 docs: Don't communicate in onInit/onNodeInit
   * This method runs AFTER initialization is complete
   */
  async _performDeferredInitCommunication() {
    this.log('[SDK3] [ZB] Starting deferred initial communication (5s after init)...');

    // Check if device is Sleepy End Device (SED)
    const isSED = isSleepyEndDevice(this);
    this.log(`[SDK3] Device type: ${isSED ? 'Sleepy End Device (SED)' : 'Router/Always-on'}`);

    if (isSED) {
      // For SEDs: Queue single request, will be delivered on next wake
      this.log('[SDK3] [OUT] Queueing single dataQuery for SED (delivered on wake)');
      await this._sendTuyaDataQuery?.({ awake: true }).catch(() => {});
    } else {
      // For routers: Can communicate immediately
      this.log('[SDK3] [OUT] Sending immediate data requests to router device');
      await Promise.all([
        this._sendTuyaDataQuery?.({ awake: true }).catch(() => {}),
        this._readZCLAttributes?.().catch(() => {}),
      ]);
    }

    this.log('[SDK3] [OK] Deferred communication complete');
  }

  /**
   * v5.5.401: FAST INIT MODE for sleepy battery devices
   * Optimized initialization that completes quickly before device goes to sleep
   *
   * Problem: Smoke detectors and other sleepy devices go to sleep ~3-5 seconds
   * after pairing. Complex initialization causes timeout and pairing failure.
   *
   * Solution: Minimal essential setup first, defer complex initialization
   */
  async _fastInit(zclNode) {
    this.log('[FAST-INIT] ========================================================');
    this.log('[FAST-INIT] [PWR] FAST INITIALIZATION for sleepy device');
    this.log('[FAST-INIT] ========================================================');

    // STEP 1: Quick protocol detection (no network calls)
    this._protocolInfo = this._detectProtocol();
    this.log(`[FAST-INIT] Protocol: ${this._protocolInfo.protocol}`);

    // STEP 2: Quick cluster detection (local only)
    this._detectAvailableClusters();

    // STEP 3: Essential listeners ONLY (IAS Zone for smoke/alarm)
    try {
      await this._setupIASZoneListeners(zclNode);
      this.log('[FAST-INIT] [OK] IAS Zone listeners ready');
    } catch (e) {
      this.log(`[FAST-INIT] [WARN] IAS Zone setup skipped: ${e.message}`);
    }

    // STEP 4: Tuya DP listeners (essential for TS0601 devices)
    try {
      await this._setupTuyaDPMode();
      this.log('[FAST-INIT] [OK] Tuya DP listeners ready');
    } catch (e) {
      this.log(`[FAST-INIT] [WARN] Tuya DP setup skipped: ${e.message}`);
    }

    // STEP 5: Mark as ready immediately
    this._sensorValues = {};
    this._lastUpdate = null;
    this._protocolStats = {
      tuyaDP: { received: 0, lastTime: null },
      zcl: { received: 0, lastTime: null },
      iasZone: { received: 0, lastTime: null },
      raw: { received: 0, lastTime: null }
    };

    this.log('[FAST-INIT] [OK] Essential initialization complete');

    // v5.11.99: Send dataQuery NOW while device is still awake from pairing
    try {
      this.log('[FAST-INIT] [OUT] Sending dataQuery while device is awake...');
      await this._sendDataQueryOnWake?.();
    } catch (e) {
      this.log(`[FAST-INIT] [WARN] dataQuery: ${e.message}`);
    }

    // STEP 6: DEFER complex initialization (runs after device is paired)
    safeSetTimeout(this, async () => { if (this._destroyed) {return;} this.log('[FAST-INIT] [WAIT] Starting deferred initialization...');
      try {
        // Manufacturer config
        await this._applyManufacturerConfig?.();

        // ZCL mode setup
        await this._setupZCLMode?.(zclNode).catch(e =>
          this.log(`[FAST-INIT-DEFERRED] ZCL setup: ${e.message}`)
        );

        // Capability migration
        await this._migrateCapabilities?.();

        // Data recovery
        this._initDataRecoveryManager?.();
        this._initHybridDataQuery?.();

        this.log('[FAST-INIT] [OK] Deferred initialization complete');
      } catch (err) {
        this.log(`[FAST-INIT] [WARN] Deferred init error: ${err.message}`);
      } }, 10000); // 10 seconds after pairing
  }

  // ===========================================================================
  // RAW FRAME FALLBACK (v5.13.2)
  // ===========================================================================

  /**
   * [GUARD] UNIVERSAL RAW FRAME HANDLER
   * WHY(P2284): delegate to TuyaZigbeeDevice L0 (wrapHandleFrame chain).
   * Contre quoi: blind overwrite that orphaned Physical/IO/IAS siblings.
   */
  _setupRawFrameFallback() {
    return super._setupRawFrameFallback();
  }

  /**
   * Universal TX/RX manual parsing fallback
   */
  async onZigBeeMessage(zclNode, frame) {
    if (!frame || !frame.ClusterID) {return false;}
    try {
      const clusterId = frame.ClusterID;
      const endpointId = frame.SourceEndpoint;
      if (clusterId === 0 || clusterId === 10) {return false;}
      
      this.log(`[RX-FALLBACK] Raw ZCL Sensor Frame | EP: ${endpointId} | Cluster: ${clusterId} | Command: ${frame.CommandID}`);
      return false; 
    } catch (e) {
      this.log(`[RX-FALLBACK] Error parsing frame: ${e.message}`);
      return false;
    }
  }

  /**
   * v5.5.340: MEMORY LEAK PREVENTION - Cleanup lifecycle method
   * Inspired by JohanBendz/com.philips.hue.zigbee PR#679
   *
   * - Clear all timeouts to prevent orphaned timers
   * - Remove event listeners to prevent memory leaks
   * - Clean up protocol optimizer and data handlers
   */
  _p3643BindListener(key, target, event, fn) {
    if (!target || typeof target.on !== 'function') { return; }
    if (!this._p3643Listeners) { this._p3643Listeners = new Map(); }
    const prev = this._p3643Listeners.get(key);
    if (prev && prev.target) {
      try {
        if (typeof prev.target.removeListener === 'function') { prev.target.removeListener(prev.event, prev.fn); }
        else if (typeof prev.target.off === 'function') { prev.target.off(prev.event, prev.fn); }
      } catch (_e) { /* soft */ }
    }
    target.on(event, fn);
    this._p3643Listeners.set(key, { target, event, fn });
  }

  _p3643DetachListeners() {
    if (!this._p3643Listeners) { return; }
    for (const entry of this._p3643Listeners.values()) {
      try {
        if (entry.target && typeof entry.target.removeListener === 'function') { entry.target.removeListener(entry.event, entry.fn); }
        else if (entry.target && typeof entry.target.off === 'function') { entry.target.off(entry.event, entry.fn); }
      } catch (_e) { /* soft */ }
    }
    this._p3643Listeners.clear();
  }

  async onUninit() {
    this._destroyed = true;
    this.log('[HYBRID-SENSOR] [CLEAN] onUninit() - Cleaning up resources...');

    // WHY(P3643): Clear polling intervals & detach cluster/EF00 listeners on uninit too
    if (this._dataQueryInterval) {
      try { (this.homey && typeof this.homey.clearInterval === 'function' ? this.homey.clearInterval.bind(this.homey) : clearInterval)(this._dataQueryInterval); } catch (_e) { /* soft */ }
      this._dataQueryInterval = null;
    }
    if (this._capPollTimers) {
      for (const cap of Object.keys(this._capPollTimers)) {
        try {
          const clearer = this.homey && typeof this.homey.clearInterval === 'function' ? this.homey.clearInterval.bind(this.homey) : clearInterval;
          clearer(this._capPollTimers[cap]);
        } catch (_e) { /* soft */ }
      }
      this._capPollTimers = {};
    }
    this._p3643DetachListeners();
    if (this.tuyaEF00Manager && typeof this.tuyaEF00Manager.cleanup === 'function') {
      try { this.tuyaEF00Manager.cleanup(); } catch (_e) { /* soft */ }
    }

    // Clear optimization timer
    if (this._optimizationTimer) {
      safeClearTimeout(this, this._optimizationTimer);
      this._optimizationTimer = null;
      this.log('[CLEANUP] [OK] Cleared optimization timer');
    }

    // Clear delayed data retry timer
    if (this._delayedRetryTimer) {
      safeClearTimeout(this, this._delayedRetryTimer);
      this._delayedRetryTimer = null;
      this.log('[CLEANUP] [OK] Cleared delayed retry timer');
    }

    // v5.11.99: Clear fast retry timer
    if (this._fastRetryTimer) {
      safeClearTimeout(this, this._fastRetryTimer);
      this._fastRetryTimer = null;
    }

    // v5.5.793: Clear data retry timers
    if (this._dataRetryTimer) {
      safeClearTimeout(this, this._dataRetryTimer);
      this._dataRetryTimer = null;
      this.log('[CLEANUP] [OK] Cleared data retry timer');
    }
    if (this._secondRetryTimer) {
      safeClearTimeout(this, this._secondRetryTimer);
      this._secondRetryTimer = null;
      this.log('[CLEANUP] [OK] Cleared second retry timer');
    }

    // Clear any motion alarm timeouts
    if (this._motionAlarmTimeout) {
      safeClearTimeout(this, this._motionAlarmTimeout);
      this._motionAlarmTimeout = null;
      this.log('[CLEANUP] [OK] Cleared motion alarm timeout');
    }

    // v9.0.40: Clear keep-alive timer for occupancy sensors
    if (this._keepAliveTimer) {
      (this.homey?.clearTimeout ? this.homey.clearTimeout.bind(this.homey) : globalThis.clearTimeout)(this._keepAliveTimer);
      this._keepAliveTimer = null;
      this.log('[CLEANUP] [OK] Cleared keep-alive timer');
    }

    // Clear suppress timeout (for occupancy sensors)
    if (this._suppressTimeout) {
      safeClearTimeout(this, this._suppressTimeout);
      this._suppressTimeout = null;
      this.log('[CLEANUP] [OK] Cleared suppress timeout');
    }

    // Cleanup Protocol Auto-Optimizer
    if (this.protocolOptimizer) {
      this.protocolOptimizer.removeAllListeners?.();
      this.protocolOptimizer = null;
      this.log('[CLEANUP] [OK] Cleaned up Protocol Auto-Optimizer');
    }

    // Cleanup Universal Data Handler
    if (this.universalDataHandler) {
      this.universalDataHandler.removeAllListeners?.();
      this.universalDataHandler = null;
      this.log('[CLEANUP] [OK] Cleaned up Universal Data Handler');
    }

    // Cleanup DataRecoveryManager
    if (this._dataRecoveryManager) {
      this._dataRecoveryManager.stop?.();
      this._dataRecoveryManager = null;
      this.log('[CLEANUP] [OK] Cleaned up Data Recovery Manager');
    }

    // CleanupDataQuery
    if (this.DataQuery) {
      this.DataQuery = null;
      this.log('[CLEANUP] [OK] Cleaned up Data Query');
    }

    // Clear stored references
    this.zclNode = null;
    this._sensorValues = null;
    this._protocolStats = null;
    this._iasZoneListenersReady = false;

    if (typeof super.onUninit === 'function') {
      await super.onUninit();
    }
    this.log('[HYBRID-SENSOR] [CLEAN] Cleanup complete - all resources released');
  }

  /**
   * v5.5.825: CRITICAL FIX - Check if reporting needs to be configured
   * Same logic as BaseUnifiedDevice to fix "sensors not working after update"
   */
  _getCurrentSensorAppVersion() {
    try {
      const v = require('../utils/AppVersion').getAppVersion();
      if (v && v !== 'unknown') {return v;}
    } catch (_e) { /* fallback to package.json */ }
    try {
      const pkg = require('../../package.json');
      if (pkg?.version) {return pkg.version;}
    } catch (_e2) { /* fallback */ }
    return '5.11.139';
  }

  _shouldConfigureReportingSensor() {
    // Always configure on first init
    if (this.isFirstInit()) {
      this.log('[SENSOR-REPORT] [OK] First init - needs configuration');
      return true;
    }

    if (require('../zigbee/sleepyBattery').isSleepyBattery(this)) {
      this.log('[SENSOR-REPORT] [SKIP] Sleepy battery sensor after first init (P3671)');
      return false;
    }

    // Check if app version changed
    const currentVersion = this._getCurrentSensorAppVersion();
    const lastVersion = this.getStoreValue('lastConfiguredVersion') || '0.0.0';
    
    if (lastVersion !== currentVersion) {
      this.log(`[SENSOR-REPORT] [OK] App updated (${lastVersion} -> ${currentVersion}) - reconfiguring`);
      return true;
    }

    this.log('[SENSOR-REPORT] [SKIP] Already configured for this version');
    return false;
  }

  /**
   * v5.5.630: SDK3 BEST PRACTICE - Configure attribute reporting for sleepy devices
   * Source: apps.developer.homey.app/wireless/zigbee#attribute-reporting
   * 
   * Configures periodic attribute reporting so sleepy devices send heartbeats
   * to Homey, allowing detection of unresponsive devices.
   */
  async _configureAttributeReportingSDK3(zclNode) {
    this.log('[SDK3] [STAT] Configuring attribute reporting for sleepy device...');
    
    const ep1 = zclNode?.endpoints?.[1];
    if (!ep1) {return;}

    // Temperature measurement cluster (0x0402)
    if (ep1.clusters?.temperatureMeasurement) {
      try {
        await this.configureAttributeReporting([
          {
            endpointId: 1,
            cluster: 'temperatureMeasurement',
            attributeName: 'measuredValue',
            minInterval: 60,      // Min 1 minute
            maxInterval: 3600,    // Max 1 hour  
            minChange: 10,        // Report on 0.1°C change
          }
        ]);
        this.log('[SDK3] [OK] Temperature reporting configured');
      } catch (e) {
        this.log(`[SDK3] [WARN] Temperature reporting: ${e.message}`);
      }
    }

    // Relative humidity cluster (0x0405)
    if (ep1.clusters?.relativeHumidity || ep1.clusters?.relativeHumidityMeasurement) {
      try {
        await this.configureAttributeReporting([
          {
            endpointId: 1,
            cluster: ep1.clusters?.relativeHumidity ? 'relativeHumidity' : 'relativeHumidityMeasurement',
            attributeName: 'measuredValue',
            minInterval: 60,
            maxInterval: 3600,
            minChange: 100,
          }
        ]);
        this.log('[SDK3] [OK] Humidity reporting configured');
      } catch (e) {
        this.log(`[SDK3] [WARN] Humidity reporting: ${e.message}`);
      }
    }

    // Battery cluster (0x0001)
    if (ep1.clusters?.powerConfiguration) {
      try {
        await this.configureAttributeReporting([
          {
            endpointId: 1,
            cluster: 'powerConfiguration',
            attributeName: 'batteryPercentageRemaining',
            minInterval: 3600,    // Min 1 hour
            maxInterval: 43200,   // Max 12 hours
            minChange: 2,         // Report on 1% change (value is 0-200)
          }
        ]);
        this.log('[SDK3] [OK] Battery reporting configured');
      } catch (e) {
        this.log(`[SDK3] [WARN] Battery reporting: ${e.message}`);
      }
    }

    // IAS Zone cluster (0x0500) - for motion/contact/smoke sensors
    if (ep1.clusters?.iasZone) {
      try {
        await this.configureAttributeReporting([
          {
            endpointId: 1,
            cluster: 'iasZone',
            attributeName: 'zoneStatus',
            minInterval: 0,       // Report immediately
            maxInterval: 3600,    // Max 1 hour heartbeat
            minChange: 1,         // Any change
          }
        ]);
        this.log('[SDK3] [OK] IAS Zone reporting configured');
      } catch (e) {
        this.log(`[SDK3] [WARN] IAS Zone reporting: ${e.message}`);
      }
    }

    this.log('[SDK3] [STAT] Attribute reporting configuration complete');
  }

  /**
   * v5.6.0: Applique la configuration dynamique basée sur manufacturerName
   */
  async _applyManufacturerConfig() {
    // v5.7.51: Use ManufacturerNameHelper for robust retrieval with fallback chain
    const manufacturerName = MfrHelper.getManufacturerName(this) || 'unknown';
    const productId = MfrHelper.getModelId(this) || 'unknown';
    const driverType = this.driver?.id || 'unknown_sensor';
    
    // Debug: log sources if empty
    if (manufacturerName === 'unknown') {
      MfrHelper.debugManufacturerSources(this);
    }

    this.log(`[SENSOR] [SCAN] Config: ${manufacturerName} / ${productId} (${driverType})`);

    // v5.8.80: Apply registry profile if available
    const profile = this.getDeviceProfile?.() || this._deviceProfile;
    if (profile && profile.dpMappings) {
      this._dynamicDpMappings = { ...this.dpMappings, ...profile.dpMappings };
      this.log(`[SENSOR] [LIST] Registry profile: ${profile.id}`);
    }
    if (profile?.quirks) {this._profileQuirks = profile.quirks;}

    // Get dynamic configuration
    const config = ManufacturerVariationManager.getManufacturerConfig(
      manufacturerName,
      productId,
      driverType
    );

    // Apply configuration
    ManufacturerVariationManager.applyManufacturerConfig(this, config);

    // Override DP mappings if dynamic ones are provided
    if (config.dpMappings && Object.keys(config.dpMappings).length > 0) {
      this._dynamicDpMappings = config.dpMappings;
      this.log(`[SENSOR] [SYNC] Using dynamic DP mappings: ${Object.keys(config.dpMappings).join(', ')}`);
    }

    this.log(`[SENSOR] [CFG] Protocol: ${config.protocol}`);
    this.log(`[SENSOR] [AC] Endpoints: ${Object.keys(config.endpoints).join(', ')}`);
    this.log(`[SENSOR] [ZB] ZCL Clusters: ${config.zclClusters.join(', ')}`);

    if (config.specialHandling) {
      this.log(`[SENSOR] * Special handling: ${config.specialHandling}`);
    }
  }

  /**
   * v5.5.196: Z2M-style queryOnDeviceAnnounce
   *
   * When a sleepy device wakes up and announces itself, immediately send
   * a dataQuery to request all DPs. This is CRITICAL for battery sensors
   * like climate sensors that only wake periodically.
   *
   * Source: https://www.zigbee2mqtt.io/advanced/support-new-devices/02_support_new_tuya_devices.html
   * tuya.onEvent({queryOnDeviceAnnounce: true})
   */
  async onEndDeviceAnnounce() {
    this.log('[SENSOR-WAKE] ====================================================');
    this.log('[SENSOR-WAKE] [BELL] END DEVICE ANNOUNCE - Sleepy sensor woke up!');
    this.log('[SENSOR-WAKE] ====================================================');

    // WHY: IAS / ZCL sleepy sensors have no EF00. dataQuery on wake is a
    // no-op at best and can mark the device unreachable (water leak went
    // silent after the first successful report).
    const ep1 = this.zclNode?.endpoints?.[1];
    const hasEf00 = !!(ep1?.clusters?.tuya
      || ep1?.clusters?.manuSpecificTuya
      || ep1?.clusters?.[61184]
      || ep1?.clusters?.[0xEF00]);
    if (hasEf00) {
      try {
        await this._sendDataQueryOnWake();
      } catch (e) {
        this.log('[SENSOR-WAKE] [WARN] dataQuery failed:', e.message);
      }
    } else {
      this.log('[SENSOR-WAKE] no EF00 - skip dataQuery (IAS/ZCL sleepy)');
    }

    try {
      await this._reattachIasOnWake();
    } catch (e) {
      this.log('[SENSOR-WAKE] IAS re-attach failed:', e.message);
    }

    // Also send time sync for LCD devices
    if (this._sendTimeSync) {
      try {
        this.log('[SENSOR-WAKE] [TIME] Sending time sync to LCD device...');
        await this._sendTimeSync();
      } catch (e) {
        this.log('[SENSOR-WAKE] [WARN] Time sync failed:', e.message);
      }
    }

    // Call parent handler if exists
    if (super.onEndDeviceAnnounce) {
      await super.onEndDeviceAnnounce();
    }
  }

  /**
   * v5.5.196: Send dataQuery when device wakes up (Z2M style)
   * This triggers the device to report all its current values
   */
  async _sendDataQueryOnWake() {
    this.log('[SENSOR-WAKE] [OUT] Sending dataQuery to request all DPs...');

    const endpoint = this.zclNode?.endpoints?.[1];
    if (!endpoint) {
      this.log('[SENSOR-WAKE] [WARN] No endpoint 1');
      return;
    }

    // Find Tuya cluster
    const tuyaCluster = endpoint.clusters?.tuya
      || endpoint.clusters?.manuSpecificTuya
      || endpoint.clusters?.[61184]
      || endpoint.clusters?.[0xEF00];

    if (tuyaCluster && typeof tuyaCluster.dataQuery === 'function') {
      try {
        await tuyaCluster.dataQuery({ seq: Date.now() % 65535 });
        this.log('[SENSOR-WAKE] [OK] dataQuery sent via cluster.dataQuery()');
        return;
      } catch (e) {
        // Try alternative method
      }
    }

    // Alternative: Send command directly
    if (tuyaCluster && typeof tuyaCluster.command === 'function') {
      try {
        await tuyaCluster.command('dataQuery', { seq: Date.now() % 65535 });
        this.log('[SENSOR-WAKE] [OK] dataQuery sent via cluster.command()');
        return;
      } catch (e) {
        // Try next method
      }
    }

    // Use TuyaEF00Manager if available
    if (this.tuyaEF00Manager) {
      try {
        await this.tuyaEF00Manager.requestAllDPs?.();
        this.log('[SENSOR-WAKE] [OK] dataQuery sent via TuyaEF00Manager');
        return;
      } catch (e) {
        // Try fallback
      }
    }

    // Fallback: Request specific DPs from dpMappings
    const dpIds = Object.keys(this.dpMappings || {}).map(Number).filter(n => n > 0);
    if (dpIds.length > 0) {
      this.log(`[SENSOR-WAKE] [INFO] Requesting specific DPs: ${dpIds.join(', ')}`);
      for (const dpId of dpIds) {
        await this.requestDP?.(dpId).catch(() => { });
        await new Promise(r => safeSetTimeout(this, r, 100)); // Small delay between requests
      }
      this.log('[SENSOR-WAKE] [OK] DP requests sent');
    }
  }

  /**
   * v5.5.199: Hubitat-style packet tracking - register received packet
   * Called whenever data is received from the device
   */
  _registerRxPacket() {
    this._rxCounter = (this._rxCounter || 0) + 1;
    this._lastRxTimestamp = Date.now();

    // Mark device as available if it was offline
    if (this.getAvailable && !this.getAvailable()) {
      this.setAvailable().catch(() => { });
      this.log('[HEALTH] [OK] Device back online (packet received)');
    }
  }

  /**
   * v5.5.353: Handle battery DP updates with sanity checks and spam prevention
   * DPs 4, 14, 15, 100, 101 commonly used for battery reporting
   * Added throttling for ZG-204ZM devices that spam battery reports
   */
  _handleBatteryDP(dp, value) {
    // v6.1.1: Normalize high-DP battery reporting (ignore phantom 0%)
    // Many Tuya devices (esp. radar/presence) report 0% on DP101/110/121 before reading actual capacity
    if (value === 0 && (dp > 100 || !this._batteryReceivedOnce)) {
      this.log(`[BATTERY] [WARN] Ignoring phantom 0% report from DP${dp} (initial or high-DP)`);
      return;
    }

    // v5.5.793: Use VALIDATION constants
    if (typeof value === 'number' && value >= VALIDATION.BATTERY_MIN && value <= VALIDATION.BATTERY_MAX) {
      this._batteryReceivedOnce = true;
      // v5.5.366: GLOBAL battery throttling for ALL devices (4x4_Pete forum #851)
      // Prevents "battery spam" on devices that report battery with every DP
      const current = this.getCapabilityValue('measure_battery');
      const lastBatteryReport = this._lastBatteryReport || 0;
      const now = Date.now();
      const timeSinceLastReport = now - lastBatteryReport;
      const batteryChange = Math.abs((current || 0) - value);

      // P2689 - dynamic throttle (finer when SOC low); fallback to TIMING constants
      let accept = batteryChange >= TIMING.BATTERY_SIGNIFICANT_CHANGE
        || timeSinceLastReport > TIMING.BATTERY_THROTTLE_MS
        || lastBatteryReport === 0;
      try {
        const { shouldAcceptBatterySample } = require('../battery/SmartBatteryAdaptivePrecision');
        accept = shouldAcceptBatterySample({
          prev: current,
          next: value,
          lastTs: lastBatteryReport,
          now,
        }).accept;
      } catch (_e) { /* soft */ }

      if (accept) {
        this.log(`[BATTERY] [BAT] Battery: ${value}% (change: ${batteryChange}%, interval: ${Math.round(timeSinceLastReport / 1000)}s)`);
        this.safeSetCapabilityValue('measure_battery', parseFloat(value)).catch(() => { });
        // v5.8.69: Persist for sleeping device restore
        this.setStoreValue('last_battery_percentage', Math.round(value)).catch(() => {});
        this._lastBatteryReport = now;
      } else {
        // Suppress spam - don't log to reduce noise
      }
    }
  }

  /**
   * v5.5.199: Hubitat-style packet tracking - register transmitted packet
   * Called whenever we send a command to the device
   */
  _registerTxPacket() {
    this._txCounter = (this._txCounter || 0) + 1;
    this._lastTxTimestamp = Date.now();
  }

  /**
   * v5.5.199: SmartThings-style battery enum conversion
   * Converts Tuya battery state enum to percentage
   * @param {number} enumValue - Battery enum (0=low, 1=medium, 2=high)
   * @returns {number} Battery percentage
   */
  _convertBatteryEnum(enumValue) {
    const map = this.batteryEnumMap || { 0: 10, 1: 50, 2: 100 };
    return map[enumValue] ?? enumValue;
  }

  /**
   * v5.5.33: InitializeDataQuery for BOTH ZCL and Tuya queries
   */
  async _initHybridDataQuery() {
    try {
      const { DataQuery } = require('../zigbee/ZigbeeDataQuery');
      this.DataQuery = new DataQuery(this);
      await this.DataQuery.initialize();
      this.log('[HYBRID-QUERY] [OK]DataQuery initialized');

      // Schedule capability/method status log after 30 min
      this._scheduleCapabilityStatusLog();
    } catch (err) {
      this.log('[HYBRID-QUERY] Init failed:', err.message);
    }
  }

  /**
   * v5.5.33: Schedule capability status log after 30 minutes
   * This helps debug which data is missing and why
   */
  _scheduleCapabilityStatusLog() {
    this._capabilityStatusTimer = safeSetTimeout(this, async () => {
      if (this._destroyed) {return;}
      this.log('');
      this.log('===============================================================');
      this.log('[STAT] CAPABILITY STATUS REPORT (30 min after init)');
      this.log('===============================================================');

      // Get all capabilities
      const caps = this.getCapabilities();
      const missing = [];
      const present = [];

      for (const cap of caps) {
        const value = this.getCapabilityValue(cap);
        if (value === null || value === undefined) {
          if (cap.startsWith('tuya_dp_') || cap === 'tuya_cluster_event') {continue;}
          if (cap.startsWith('button.') && !String(this.driver?.id || '').includes('button')) {continue;}
          missing.push(cap);
        } else {
          present.push(`${cap}=${value}`);
        }
      }

      this.log(`[OK] Present (${present.length}): ${present.join(', ')}`);
      this.log(`[ERR] Missing (${missing.length}): ${missing.join(', ')}`);

      // Log protocol stats
      if (this._protocolStats) {
        this.log('[ZB] Protocol stats:');
        for (const [proto, stats] of Object.entries(this._protocolStats)) {
          if (stats && typeof stats.received !== 'undefined') {
            this.log(`   ${proto}: ${stats.received} messages`);
          } else {
            this.log(`   ${proto}: no data`);
          }
        }
      }

      // Log available clusters
      if (this.DataQuery?.zigbeeQuery) {
        await this.DataQuery.zigbeeQuery.logClusterInfo();
      }

      // If still missing data, force query
      if (missing.length > 0) {
        const skipForce = this._skipTuyaDataQuery || this._iasOnlyProfile
          || this._deviceProfile?.type === 'ias_zone';
        if (skipForce) {
          this.log('[SYNC] Skip force query (IAS-only / no EF00)');
        } else {
          this.log('[SYNC] Forcing query for missing data...');
          await this.DataQuery?.forceQuery?.().catch(() => { });
        }
      }

      this.log('===============================================================');
      this.log('');
    }, 30 * 60 * 1000); // 30 minutes
  }

  /**
   * v5.5.31: Initialize DataRecoveryManager for comprehensive data recovery
   */
  _initDataRecoveryManager() {
    try {
      this._dataRecoveryManager = new DataRecoveryManager(this, {
        maxRetries: 5,
        verbose: true,
        injectDefaults: true, // Inject defaults after multiple failures
      });
      // v7.5.39: Guard triggerRecovery to prevent crashes if class definition is cached/mismatched
      if (this._dataRecoveryManager && typeof this._dataRecoveryManager.triggerRecovery !== 'function') {
        this._dataRecoveryManager.triggerRecovery = async () => {
          if (typeof this._dataRecoveryManager.forceRecovery === 'function') {
            return this._dataRecoveryManager.forceRecovery();
          }
        };
      }
      this._dataRecoveryManager.initialize();
      this.log('[HYBRID-SENSOR] [OK] DataRecoveryManager initialized');
    } catch (err) {
      this.log('[HYBRID-SENSOR] DataRecoveryManager init failed:', err.message);
    }
  }

  /**
   * v5.5.30: Setup delayed data retry
   * If no data is received 4 minutes after pairing, force a DP query
   * This ensures sleepy devices report their values
   */
  _setupDelayedDataRetry() {
    // v5.11.99: Fast 10s retry for immediate feedback
    this._fastRetryTimer = safeSetTimeout(this, async () => {
      if (this._destroyed) {return;}
      if (this._checkMissingCapabilities().length > 0) {
        this.log('[FAST-RETRY] [PWR] 10s retry - querying device...');
        await this._sendDataQueryOnWake?.().catch(() => {});
      }
    }, TIMING.FAST_RETRY_DELAY_MS);

    this._dataRetryTimer = safeSetTimeout(this, async () => {
      if (this._destroyed) {return;}
      this.log('[DATA-RETRY] [TIME] 30s passed - checking for missing data...');

      // Check which capabilities are still null/undefined
      const missingCaps = this._checkMissingCapabilities();

      if (missingCaps.length > 0) {
        this.log(`[DATA-RETRY] [WARN] Missing data for: ${missingCaps.join(', ')}`);
        this.log('[DATA-RETRY] [SYNC] Forcing data query...');

        // Try multiple strategies to get data
        await this._forceDataRetry();
      } else {
        this.log('[DATA-RETRY] [OK] All capabilities have values - no retry needed');
      }
    }, TIMING.DATA_RETRY_DELAY_MS);

    this.log(`[DATA-RETRY] [TIME] Scheduled data check in ${TIMING.DATA_RETRY_DELAY_MS / 60000} minutes`);
  }

  /**
   * v5.5.30: Check which capabilities are missing values
   */
  _checkMissingCapabilities() {
    const missing = [];
    const capsToCheck = ['measure_temperature', 'measure_humidity', 'measure_battery'];

    for (const cap of capsToCheck) {
      if (this.hasCapability(cap)) {
        const value = this.getCapabilityValue(cap);
        if (value === null || value === undefined) {
          missing.push(cap);
        }
      }
    }

    return missing;
  }

  /**
   * v5.5.30: Force data retrieval using all available methods
   */
  async _forceDataRetry() {
    try {
      // Method 1: Query all DPs from dpMappings
      const dpIds = Object.keys(this.dpMappings || {}).map(Number).filter(n => !isNaN(n));
      if (dpIds.length > 0 && this.tuyaDataQuery) {
        this.log(`[DATA-RETRY] [ZB] Querying ${dpIds.length} DPs: [${dpIds.join(', ')}]`);
        await this.tuyaDataQuery(dpIds, {
          logPrefix: '[DATA-RETRY]',
          delayBetweenQueries: 100,
        }).catch(() => { });
      }

      // Method 2: Direct ZCL attribute reads
      await this._readZCLAttributes().catch(() => { });

      // Method 3: Refresh bindings
      await this._refreshClusterBindings().catch(() => { });

      // Schedule another check in 2 minutes
      this._scheduleSecondRetry();

    } catch (err) {
      this.log('[DATA-RETRY] Error:', err.message);
    }
  }

  /**
   * v5.5.30: Read ZCL attributes directly
   */
  async _readZCLAttributes() {
    const endpoint = this.zclNode?.endpoints?.[1];
    if (!endpoint) {return;}

    this.log('[DATA-RETRY] [DOC] Reading ZCL attributes...');

    // Temperature
    const tempCluster = endpoint.clusters?.temperatureMeasurement;
    if (tempCluster?.readAttributes) {
      try {
        const data = await tempCluster.readAttributes(['measuredValue']);
        if (data?.measuredValue != null) {
          const temp = data.measuredValue / 100;
          this.log(`[DATA-RETRY] [TEMP] Got temperature: ${temp}°C`);
          await this.safeSetCapabilityValue('measure_temperature', parseFloat(temp)).catch(() => { });
        }
      } catch (e) { /* silent */ }
    }

    // Humidity (P127: same X10 scale as ZCL listener - GH #516)
    const humCluster = endpoint.clusters?.relativeHumidityMeasurement
      || endpoint.clusters?.relativeHumidity
      || endpoint.clusters?.msRelativeHumidity;
    if (humCluster?.readAttributes) {
      try {
        const data = await humCluster.readAttributes(['measuredValue']);
        if (data?.measuredValue != null) {
          const hum = this._scaleZclHumidity(data.measuredValue);
          if (hum != null) {
            this.log(`[DATA-RETRY] [WET] Got humidity: ${hum}% (raw=${data.measuredValue})`);
            await this.safeSetCapabilityValue('measure_humidity', parseFloat(hum)).catch(() => { });
          }
        }
      } catch (e) { /* silent */ }
    }

    // Battery - v5.5.103: Enhanced with fallback strategies (Peter's fix)
    await this._readBatteryWithFallback(endpoint);
  }

  /**
   * v5.5.103: Enhanced battery reading with multiple fallback strategies
   * (Peter's fix from SOS button - now global for ALL battery devices)
   */
  async _readBatteryWithFallback(endpoint) {
    // WHY(P2757 / Bastien pile drain): never proactive PowerCfg TX on sleepy/coin
    try {
      const { shouldProactivePowerCfgRead } = require('../zigbee/PowerClusterPolicy');
      if (!shouldProactivePowerCfgRead(this)) {
        this.log('[BATTERY] P2757 skip _readBatteryWithFallback (sleepy/coin listen-only)');
        return null;
      }
    } catch (_e) { /* soft */ }

    const ep = endpoint || this.zclNode?.endpoints?.[1];
    const powerCluster = ep?.clusters?.powerConfiguration || ep?.clusters?.genPowerCfg;

    if (!powerCluster?.readAttributes) {
      this.log('[BATTERY] [WARN] No powerConfiguration cluster available');
      return null;
    }

    // Strategy 1: batteryPercentageRemaining (standard ZCL)
    try {
      const result = await powerCluster.readAttributes(['batteryPercentageRemaining']);
      if (result?.batteryPercentageRemaining !== undefined && result.batteryPercentageRemaining !== 255) {
        const percent = normalizeZclBatteryPercent(
          result.batteryPercentageRemaining,
          { manufacturer: manufacturerOf(this), treat200AsSentinel: true }, // P3635
        );
        if (percent == null) {return null;}
        require('../battery/zcl-percent').markWaterPercentage(this);
        this.log(`[BATTERY] [BAT] Strategy 1 (percentage): ${percent}%`);
        await this.safeSetCapabilityValue('measure_battery', parseFloat(percent)).catch(() => { });
        return percent;
      }
    } catch (e) {
      this.log('[BATTERY] Strategy 1 failed, trying voltage...');
    }

    // Strategy 2: batteryVoltage (fallback)
    try {
      const result = await powerCluster.readAttributes(['batteryVoltage']);
      if (result?.batteryVoltage !== undefined && result.batteryVoltage > 0) {
        if (require('../battery/zcl-percent').waterPercentageKnown(this)) {return this.getCapabilityValue?.('measure_battery') ?? null;}
        // Generic: 3.0V = 100%, 2.0V = 0% (CR2450/CR2032/CR123A common range)
        const voltage = result.batteryVoltage / 10;
        // v5.8.67: Non-linear curve instead of broken linear formula
        const percent = this._voltageToPercentCurve(Math.round(voltage * 1000));
        this.log(`[BATTERY] [BAT] Strategy 2 (voltage): ${voltage}V -> ${percent}%`);
        await this.safeSetCapabilityValue('measure_battery', parseFloat(percent)).catch(() => { });
        return percent;
      }
    } catch (e) {
      this.log('[BATTERY] Strategy 2 (voltage) also failed');
    }

    // Strategy 3: Read all available battery attributes
    try {
      const allAttrs = await powerCluster.readAttributes([
        'batteryPercentageRemaining',
        'batteryVoltage',
        'batteryAlarmState'
      ]);
      this.log('[BATTERY] [BAT] All battery attrs:', JSON.stringify(allAttrs));

      if (allAttrs?.batteryPercentageRemaining !== undefined && allAttrs.batteryPercentageRemaining !== 255) {
        const percent = normalizeZclBatteryPercent(
          allAttrs.batteryPercentageRemaining,
          { manufacturer: manufacturerOf(this), treat200AsSentinel: true }, // P3635
        );
        if (percent == null) {return null;}
        require('../battery/zcl-percent').markWaterPercentage(this);
        await this.safeSetCapabilityValue('measure_battery', parseFloat(percent)).catch(() => { });
        return percent;
      }
    } catch (e) {
      // Silent - device may have gone back to sleep
    }

    return null;
  }

  /**
   * v5.5.30: Refresh cluster bindings
   */
  async _refreshClusterBindings() {
    const endpoint = this.zclNode?.endpoints?.[1];
    if (!endpoint) {return;}

    this.log('[DATA-RETRY] [LINK] Refreshing bindings...');

    const clusters = [
      'temperatureMeasurement',
      'relativeHumidityMeasurement',
      'powerConfiguration',
    ];

    for (const clusterName of clusters) {
      const cluster = endpoint.clusters?.[clusterName];
      if (cluster?.bind) {
        try {
          await cluster.bind();
          this.log(`[DATA-RETRY] [OK] Bound ${clusterName}`);
        } catch (e) { /* silent */ }
      }
    }
  }

  /**
   * v5.5.30: Schedule a second retry after 2 more minutes if still missing data
   */
  _scheduleSecondRetry() {
    // v5.5.793: Use TIMING constant
    this._secondRetryTimer = safeSetTimeout(this, async () => {
      if (this._destroyed) {return;}
      const stillMissing = this._checkMissingCapabilities();

      if (stillMissing.length > 0) {
        this.log(`[DATA-RETRY] [WARN] Still missing: ${stillMissing.join(', ')}`);
        this.log('[DATA-RETRY] [HIT] Sending DP burst...');

        // WHY(P3443 / diag 95bd1464 ZG-204ZK): +60 s burst lands after the wake window of a sleepy
        // no-poll radar (needsPolling:false) - the frames only queue; the device reports on its own.
        let noPollSleepy = false;
        try {
          const rc = typeof this._getRadarConfig === 'function' ? this._getRadarConfig() : null;
          noPollSleepy = !!rc && rc.needsPolling === false && this.mainsPowered !== true;
        } catch (_e) { noPollSleepy = false; }
        if (noPollSleepy) {
          this.log('[P3443] DP burst skipped (sleepy no-poll profile)');
          return;
        }
        // Last resort: DP burst query
        const dpIds = Object.keys(this.dpMappings || {}).map(Number).filter(n => !isNaN(n));
        if (dpIds.length > 0 && this.tuyaDataQuery) {
          await this.tuyaDataQuery(dpIds, {
            logPrefix: '[DATA-RETRY-BURST]',
            delayBetweenQueries: 50,
          }).catch(() => { });
        }
      } else {
        this.log('[DATA-RETRY] [OK] All data received after retry');
      }
    }, TIMING.SECOND_RETRY_DELAY_MS);
  }

  /**
   * Log protocol statistics after warmup period
   */
  _logProtocolStats() {
    this.log('[HYBRID] ========================================================');
    this.log('[HYBRID] [STAT] Protocol Statistics (after 4h warmup):');
    if (this._protocolStats) {
      for (const [proto, stats] of Object.entries(this._protocolStats)) {
        if (stats && stats.received > 0) {
          this.log(`[HYBRID]   [OK] ${proto}: ${stats.received} messages received`);
        } else {
          this.log(`[HYBRID]   [OFF] ${proto}: no messages`);
        }
      }
    }
    this.log('[HYBRID] ========================================================');
  }

  /**
   * Setup IAS Zone listeners for contact/motion/water/smoke sensors
   * v5.5.807: SDK3 COMPLIANCE - Per Homey documentation:
   *   - Use onZoneEnrollRequest method assignment (not event listener)
   *   - Send proactive Zone Enroll Response on init
   *   - Homey v8.1.1+ auto-writes CIE address during pairing
   * v5.5.600: Added IAS Zone enrollment handling for TS0203 and similar sensors
   */
  async _setupIASZoneListeners(zclNode) {
    this.log('[IAS] ========================================================');
    this.log('[IAS] v5.5.807: Setting up IAS Zone listeners (SDK3 compliant)...');
    
    const endpoint = zclNode?.endpoints?.[1];
    if (!endpoint) {
      this.log('[IAS] [WARN] No endpoint 1 found');
      return;
    }
    
    const iasCluster = endpoint?.clusters?.iasZone || endpoint?.clusters?.ssIasZone || endpoint?.clusters?.[0x0500] || endpoint?.clusters?.[1280];
    if (!iasCluster) {
      this.log('[IAS] [WARN] No IAS Zone cluster found on endpoint 1');
      return;
    }
    
    this.log('[IAS] [OK] IAS Zone cluster found');

    // =======================================================================
    // v5.5.807: SDK3 COMPLIANT IAS ZONE ENROLLMENT
    // Per Homey SDK3 docs: https://apps.developer.homey.app/wireless/zigbee
    // - Homey v8.1.1+ auto-writes CIE address during pairing (step 2 of commissioning)
    // - Apps must handle Zone Enroll Request and respond with Zone Enroll Response
    // - Use method assignment (onZoneEnrollRequest = fn), not event listener
    // - Send proactive Zone Enroll Response on init (request may have been missed)
    // =======================================================================
    try {
      // v5.5.807: SDK3 PATTERN - Use method assignment for zone enroll request handler
      // This is the correct pattern per zigbee-clusters documentation
      iasCluster.onZoneEnrollRequest = async (data) => {
        this.log('[IAS] [IN] Zone enroll request received:', data);
        try {
          // Respond with successful enrollment. zoneId 10 = Homey/Peter pattern
          // (zoneId 0/weak enrollment -> stuck "Laatste waarde onbekend", no alarms).
          await iasCluster.zoneEnrollResponse({
            enrollResponseCode: 0, // Success
            zoneId: 10
          });
          this.log('[IAS] [OK] Zone enrollment response sent successfully');
        } catch (err) {
          this.log('[IAS] [WARN] Zone enrollment response failed:', err.message);
        }
      };
      
      // v5.5.807: SDK3 BEST PRACTICE - Send proactive Zone Enroll Response on init
      // Per SDK3 docs: "the driver could send a Zone Enroll Response when initializing
      // regardless of having received the Zone Enroll Request"
      // This handles cases where request was sent before driver was ready
      try {
        if (typeof iasCluster.zoneEnrollResponse === 'function') {
          await iasCluster.zoneEnrollResponse({
            enrollResponseCode: 0, // Success
            zoneId: 10
          });
          this.log('[IAS] [OK] Proactive Zone Enroll Response sent (SDK3 best practice)');
        }
      } catch (proactiveErr) {
        // This is expected to fail if device is already enrolled - that's OK
        this.log(`[IAS] [INFO] Proactive enrollment response: ${proactiveErr.message}`);
      }

      // v5.5.807: SDK3 COMPLIANT - Check enrollment status and handle re-enrollment
      // Per Homey SDK3 docs: Homey v8.1.1+ auto-writes CIE address during pairing
      // If CIE is null/zero, device may need re-pairing (not manual CIE write)
      try {
        if (typeof iasCluster.readAttributes === 'function') {
          const cieAttrs = await iasCluster.readAttributes(['iasCieAddress', 'zoneState', 'zoneId']).catch(() => ({}));
          const currentCie = cieAttrs?.iasCieAddress;
          const zoneState = cieAttrs?.zoneState;
          const zoneId = cieAttrs?.zoneId;
          
          this.log(`[IAS] [DOC] Current CIE: ${currentCie}, Zone state: ${zoneState}, Zone ID: ${zoneId}`);
          
          // v5.5.807: Check for null/zero CIE address indicating enrollment failure
          const isNullCie = !currentCie || 
            currentCie === '00:00:00:00:00:00:00:00' ||
            currentCie === '0x0000000000000000' ||
            (typeof currentCie === 'string' && currentCie.replace(/[:\-0x]/g, '') === '0000000000000000');
          
          if (isNullCie) {
            this.log('[IAS] [WARN] CIE address is NULL/ZERO - device NOT enrolled to Homey!');
            
            // v5.12.1: Use fullEnrollmentFlow() - complete sequence: listener + CIE write + enroll response + poll
            const ieeeManager = new IEEEAdvancedEnrollment(this);
            // zoneId MUST be 10 (Homey / IASZoneManager / SOS Peter #2134).
            // zoneId 1 left water/contact sensors enrolled-but-silent.
          const sleepy = this.hasCapability?.('measure_battery') && this.mainsPowered !== true;
          if (sleepy) {
            // WHY: Peter #2183 contact/water - 10s CIE poll at boot times out
            // and blocks onNodeInit. Listeners are already on; enroll on announce.
            this._iasEnrollmentPending = true;
            this.log('[IAS] sleepy - skip 10s CIE poll; retry on announce');
          } else {
            const enrolled = await ieeeManager.fullEnrollmentFlow({ zoneId: 10, maxWait: 10000 }).catch(() => false);
            this.log(`[IAS] fullEnrollmentFlow result: ${enrolled}`);
            
            if (enrolled) {
              this._iasEnrollmentFailed = false;
              this.unsetWarning?.().catch(() => {});
              this.log('[IAS] [OK] Full enrollment flow succeeded');
            } else {
              const isTuyaDP = this._protocolInfo?.isTuyaDP || this._protocolInfo?.hasTuyaCluster;
              this.log('[IAS] [WARN] Cannot get Homey IEEE address for CIE write');
              this._iasEnrollmentFailed = true;
              
              if (!isTuyaDP) {
                this.log('[IAS] [ERR] Pure IAS device needs re-pairing');
                this.setWarning?.('IAS Zone enrollment failed. Please remove and re-add this device.').catch(() => {});
              } else {
                this.log('[IAS] [WARN] device - IAS enrollment failed, DP may not carry contact state');
                this.setWarning?.('IAS enrollment failed. If sensor not responding, remove and re-add device.').catch(() => {});
              }
            }
          }
            // v5.12.1: Verification now handled inside fullEnrollmentFlow().pollZoneState()
          } else {
            this.log('[IAS] [OK] CIE address present - device should be enrolled');
            this._iasEnrollmentFailed = false;
          }
        }
      } catch (e) {
        this.log(`[IAS] [WARN] CIE check error: ${e.message}`);
      }

      // v5.8.22: Explicit IAS Zone binding (blutch32 #1362 - TS0203 not reporting)
      const sleepyBind = this.hasCapability?.('measure_battery') && this.mainsPowered !== true;
      if (!sleepyBind) {
        try {
          if (endpoint.bind) {await endpoint.bind('iasZone').catch(() => {});}
          this.log('[IAS] [OK] IAS Zone bound');
        } catch (e) { this.log(`[IAS] [INFO] Bind: ${e.message}`); }
      } else {
        this.log('[IAS] sleepy - skip boot IAS bind (retry on announce)');
      }

      // Try to read current zone status on init (mains only - sleepy times out)
      if (!sleepyBind && typeof iasCluster.readAttributes === 'function') {
        try {
          const attrs = await iasCluster.readAttributes(['zoneStatus', 'zoneState', 'zoneType']);
          this.log('[IAS] [DOC] Initial zone attributes:', JSON.stringify(attrs));
          if (attrs?.zoneStatus !== undefined) {
            this._handleIASZoneStatus(attrs.zoneStatus);
          }
        } catch (e) {
          this.log('[IAS] [WARN] Zone attributes read skipped:', e.message);
        }
      }
    } catch (enrollErr) {
      this.log('[IAS] [WARN] Enrollment setup skipped:', enrollErr.message);
    }

    // Listen for zone status changes (once - re-attach on wake must not stack)
    if (!this._iasZoneListenersReady && typeof iasCluster.on === 'function') {
      this._p3643BindListener('ias:attr.zoneStatus', iasCluster, 'attr.zoneStatus', (status) => {
        if (this._destroyed) { return; }
        if (this._protocolStats?.iasZone) {
          this._protocolStats.iasZone.received++;
          this._protocolStats.iasZone.lastTime = Date.now();
        }
        this.log(`[IAS] [IN] Zone status: ${status}`);
        this._handleIASZoneStatus(status);
      });

      this._p3643BindListener('ias:zoneStatusChangeNotification', iasCluster, 'zoneStatusChangeNotification', (data) => {
        if (this._destroyed) { return; }
        if (this._protocolStats?.iasZone) {
          this._protocolStats.iasZone.received++;
          this._protocolStats.iasZone.lastTime = Date.now();
        }
        this.log(`[IAS] [IN] Zone notification: ${boundedJson(data)}`);
        // v5.5.645: Handle both direct and nested zoneStatus
        const status = data?.zoneStatus ?? data?.payload?.zoneStatus ?? data;
        this._handleIASZoneStatus(status);
      });
    }

    if (!this._iasZoneListenersReady && !iasCluster._p3613ZoneNotifyWired) {
      const prevZoneNotify = iasCluster.onZoneStatusChangeNotification;
      iasCluster._p3613ZoneNotifyWired = true;
      iasCluster.onZoneStatusChangeNotification = (data) => {
        if (typeof prevZoneNotify === 'function') {
          try { prevZoneNotify.call(iasCluster, data); } catch (e) { this.log(`[IAS] [WARN] prev onZoneStatusChangeNotification: ${e.message}`); }
        }
        if (this._protocolStats?.iasZone) {
          this._protocolStats.iasZone.received++;
          this._protocolStats.iasZone.lastTime = Date.now();
        }
        this.log(`[IAS] [IN] Zone notification (SDK3 cb): ${boundedJson(data)}`);
        const status = data?.zoneStatus ?? data?.payload?.zoneStatus ?? data;
        this._handleIASZoneStatus(status);
      };
    }

    this.log('[IAS] [OK] IAS Zone listeners active (with enrollment support)');
    this._iasZoneListenersReady = true;
  }

  /**
   * Re-attach IAS listeners and send enroll on sleepy wake.
   * WHY: Peter #2183 - after app update, Homey drops IAS listeners; contact
   * overrode announce without re-enroll so windows never fired Flows.
   * Do not stack .on() listeners; do not poll zoneState here.
   */
  async _reattachIasOnWake() {
    const endpoint = this.zclNode?.endpoints?.[1];
    const iasCluster = endpoint?.clusters?.iasZone
      || endpoint?.clusters?.ssIasZone
      || endpoint?.clusters?.[0x0500]
      || endpoint?.clusters?.[1280];
    if (!iasCluster) {return false;}

    if (!this._iasZoneListenersReady) {
      await this._setupIASZoneListeners(this.zclNode);
      return true;
    }

    try {
      iasCluster.onZoneEnrollRequest = async (data) => {
        this.log('[IAS] [IN] Zone enroll request on wake:', data);
        await iasCluster.zoneEnrollResponse({
          enrollResponseCode: 0,
          zoneId: 10
        }).catch(() => {});
      };
      if (typeof iasCluster.zoneEnrollResponse === 'function') {
        await iasCluster.zoneEnrollResponse({
          enrollResponseCode: 0,
          zoneId: 10
        });
        this._iasEnrollmentPending = false;
        this.log('[IAS] [OK] Wake enroll response sent (zoneId 10)');
      }
      // Restore bind + short zoneStatus read while the node is actually awake.
      const BootBudget = require('../performance/BootBudget');
      if (endpoint.bind && BootBudget.shouldTxSleepy(this)) {
        await endpoint.bind('iasZone').catch(() => {});
      }
      if (typeof iasCluster.readAttributes === 'function' && BootBudget.shouldTxSleepy(this)) {
        const attrs = await Promise.race([
          iasCluster.readAttributes(['zoneStatus']),
          new Promise((_, rej) => this.homey.setTimeout(() => rej(new Error('timeout')), 1500))
        ]).catch(() => null);
        if (attrs?.zoneStatus !== undefined) {
          this._handleIASZoneStatus(attrs.zoneStatus);
        }
      }
    } catch (err) {
      this._iasEnrollmentPending = true;
      this.log('[IAS] wake enroll deferred:', err.message);
    }
    return true;
  }

  /**
   * Handle IAS Zone status (contact, motion, water, smoke, gas, CO, vibration, SOS)
   * v5.5.143: Context-aware mapping based on manufacturerName/driverType
   * v5.5.549: FIX Lasse_K - Water leak sensors may use alarm1 OR alarm2
   * v5.5.601: FIX Buffer handling for zone status (HOBEIAN sensors)
   */
  _handleIASZoneStatus(status) {
    try {
      require('../performance/BootBudget').markRadioActivity(this);
    } catch (_e) { /* keep IAS path */ }
    // v5.5.601: Handle Buffer format (some devices return Buffer instead of number)
    let statusValue = status;
    if (status && typeof status === 'object') {
      if (Buffer.isBuffer(status)) {
        // Buffer: [lowByte, highByte] -> combine to 16-bit value
        statusValue = status.length >= 2 ? (status[1] << 8) | status[0] : status[0] || 0;
        this.log(`[IAS] [SYNC] Converted Buffer [${Array.from(status).join(',')}] -> ${statusValue}`);
      } else if (status.type === 'Buffer' && Array.isArray(status.data)) {
        // JSON Buffer format: { type: 'Buffer', data: [0, 0] }
        const data = status.data;
        statusValue = data.length >= 2 ? (data[1] << 8) | data[0] : data[0] || 0;
        this.log(`[IAS] [SYNC] Converted JSON Buffer [${data.join(',')}] -> ${statusValue}`);
      } else if (typeof status.value === 'number') {
        statusValue = status.value;
      } else if (typeof status.zoneStatus === 'number') {
        // v5.5.645: Handle {zoneStatus: X} from zoneStatusChangeNotification
        statusValue = status.zoneStatus;
        this.log(`[IAS] [SYNC] Extracted zoneStatus -> ${statusValue}`);
      }
    }
    
    // Peter #2184: never parseInt(object)->0 (logged 0x[object Object], overlay DP1)
    if (typeof statusValue !== 'number' || !Number.isFinite(statusValue)) {
      const fromNamed = status && typeof status === 'object'
        && ('alarm1' in status || 'alarm2' in status);
      const fromGet = status && typeof status.get === 'function'
        ? { a1: status.get('alarm1'), a2: status.get('alarm2') }
        : null;
      if (fromNamed) {
        statusValue = (status.alarm1 ? 1 : 0) | (status.alarm2 ? 2 : 0)
          | (status.tamper ? 4 : 0)
          | (status.batteryLow || status.battery ? 8 : 0);
        this.log(`[IAS] [SYNC] Bitmap bits -> ${statusValue}`);
      } else if (fromGet && (fromGet.a1 !== undefined || fromGet.a2 !== undefined)) {
        statusValue = (fromGet.a1 ? 1 : 0) | (fromGet.a2 ? 2 : 0);
        this.log(`[IAS] [SYNC] Bitmap get() bits -> ${statusValue}`);
      } else {
        this.log(`[IAS] Ignoring invalid zoneStatus (${Object.prototype.toString.call(status)}) - do not overlay DP1`);
        return;
      }
    }
    
    const alarm1 = (statusValue & 0x01) !== 0; // Bit 0: Zone alarm 1
    const alarm2 = (statusValue & 0x02) !== 0; // Bit 1: Zone alarm 2
    const tamper = (statusValue & 0x04) !== 0; // Bit 2: Tamper
    const battery = (statusValue & 0x08) !== 0; // Bit 3: Battery low

    // =======================================================================
    // v5.5.143: CONTEXT-AWARE IAS ZONE MAPPING
    // Get correct capability based on manufacturerName/driverType
    // =======================================================================
    const mfr = this._protocolInfo?.mfr || this.getSetting('zb_manufacturer_name') || '';
    const driverType = this.driver?.id || '';

    // Get the correct capability for alarm1 based on device type
    const primaryCapability = getIasZoneCapability(mfr, driverType);

    // WHY(P3432b / deCONZ#8573): radar configs with noIasMotion:true (e.g. HOBEIAN ZG-204ZK)
    // expose a broken IAS Zone 0x0500 that sticks at 0x0001 after enroll; rely on Tuya DP1.
    const radarCfgIas = typeof this._getRadarConfig === 'function' ? this._getRadarConfig() : null;
    if (primaryCapability === 'alarm_motion' && (radarCfgIas?.noIasMotion === true || this._radarIasFallbackBlocked(radarCfgIas))) {
      if (!this._noIasMotionLogged) {
        this._noIasMotionLogged = true;
        this.log(`[IAS] P3432b ignoring IAS alarm_motion (noIasMotion profile: ${radarCfgIas.configName || 'radar'})`);
      }
      return;
    }

    // =======================================================================
    // v5.5.549: FIX - Some sensors use alarm2 instead of alarm1
    // Water leak sensors: Some use bit 0, some use bit 1, some use both
    // Smoke/Gas/CO sensors: Same issue
    // Solution: Use alarm1 OR alarm2 for these sensor types
    // =======================================================================
    const usesBothAlarmBits = ['alarm_water', 'alarm_smoke', 'alarm_gas', 'alarm_co'].includes(primaryCapability);
    let alarmValue = usesBothAlarmBits ? alarm1 || alarm2 : alarm1;

    // =======================================================================
    // v5.8.85: FIX - Double inversion bug (Lasse_K forum)
    // alarm_contact is handled in the contact-specific XOR block below (line ~1657)
    // Previously this block also handled alarm_contact, causing invert_contact
    // to be applied TWICE (here + XOR block), canceling itself out.
    // Now only alarm_motion is handled here; alarm_contact uses XOR logic only.
    // =======================================================================
    if (primaryCapability === 'alarm_motion') {
      const { applyPolarity, observeRaw } = require('../managers/AlarmPolarityManager');
      observeRaw(this, alarmValue, 'motion');
      const { value, meta } = applyPolarity(this, alarmValue, 'motion');
      if (value !== alarmValue) {
        this.log(`[IAS] [SYNC] Motion polarity (${meta.reason}): ${alarmValue} -> ${value}`);
      }
      alarmValue = value;
    }
    
    // =======================================================================
    // Water / contact / SOS polarity - AlarmPolarityManager (lists + XOR + smart)
    // =======================================================================
    if (primaryCapability === 'alarm_water') {
      const { applyPolarity, observeRaw } = require('../managers/AlarmPolarityManager');
      observeRaw(this, alarmValue, 'water');
      const { value, meta } = applyPolarity(this, alarmValue, 'water');
      if (value !== alarmValue) {
        this.log(`[IAS] [SYNC] Water polarity (${meta.reason}): ${alarmValue} -> ${value}`);
      }
      alarmValue = value;
    }
    
    if (primaryCapability === 'alarm_contact') {
      const { applyPolarity, observeRaw } = require('../managers/AlarmPolarityManager');
      observeRaw(this, alarmValue, 'contact');
      const { value, meta } = applyPolarity(this, alarmValue, 'contact');
      if (value !== alarmValue) {
        this.log(`[IAS] [SYNC] Contact polarity (${meta.reason}): ${alarmValue} -> ${value}`);
      }
      alarmValue = value;
    }

    if (primaryCapability === 'alarm_sos' || primaryCapability === 'alarm_generic') {
      const { applyPolarity, observeRaw } = require('../managers/AlarmPolarityManager');
      observeRaw(this, alarmValue, 'sos');
      const { value, meta } = applyPolarity(this, alarmValue, 'sos');
      if (value !== alarmValue) {
        this.log(`[IAS] [SYNC] SOS polarity (${meta.reason}): ${alarmValue} -> ${value}`);
      }
      alarmValue = value;
    }

    // (legacy inline water/contact invert blocks replaced by AlarmPolarityManager above)

    // v5.5.645: FIX - use statusValue (number) not status (may be Buffer/object)
    this.log(`[IAS-CTX] [GOAL] Zone status=${statusValue} (0x${statusValue.toString(16)}) -> ${primaryCapability}=${alarmValue} (alarm1=${alarm1}, alarm2=${alarm2}, mfr: ${mfr})`);

    // v5.8.3: FIX - Motion holdoff to prevent false "no motion" triggers (Forum #1335 FinnKje)
    // PIR sensors send periodic zoneStatus=0 reports even when room is occupied
    // This causes many false "no motion" flow triggers
    // Solution: Delay "no motion" state by configurable holdoff time (default 60s)
    if (primaryCapability === 'alarm_motion') {
      this._handleMotionWithHoldoff(alarmValue);
      // Skip normal capability setting - holdoff handler manages it
    } else if (this.hasCapability(primaryCapability)) {
      // v5.9.7: Mark IAS origin so contact_sensor device.js skips auto-inversion
      if (primaryCapability === 'alarm_contact') {this._iasOriginatedAlarm = true;}
      // v5.11.5: Same pattern for water sensor - prevent double-inversion (Lasse_K forum)
      if (primaryCapability === 'alarm_water') {this._iasOriginatedWaterAlarm = true;}
      this._setAlarmOrSafeCapability(primaryCapability, alarmValue).finally(() => {
        // v5.12.1: Reset IAS origin flags after setCapabilityValue - prevents stale flag
        if (primaryCapability === 'alarm_contact') {this._iasOriginatedAlarm = false;}
        if (primaryCapability === 'alarm_water') {this._iasOriginatedWaterAlarm = false;}
      });
    } else {
      // Fallback: try all known alarm capabilities
      const fallbackCaps = ['alarm_contact', 'alarm_motion', 'alarm_water', 'alarm_smoke', 'alarm_gas', 'alarm_co', 'alarm_vibration', 'alarm_generic.vibration', 'alarm_sos'];
      for (const cap of fallbackCaps) {
        if (this.hasCapability(cap)) {
          const usesBoth = ['alarm_water', 'alarm_smoke', 'alarm_gas', 'alarm_co'].includes(cap);
          const value = usesBoth ? alarm1 || alarm2 : alarm1;
          if (cap === 'alarm_contact') {this._iasOriginatedAlarm = true;}
          if (cap === 'alarm_water') {this._iasOriginatedWaterAlarm = true;}
          this._setAlarmOrSafeCapability(cap, value).finally(() => {
            if (cap === 'alarm_contact') {this._iasOriginatedAlarm = false;}
            if (cap === 'alarm_water') {this._iasOriginatedWaterAlarm = false;}
          });
          this.log(`[IAS-CTX] [NOTE] Fallback: ${cap}=${value}`);
          break;
        }
      }
    }

    // Tamper is universal
    if (this.hasCapability('alarm_tamper')) {
      this.safeSetCapabilityValue('alarm_tamper', tamper).catch(() => {});
    }

    // Battery low is universal
    if (this.hasCapability('alarm_battery') && battery) {
      this.safeSetCapabilityValue('alarm_battery', battery).catch(() => {});
    }
  }

  // v5.8.3: Motion holdoff (Forum #1335 FinnKje)
  // v9.0.40: Keep-alive timeout prevents occupancy sensors from getting stuck in "detected" state
  _handleMotionWithHoldoff(motionDetected) {
    const holdoffMs = (this.getSetting?.('motion_holdoff') ?? 60) * 1000;
    if (motionDetected) {
      if (this._motionHoldoffTimer) {clearTimeout(this._motionHoldoffTimer);}
      this._motionHoldoffTimer = null;
      this.safeSetCapabilityValue('alarm_motion', true).catch(() => {});

      // v9.0.40: Keep-alive timeout - auto-clear alarm_motion if no further reports arrive
      // Prevents sensors from getting permanently stuck in "detected" state
      const keepAliveMs = (this.getSetting?.('keep_alive_timeout') || 90) * 1000;
      if (this._keepAliveTimer) {clearTimeout(this._keepAliveTimer);}
      this._keepAliveTimer = (this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : globalThis.setTimeout)(() => {
        if (this._destroyed) {return;}
        this.log('[MOTION] [TIME] Keep-alive timeout - auto-clearing stale motion');
        this.safeSetCapabilityValue('alarm_motion', false).catch(() => {});
        this._keepAliveTimer = null;
      }, keepAliveMs);

      return;
    }
    if (holdoffMs <= 0) { this.safeSetCapabilityValue('alarm_motion', false).catch(() => {}); return; }
    if (this._motionHoldoffTimer) {return;} // Already pending
    this.log(`[MOTION] [TIME] No motion - holdoff ${holdoffMs/1000}s before clearing`);
    this._motionHoldoffTimer = (this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : globalThis.setTimeout)(() => {
      if (this._destroyed) {return;}
      this._motionHoldoffTimer = null;
      this.safeSetCapabilityValue('alarm_motion', false).catch(() => {});
      this.log('[MOTION] [OK] Holdoff expired - motion cleared');
    }, holdoffMs);
  }

  // ===========================================================================
  // PROTOCOL DETECTION
  // ===========================================================================

  _detectProtocol() {
    try {
      const { applyIntelligentProtocol } = require('../protocol/IntelligentProtocolDetect');
      const info = applyIntelligentProtocol(this, this.zclNode);
      if (info.hasTuyaCluster) {
        this.log('[PROTOCOL] [OK] Tuya cluster (0xEF00) detected');
      }
      this.log(`[PROTOCOL] ${info.protocol} (${info.reason}) hybrid=${!!info.listenHybrid}`);
      return info;
    } catch (err) {
      this.error('[PROTOCOL] Detection error:', err.message);
      return {
        protocol: 'HYBRID',
        isTuyaDP: false,
        isPureTuyaDP: false,
        listenHybrid: true,
        isStandardZCL: false,
        modelId: '',
        mfr: '',
        reason: 'detect_error_fallback_hybrid',
      };
    }
  }

  // ===========================================================================
  // v5.5.103: DYNAMIC CLUSTER DETECTION (Peter's fix - global)
  // Detects which ZCL clusters are actually available on the device
  // ===========================================================================

  _detectAvailableClusters() {
    const ep1 = this.zclNode?.endpoints?.[1];

    // Store detected clusters
    this._availableClusters = {
      temperature: !!(ep1?.clusters?.temperatureMeasurement || ep1?.clusters?.msTemperatureMeasurement),
      humidity: !!(ep1?.clusters?.relativeHumidity || ep1?.clusters?.relativeHumidityMeasurement || ep1?.clusters?.msRelativeHumidity),
      illuminance: !!(ep1?.clusters?.illuminanceMeasurement || ep1?.clusters?.msIlluminanceMeasurement),
      battery: !!(ep1?.clusters?.powerConfiguration || ep1?.clusters?.genPowerCfg),
      occupancy: !!(ep1?.clusters?.occupancySensing || ep1?.clusters?.msOccupancySensing),
      iasZone: !!(ep1?.clusters?.iasZone || ep1?.clusters?.ssIasZone),
      pressure: !!(ep1?.clusters?.pressureMeasurement || ep1?.clusters?.msPressureMeasurement),
      onOff: !!(ep1?.clusters?.onOff || ep1?.clusters?.genOnOff),
      tuya: !!(ep1?.clusters?.tuya || ep1?.clusters?.manuSpecificTuya || ep1?.clusters?.[61184])
    };

    this.log('[CLUSTERS] Detected clusters:', JSON.stringify(this._availableClusters));
    return this._availableClusters;
  }

  /** v5.5.103: Check if device has a specific cluster */
  hasCluster(clusterName) {
    if (!this._availableClusters) {this._detectAvailableClusters();}
    return this._availableClusters?.[clusterName] || false;
  }

  // ===========================================================================
  // CAPABILITY MIGRATION
  // ===========================================================================

  async _migrateCapabilities() {
    // v5.5.103: Detect clusters first
    if (!this._availableClusters) {this._detectAvailableClusters();}

    const requiredCaps = this.sensorCapabilities;

    for (const cap of requiredCaps) {
      // v5.5.103: Skip capabilities if cluster not available (prevents timeouts)
      if (this._shouldSkipCapability(cap)) {
        this.log(`[MIGRATE] [SKIP] Skipping ${cap} - cluster not available`);
        continue;
      }

      if (!this.hasCapability(cap)) {
        try {
          await this.addCapability(cap);
          this.log(`[MIGRATE] + Added capability: ${cap}`);
        } catch (err) {
          this.log(`[MIGRATE] [WARN] Could not add ${cap}: ${err.message}`);
        }
      }
    }
  }

  /** v5.5.103: Check if capability should be skipped (cluster not available) */
  _shouldSkipCapability(capability) {
    // If Tuya DP device, don't skip (DPs may provide data)
    if (this._protocolInfo?.isTuyaDP) {return false;}
    // WHY(P2825): EF00 present (even HYBRID with powerCfg-only ZCL) -> keep T/H
    // caps; Wilhelm _TZ3210_ncw88jfq packs climate into single-EP MCU DPs.
    if (this._protocolInfo?.hasTuyaCluster || this._availableClusters?.tuya) {
      return false;
    }

    // Map capabilities to required clusters
    const capToCluster = {
      'measure_temperature': 'temperature',
      'measure_humidity': 'humidity',
      'measure_luminance': 'illuminance',
      'measure_pressure': 'pressure',
      'alarm_motion': 'occupancy',
      'alarm_contact': 'iasZone'
    };

    const requiredCluster = capToCluster[capability];
    if (!requiredCluster) {return false;} // Unknown capability, don't skip

    return !this.hasCluster(requiredCluster);
  }

  // ===========================================================================
  // MAX LISTENERS MANAGEMENT
  // ===========================================================================

  _bumpMaxListeners(zclNode) {
    try {
      const max = this.maxListeners;

      if (!zclNode?.endpoints) {return;}

      // v5.5.57: Log Green Power analysis and filter usable endpoints
      greenPower.logEndpointAnalysis(zclNode, this.log.bind(this));
      const usableEndpoints = greenPower.getUsableEndpoints(zclNode);

      for (const { id: endpointId, endpoint } of usableEndpoints) {
        // Bump endpoint
        if (endpoint && typeof endpoint.setMaxListeners === 'function') {
          endpoint.setMaxListeners(max);
        }

        // Bump all clusters
        if (endpoint?.clusters) {
          for (const cluster of Object.values(endpoint.clusters)) {
            if (cluster && typeof cluster.setMaxListeners === 'function') {
              cluster.setMaxListeners(max);
            }
          }
        }
      }

      // Bump zclNode itself
      if (typeof zclNode.setMaxListeners === 'function') {
        zclNode.setMaxListeners(max);
      }

      this.log(`[LISTENERS] [OK] MaxListeners set to ${max} on ${usableEndpoints.length} usable endpoints`);
    } catch (err) {
      this.log('[LISTENERS] Error:', err.message);
    }
  }

  // ===========================================================================
  // TUYA DP MODE (EF00 cluster)
  // ===========================================================================

  async _setupTuyaDPMode() {
    this.log('[TUYA-DP] ====================================================');
    this.log('[TUYA-DP] Setting up Tuya DataPoint mode via TuyaEF00Manager');
    this.log('[TUYA-DP] ====================================================');

    // Log DP mappings for debugging
    const dpKeys = Object.keys(this.dpMappings);
    this.log(`[TUYA-DP] DP mappings: ${dpKeys.join(', ')}`);

    // =======================================================================
    // v5.5.194: CRITICAL - Setup LOW-LEVEL NODE handleFrame FIRST!
    // This is the ONLY reliable way to receive 0xEF00 frames from TS0601
    // devices that don't announce the cluster during interview.
    // Without this, TuyaEF00Manager passive mode may not receive any data!
    // =======================================================================
    await this._setupLowLevelNodeHandler();

    // =======================================================================
    // v5.3.72: CRITICAL FIX - Use TuyaEF00Manager (the REAL solution)
    // This manager properly handles cluster detection, event listeners, etc.
    // =======================================================================
    try {
      this.tuyaEF00Manager = new TuyaEF00Manager(this);
      const initialized = await this.tuyaEF00Manager.initialize(this.zclNode);

      if (initialized) {
        this.log('[TUYA-DP] [OK] TuyaEF00Manager initialized successfully');

        // Listen for DP reports from the manager
        this._p3643BindListener('ef00:dpReport', this.tuyaEF00Manager, 'dpReport', (data) => {
          if (this._destroyed || !data) { return; }
          this.log(`[TUYA-DP] [IN] dpReport: DP${data.dpId} = ${data.value}`);
          this._handleDP(data.dpId, data.value);
        });

        // Listen for individual DP events
        for (const dpId of dpKeys) {
          this._p3643BindListener('ef00:dp-' + dpId, this.tuyaEF00Manager, `dp-${dpId}`, (value) => {
            if (this._destroyed) { return; }
            this.log(`[TUYA-DP] [IN] dp-${dpId} event: ${value}`);
            this._handleDP(parseInt(dpId), value);
          });
        }

        this.log('[TUYA-DP] [OK] DP event listeners registered');

        // v5.5.25: Send dataQuery to wake up sleepy devices
        // This command will be delivered when the device next wakes up
        const wakeOk = await this._sendTuyaDataQuery({ awake: true }).catch(e => {
          this.log('[TUYA-DP] [WARN] Initial dataQuery skipped:', e.message);
          return false;
        });

        // Periodic dataQuery only when the Tuya cluster is actually present.
        // Peter #2183 logged "Tuya cluster not found" every 30 min on IAS windows.
        // Restore periodic query for battery Tuya devices. Interval still
        // fires, but each tick no-ops unless the node is awake and heap is OK.
        // WHY(P2601 / GH#550): mains ceiling radars with forceActiveTuyaMode also need
        // periodic EF00 query - otherwise lux floods while DP1/9 stay cold forever.
        if (wakeOk && (!this.mainsPowered || this.forceActiveTuyaMode === true)) {
          this._startPeriodicDataQuery();
        }
      } else {
        this.log('[TUYA-DP] [WARN] TuyaEF00Manager could not initialize - using fallback');
        this._setupTuyaClusterListenersFallback();
      }
    } catch (err) {
      this.error('[TUYA-DP] TuyaEF00Manager error:', err.message);
      this._setupTuyaClusterListenersFallback();
    }

    // v5.5.447: Setup mcuSyncTime handler for LCD time sync
    await this._setupTimeSyncBoundCluster();
  }

  /**
   * v5.5.447: Setup BoundCluster to listen for mcuSyncTime requests
   * This is CRITICAL for LCD climate sensors like _TZE284_vvmbj46n (TH05Z)
   *
   * The device sends mcuSyncTime (0x24) to REQUEST time sync
   * We must LISTEN and RESPOND, not just send time proactively
   *
   * Reference: Z2M tuya.onEvent({queryOnDeviceAnnounce: true})
   */
  async _setupTimeSyncBoundCluster() {
    this.log('[TIME-SYNC] Setting up mcuSyncTime BoundCluster listener...');

    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      if (!endpoint) {
        this.log('[TIME-SYNC] [WARN] No endpoint 1 available');
        return;
      }

      const device = this;

      // Create inline BoundCluster class with mcuSyncTime handler
      class TimeSyncBoundCluster {
        constructor() {
          // Required for BoundCluster
        }

        /**
         * MCU sync time (0x24) - device requests time
         * v5.5.456: Enhanced logging for diagnostics
         */
        mcuSyncTime(payload) {
          device.log('[TIME-SYNC] ========================================');
          device.log('[TIME-SYNC] [TIME] mcuSyncTime REQUEST received from device!');
          device.log('[TIME-SYNC] [ON] FIRMWARE IS COOPERATIVE - requesting time sync');
          device.log('[TIME-SYNC] Payload:', payload ? JSON.stringify(payload) : 'none');
          device.log('[TIME-SYNC] ========================================');
          device._respondToTimeSyncRequest?.();
        }

        /**
         * Time response (0x24) - alternative name
         */
        timeResponse(payload) {
          device.log('[TIME-SYNC] timeResponse callback triggered');
        }

        /**
         * Data report - also check for time sync requests
         */
        dataReport(payload) {
          // Check if this is a time sync request disguised as dataReport
          if (payload?.commandIdentifier === 0x24) {
            device.log('[TIME-SYNC] [TIME] Time sync request via dataReport (cmd 0x24)');
            device._respondToTimeSyncRequest?.();
          }
        }
      }

      // Try to bind with different cluster names
      const clusterNames = ['tuya', 'manuSpecificTuya', 'tuyaSpecific', 61184, 0xEF00];
      let bound = false;

      for (const name of clusterNames) {
        try {
          endpoint.bind(name, new TimeSyncBoundCluster());
          this.log(`[TIME-SYNC] [OK] BoundCluster bound with name: ${name}`);
          bound = true;
          break;
        } catch (e) {
          // Try next name
        }
      }

      if (!bound) {
        this.log('[TIME-SYNC] [WARN] Could not bind TimeSyncBoundCluster - RE-PAIR may be needed');
      }

      // v5.5.448: Also setup ZCL Time cluster handler (cluster 10 = 0x000A)
      // Device interview shows outputClusters: [25, 10] - device REQUESTS time via ZCL Time!
      await this._setupZclTimeClusterHandler();

    } catch (err) {
      this.log('[TIME-SYNC] BoundCluster setup error:', err.message);
    }
  }

  /**
   * v5.5.448: Setup ZCL Time cluster (0x000A) handler
   * Device interview shows: outputClusters: [25, 10]
   * Cluster 10 = ZCL Time cluster = device REQUESTS time from coordinator
   */
  async _setupZclTimeClusterHandler() {
    this.log('[TIME-SYNC] Setting up ZCL Time cluster (0x000A) handler...');

    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      if (!endpoint) {return;}

      const device = this;

      // ZCL Time cluster BoundCluster
      class ZclTimeBoundCluster {
        /**
         * Read time attribute - device wants current time
         */
        time(payload) {
          device.log('[TIME-SYNC] [TIME] ZCL Time cluster read request!');
          device._respondToZclTimeRequest?.();
        }

        /**
         * Time status read
         */
        timeStatus(payload) {
          device.log('[TIME-SYNC] ZCL timeStatus request');
        }
      }

      // Try to bind ZCL Time cluster
      const timeClusterNames = ['time', 'genTime', 10, 0x000A];
      let bound = false;

      for (const name of timeClusterNames) {
        try {
          endpoint.bind(name, new ZclTimeBoundCluster());
          this.log(`[TIME-SYNC] [OK] ZCL Time BoundCluster bound: ${name}`);
          bound = true;
          break;
        } catch (e) { /* try next */ }
      }

      if (!bound) {
        this.log('[TIME-SYNC] ZCL Time cluster not available for binding');
      }

      // Also try to write time attribute directly to the binding
      await this._writeZclTimeAttribute();

    } catch (err) {
      this.log('[TIME-SYNC] ZCL Time setup error:', err.message);
    }
  }

  /**
   * v5.5.448: Write time to ZCL Time cluster attribute
   * ZCL Time uses seconds since 2000-01-01 (same as Tuya epoch!)
   */
  async _writeZclTimeAttribute() {
    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      const timeCluster = endpoint?.clusters?.time ||
        endpoint?.clusters?.genTime ||
        endpoint?.clusters?.[10];

      if (!timeCluster) {
        this.log('[TIME-SYNC] No ZCL Time cluster available');
        return;
      }

      try {
        const { shouldProactiveTimeSync } = require('../zigbee/TimeClusterPolicy');
        if (!shouldProactiveTimeSync(this)) {
          this.log('[TIME-SYNC] Skip proactive 0x000A write (sleepy remote/sensor)');
          return;
        }
      } catch (_e) { /* policy optional */ }

      // ZCL Time uses seconds since 2000-01-01 00:00:00 UTC
      const ZIGBEE_EPOCH = 946684800; // Same as Tuya epoch!
      const zigbeeTime = Math.floor(Date.now() / 1000) - ZIGBEE_EPOCH;

      this.log(`[TIME-SYNC] Writing ZCL Time: ${zigbeeTime} (since 2000-01-01)`);

      // Try to write time attribute (attribute ID 0)
      if (typeof timeCluster.writeAttributes === 'function') {
        await timeCluster.writeAttributes({ time: zigbeeTime });
        this.log('[TIME-SYNC] [OK] ZCL Time attribute written');
      }

    } catch (err) {
      this.log('[TIME-SYNC] ZCL Time write error:', err.message);
    }
  }

  /**
   * v5.5.448: Respond to ZCL Time cluster request
   */
  async _respondToZclTimeRequest() {
    this.log('[TIME-SYNC] [OUT] Responding to ZCL Time request...');
    await this._writeZclTimeAttribute();
    // Also send Tuya format for good measure
    await this._respondToTimeSyncRequest();
  }

  /**
   * v5.5.447: Respond to time sync request from device
   * Called when device sends mcuSyncTime (0x24)
   */
  async _respondToTimeSyncRequest() {
    this.log('[TIME-SYNC] [OUT] Responding to device time sync request...');

    try {
      // v5.10.4: Manufacturer-aware epoch (default Unix 1970, some TRVs need 2000)
      const mfr = this.getSetting?.('zb_manufacturer_name') || '';
      const ts = TuyaSpecificCluster.getTimestamps(mfr);

      this.log(`[TIME-SYNC] [TIME] epoch=${ts.epoch} UTC=${ts.utc} Local=${ts.local} mfr=${mfr}`);
      const now = ts.utc;
      const localTime = ts.local;

      // v5.10.3: 10-byte payload [seq:2][UTC:4][Local:4]
      const payload = Buffer.alloc(10);
      payload.writeUInt16BE(0, 0);           // seq=0 (no request seq available here)
      payload.writeUInt32BE(now, 2);         // UTC
      payload.writeUInt32BE(localTime, 6);   // Local

      this.log(`[TIME-SYNC] [PKG] Payload: ${payload.toString('hex')}`);

      // Find Tuya cluster
      const endpoint = this.zclNode?.endpoints?.[1];
      const tuyaCluster = endpoint?.clusters?.tuya ||
        endpoint?.clusters?.manuSpecificTuya ||
        endpoint?.clusters?.[61184];

      if (!tuyaCluster) {
        this.log('[TIME-SYNC] [WARN] No Tuya cluster - trying TuyaEF00Manager');

        // Try via TuyaEF00Manager
        if (this.tuyaEF00Manager?.sendCommand) {
          await this.tuyaEF00Manager.sendCommand(0x24, payload);
          this.log('[TIME-SYNC] [OK] Sent via TuyaEF00Manager');
          return;
        }
        return;
      }

      // Try mcuSyncTime command (Z2M method)
      if (typeof tuyaCluster.command === 'function') {
        try {
          await tuyaCluster.command('mcuSyncTime', {
            payloadSize: 8,
            payload
          });
          this.log('[TIME-SYNC] [OK] Sent via mcuSyncTime command');
          return;
        } catch (e) {
          this.log('[TIME-SYNC] mcuSyncTime failed:', e.message);
        }
      }

      // Fallback: direct cluster method
      if (typeof tuyaCluster.mcuSyncTime === 'function') {
        await tuyaCluster.mcuSyncTime({ payloadSize: 8, payload });
        this.log('[TIME-SYNC] [OK] Sent via cluster.mcuSyncTime()');
      }

    } catch (err) {
      this.log('[TIME-SYNC] Response error:', err.message);
    }
  }

  /**
   * v5.5.194: CRITICAL - Setup LOW-LEVEL NODE handleFrame override
   *
   * This is the ONLY reliable way to receive 0xEF00 frames from TS0601 devices
   * that don't announce the cluster during Zigbee interview.
   *
   * The high-level zclNode API (BoundCluster, cluster.on()) only works for
   * clusters that the device announces. TS0601 devices do NOT announce 0xEF00.
   *
   * Reference: https://apps.developer.homey.app/wireless/zigbee#3-zigbee-api
   */
  async _setupLowLevelNodeHandler() {
    this.log('[TUYA-P0] ====================================================');
    this.log('[TUYA-P0] Setting up LOW-LEVEL NODE handleFrame override...');
    this.log('[TUYA-P0] This is CRITICAL for TS0601 devices!');
    this.log('[TUYA-P0] ====================================================');

    try {
      // =======================================================================
      // METHOD 1: Try this.node (direct reference from ZigBeeDevice)
      // =======================================================================
      let node = this.node;
      if (node) {
        this.log('[TUYA-P0] [OK] Found this.node directly');
      }

      // =======================================================================
      // METHOD 2: Try homey.zigbee.getNode() (Athom API)
      // =======================================================================
      if (!node && this.homey?.zigbee?.getNode) {
        node = await this.homey.zigbee.getNode(this);
        if (node) {
          this.log('[TUYA-P0] [OK] Got ZigBeeNode via homey.zigbee.getNode()');
        }
      }

      // =======================================================================
      // METHOD 3: Try getNode() on device (older SDK)
      // =======================================================================
      if (!node && typeof this.getNode === 'function') {
        node = await this.getNode();
        if (node) {
          this.log('[TUYA-P0] [OK] Got ZigBeeNode via this.getNode()');
        }
      }

      // =======================================================================
      // METHOD 4: Try zclNode.node reference
      // =======================================================================
      if (!node && this.zclNode?.node) {
        node = this.zclNode.node;
        this.log('[TUYA-P0] [OK] Found node via zclNode.node');
      }

      if (!node) {
        this.log('[TUYA-P0] [WARN] Could not get ZigBeeNode - handleFrame override not possible');
        this.log('[TUYA-P0] [INFO] Will rely on TuyaEF00Manager passive mode instead');
        return;
      }

      // Store reference for sending frames later
      this._zigbeeNode = node;

      // Log node info
      this.log(`[TUYA-P0] Node type: ${typeof node}`);
      this.log(`[TUYA-P0] Node has handleFrame: ${typeof node.handleFrame}`);

      // WHY(P2284): append-only wrap - never orphan Physical/IAS/L0 siblings
      const device = this;
      const { wrapHandleFrame } = require('../utils/BidirectionalButtonState');
      wrapHandleFrame(node, 'unified-sensor-p0-ef00', (args, next) => {
        const endpointId = args[0];
        const clusterId = args[1];
        const frame = args[2];
        try {
          if (clusterId === 0xEF00 || clusterId === 61184) {
            device.log('[TUYA-P0] [OK] TUYA 0xEF00 FRAME RECEIVED!');
            if (device._protocolStats?.tuyaDP) {
              device._protocolStats.tuyaDP.received++;
              device._protocolStats.tuyaDP.lastTime = Date.now();
            }
            if (frame && frame.length > 2) {
              device._parseTuyaRawFrameFromNode(frame);
            }
          }
        } catch (e) {
          device.log(`[TUYA-P0] wrap error: ${e.message}`);
        }
        return next(...args);
      });

      this.log('[TUYA-P0] [OK] handleFrame override installed successfully!');
      this._lowLevelNodeHandlerInstalled = true;

    } catch (e) {
      this.log('[TUYA-P0] [WARN] Low-level node handler setup failed:', e.message);
      this.log('[TUYA-P0] [INFO] Will rely on TuyaEF00Manager passive mode instead');
    }
  }

  /**
   * v5.5.194: Parse raw Tuya frame from low-level node handler
   * Frame format: [header bytes][dp:1][type:1][len:2][value:N]...
   * v5.5.404: Handle time sync requests (cmd 0x24) for LCD climate sensors
   */
  _parseTuyaRawFrameFromNode(frame) {
    try {
      if (!frame || frame.length < 3) {
        this.log('[TUYA-P0] Frame too short to parse');
        return;
      }

      // v5.10.2: Check ZCL command ID at byte 2 for time sync (0x24)
      if (frame[2] === 0x24) {
        this.log('[TUYA-P0] [TIME] TIME SYNC REQUEST detected (cmd 0x24)');
        this._handleTimeSyncRequest(frame);
        return;
      }

      // v5.10.2: Parse ZCL command ID at byte 2 for non-DP frames
      const cmdId = frame[2];
      const fcBits = frame[0] & 0x03;
      if (fcBits === 0x01 && cmdId === 0x11 && frame.length >= 6) {
        const v = frame[5]; const ma = (v >> 6) & 3, mi = (v >> 4) & 3, pa = v & 0xF;
        const _mcuVer = `${ma}.${mi}.${pa}`;
        this.log(`[TUYA-P0] [PKG] MCU version: ${_mcuVer} (0x${v.toString(16)})`);
        try {
          if (require('../helpers/P3656Upstream').shouldPersistMcuVersion(this, _mcuVer)) {
            this.setSettings({ mcu_version: _mcuVer }).catch(() => {});
          }
        } catch (e) { /* Settings update failed */ }
        return;
      }
      if (fcBits === 0x00 && cmdId === 0x0B && frame.length >= 5) {
        const rspCmd = frame[3], status = frame[4];
        this.log(`[TUYA-P0] [MSG] Default Response: cmd=0x${rspCmd.toString(16)} status=${status === 0 ? 'SUCCESS' : status}`);
        return;
      }
      if (frame.length < 6) {return;}

      this.log(`[TUYA-P0] Parsing frame: ${frame.toString('hex')}`);

      // Tuya ZCL frame structure varies, try to find DP data
      // Common structure: [frameCtrl][seqNum][cmdId][status][transId][dp][type][lenHi][lenLo][value...]
      // Skip ZCL header (usually 3-5 bytes) and look for DP structure

      // v5.10.2 + P3432b: handle both 3-byte standard ZCL header and 5-byte manufacturer-specific header,
      // and include Tuya statusReport (0x05) + activeStatusReport (0x06) alongside 0x01/0x02.
      const mfrBit = (frame[0] & 0x04) !== 0;
      const effCmdId = mfrBit && frame.length >= 5 ? frame[4] : cmdId;
      const isTuyaDpCmd = effCmdId === 0x01 || effCmdId === 0x02 || effCmdId === 0x05 || effCmdId === 0x06;
      const headerPlusTuya = mfrBit ? 7 : 5;
      let offset = fcBits === 0x01 && isTuyaDpCmd ? headerPlusTuya : 0;

      // Scan for DP structures: [dp:1][type:1][lenHi:1][lenLo:1][data:N]
      while (offset < frame.length - 4) {
        const possibleDp = frame[offset];
        const possibleType = frame[offset + 1];

        // Valid DP types are 0x00-0x05
        if (possibleType >= 0x00 && possibleType <= 0x05) {
          const lenHi = frame[offset + 2];
          const lenLo = frame[offset + 3];
          const len = (lenHi << 8) | lenLo;

          // Sanity check: length should be reasonable (< 256 for sensor values)
          if (len > 0 && len < 256 && offset + 4 + len <= frame.length) {
            const valueData = frame.slice(offset + 4, offset + 4 + len);

            // v5.5.500: Safety check - ensure valueData has expected length
            if (!valueData || valueData.length < len) {
              this.log(`[TUYA-P0] [WARN] Buffer too short: expected ${len}, got ${valueData?.length || 0}`);
              offset++;
              continue;
            }

            let value;
            if (possibleType === 0x01 && len === 1) { // Bool
              value = valueData[0] !== 0;
            } else if (possibleType === 0x02 && len === 4 && valueData.length >= 4) { // Value (4-byte signed)
              value = valueData.readInt32BE(0);
            } else if (possibleType === 0x02 && len > 0) { // Value with non-standard length
              // v5.5.500: Handle 1-2 byte values that aren't 4 bytes
              value = 0;
              for (let i = 0; i < Math.min(len, valueData.length); i++) {
                value = (value << 8) | (valueData[i] & 0xFF);
              }
            } else if (possibleType === 0x04 && len >= 1) { // Enum
              value = valueData[0];
            } else if (possibleType === 0x00) { // Raw
              value = valueData;
            } else {
              value = valueData;
            }

            this.log(`[TUYA-P0] [OK] Parsed DP${possibleDp} type=${possibleType} len=${len} value=${value}`);
            this._handleDP(possibleDp, value);

            // Move to next potential DP
            offset += 4 + len;
            continue;
          }
        }

        // Not a valid DP structure at this offset, try next byte
        offset++;
      }
    } catch (err) {
      this.error('[TUYA-P0] Frame parse error:', err.message);
    }
  }

  /**
   * v5.10.2: Handle Tuya time sync request (ZCL command 0x24)
   * ZCL frame: [frameCtrl][zclSeq][cmd=0x24][payloadHi][payloadLo]
   * Payload bytes 3-4 contain the Tuya sequence number to echo back
   *
   * Research sources:
   * - Z2M: https://github.com/Koenkk/zigbee2mqtt/issues/26078
   * - ZHA: https://github.com/zigpy/zha-device-handlers/blob/dev/zhaquirks/tuya/__init__.py
   * - Blakadder: https://zigbee.blakadder.com/Tuya_ZG227C.html
   */
  async _handleTimeSyncRequest(frame) {
    try {
      this.log('[TIME-SYNC] [TIME] Processing time sync request...');

      // v5.10.2: Extract Tuya seq from payload after 3-byte ZCL header
      const seqNum = frame.length >= 5 ? (frame[3] << 8) | frame[4] : Date.now() % 65535;
      this.log(`[TIME-SYNC] Request sequence: 0x${seqNum.toString(16)}`);

      // v5.10.4: Manufacturer-aware epoch (default Unix 1970, some TRVs need 2000)
      const mfr = this.getSetting?.('zb_manufacturer_name') || '';
      const ts = TuyaSpecificCluster.getTimestamps(mfr);
      const utcTimeTuya = ts.utc;
      const localTimeTuya = ts.local;

      this.log(`[TIME-SYNC] epoch=${ts.epoch} UTC=${utcTimeTuya} Local=${localTimeTuya} mfr=${mfr}`);

      // Find Tuya cluster to send response
      const endpoint = this.zclNode?.endpoints?.[1];
      const tuyaCluster = endpoint?.clusters?.tuya ||
        endpoint?.clusters?.manuSpecificTuya ||
        endpoint?.clusters?.[61184] ||
        endpoint?.clusters?.[0xEF00] ||
        endpoint?.clusters?.['61184'];

      // v5.5.439: Also try to get cluster via getClusterEndpoint
      let altCluster = null;
      if (!tuyaCluster) {
        try {
          altCluster = this.zclNode?.endpoints?.[1]?.getClusterCapability?.('tuya') ||
            this.getClusterCapability?.({ clusterId: 61184, endpoint: 1 });
        } catch (e) { /* ignore */ }
      }

      // v5.5.442: Try ZCL Time cluster (0x000A) as fallback for devices without Tuya cluster
      const timeCluster = endpoint?.clusters?.time ||
        endpoint?.clusters?.genTime ||
        endpoint?.clusters?.[10] ||
        endpoint?.clusters?.[0x000A];

      if (!tuyaCluster && !altCluster && !timeCluster) {
        this.log('[TIME-SYNC] [WARN] No cluster available - device needs RE-PAIRING');
        this.log('[TIME-SYNC] [HINT] Please remove and re-add the device to enable time sync');
        return;
      }

      // v5.10.3: 10-byte payload with seq echoed back
      // Format: [seqHi:1][seqLo:1][UTC:4 BE][Local:4 BE]
      const payload = Buffer.alloc(10);
      payload.writeUInt16BE(seqNum, 0);
      payload.writeUInt32BE(utcTimeTuya, 2);
      payload.writeUInt32BE(localTimeTuya, 6);

      this.log(`[TIME-SYNC] [OUT] seq=0x${seqNum.toString(16)} UTC=${utcTimeTuya} Local=${localTimeTuya}`);
      this.log(`[TIME-SYNC] Payload: ${payload.toString('hex')}`);

      // Try multiple methods to send response
      let sent = false;

      // Method 1: Use timeResponse command if available
      if (typeof tuyaCluster.timeResponse === 'function') {
        try {
          await tuyaCluster.timeResponse({ time: payload });
          this.log('[TIME-SYNC] [OK] Sent via timeResponse()');
          sent = true;
        } catch (e) {
          this.log('[TIME-SYNC] timeResponse() failed:', e.message);
        }
      }

      // Method 2: Use command() with timeResponse
      if (!sent && typeof tuyaCluster.command === 'function') {
        try {
          await tuyaCluster.command('timeResponse', {
            transid: seqNum,
            payload: payload
          });
          this.log('[TIME-SYNC] [OK] Sent via command(timeResponse)');
          sent = true;
        } catch (e) {
          this.log('[TIME-SYNC] command(timeResponse) failed:', e.message);
        }
      }

      // Method 3: Use writeRaw if available
      if (!sent && typeof tuyaCluster.writeRaw === 'function') {
        try {
          // Full response frame: [seqHi][seqLo][0x24][payload]
          const responseFrame = Buffer.alloc(3 + payload.length);
          responseFrame.writeUInt16BE(seqNum, 0);
          responseFrame[2] = 0x24; // Time sync command
          payload.copy(responseFrame, 3);

          await tuyaCluster.writeRaw(responseFrame);
          this.log('[TIME-SYNC] [OK] Sent via writeRaw()');
          sent = true;
        } catch (e) {
          this.log('[TIME-SYNC] writeRaw() failed:', e.message);
        }
      }

      // v5.5.442: Method 4 - Use ZCL Time cluster if Tuya cluster failed
      if (!sent && timeCluster) {
        try {
          // ZCL Time cluster ALWAYS uses seconds since 2000-01-01
          // Use raw Unix ts.unix (not ts.utc which may already be 2000-adjusted)
          const ZCL_EPOCH = TuyaSpecificCluster.EPOCH_2000;
          const zclUtc = ts.unix - ZCL_EPOCH;
          const zclLocal = zclUtc + ts.tz;
          if (typeof timeCluster.writeAttributes === 'function') {
            await timeCluster.writeAttributes({
              time: zclUtc,
              timeStatus: 0x02, // Master bit set
              localTime: zclLocal
            });
            this.log('[TIME-SYNC] [OK] Sent via ZCL Time cluster writeAttributes');
            sent = true;
          }
        } catch (e) {
          this.log('[TIME-SYNC] ZCL Time cluster failed:', e.message);
        }
      }

      if (!sent) {
        this.log('[TIME-SYNC] [WARN] Could not send time sync response (no working method)');
        this.log('[TIME-SYNC] [HINT] RE-PAIR the device to enable proper time sync');
      }

    } catch (err) {
      this.error('[TIME-SYNC] [ERR] Error handling time sync:', err.message);
    }
  }

  /**
   * v5.5.25: Send Tuya dataQuery command to request all DPs
   * This wakes up sleepy devices and forces them to report all values
   *
   * Source: Zigbee2MQTT tuya.onEvent({queryOnDeviceAnnounce: true})
   * https://www.zigbee2mqtt.io/advanced/support-new-devices/02_support_new_tuya_devices.html
   */
  async _sendTuyaDataQuery(options = {}) {
    // WHY(P3634 / #767): this is the 30-min periodic path; it sent
    // dataQuery + mcuVersionRequest + per-DP requests at sleepy battery
    // sensors. Only an awake window (init/announce/recently-awake tick,
    // passed explicitly) may TX; mains/forceActive are never sleepy.
    if (isSleepyBattery(this) && !options.awake && !options.force) {
      try {
        const BootBudget = require('../performance/BootBudget');
        if (!BootBudget.isRecentlyAwake(this)) { return false; }
      } catch (_e) { return false; }
    }
    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      if (!endpoint) {
        this.log('[TUYA-WAKE] No endpoint 1 available');
        return false;
      }

      // Find Tuya cluster (0xEF00 = 61184)
      const tuyaCluster = endpoint.clusters?.tuya ||
        endpoint.clusters?.manuSpecificTuya ||
        endpoint.clusters?.[61184] ||
        endpoint.clusters?.[0xEF00];

      if (!tuyaCluster) {
        if (!this._tuyaWakeClusterMissingLogged) {
          this.log('[TUYA-WAKE] Tuya cluster not found - skip periodic wake');
          this._tuyaWakeClusterMissingLogged = true;
        }
        return false;
      }

      this.log('[TUYA-WAKE] [OUT] Sending dataQuery to wake device...');

      // Method 1: Try dataQuery with seq number
      if (typeof tuyaCluster.dataQuery === 'function') {
        await tuyaCluster.dataQuery({ seq: Date.now() % 65535 }).catch(() => { });
      } else if (typeof tuyaCluster.command === 'function') {
        await tuyaCluster.command('dataQuery', { seq: Date.now() % 65535 }).catch(() => { });
      }

      // Method 2: Try mcuVersionRequest (alternative wake command)
      if (typeof tuyaCluster.command === 'function') {
        const seq = Date.now() % 65535;
        await tuyaCluster.command('mcuVersionRequest', { data: Buffer.from([(seq >> 8) & 0xFF, seq & 0xFF]) }).catch(() => { });
      }

      // Method 3: Direct frame if available (fallback)
      if (this.tuyaEF00Manager && typeof this.tuyaEF00Manager.requestDPs === 'function') {
        const dpIds = Object.keys(this.dpMappings).map(Number);
        await this.tuyaEF00Manager.requestDPs(dpIds).catch(() => { });
      }

      this.log('[TUYA-WAKE] [OK] Wake commands sent (will be delivered on next wake)');
      return true;
    } catch (err) {
      this.log('[TUYA-WAKE] [WARN] Wake command failed:', err.message);
      return false;
    }
  }

  /**
   * v5.5.25: Start periodic dataQuery for battery-powered devices
   * Tuya sensors sample every 5 min but may not report unless threshold exceeded
   * Sending dataQuery every 30 min ensures we get fresh data
   */
  _startPeriodicDataQuery() {
    // Clear existing interval if any
    if (this._dataQueryInterval) {
      this.homey.clearInterval(this._dataQueryInterval);
    }

    // Query every 30 minutes (Tuya sync interval)
    const intervalMs = 30 * 60 * 1000;
    this._dataQueryInterval = this.homey.setInterval(() => {
      if (this._destroyed) {return;}
      try {
        const BootBudget = require('../performance/BootBudget');
        if (BootBudget.isHeapCritical()) {return;}
        if (!this.mainsPowered && !BootBudget.isRecentlyAwake(this)) {return;}
      } catch (_e) { /* send anyway if helper missing */ }
      this._sendTuyaDataQuery().catch(() => { });
    }, intervalMs);

    this.log('[TUYA-WAKE] [TIME] Periodic dataQuery started (every 30 min)');
  }

  /**
   * Fallback cluster listeners if TuyaEF00Manager fails
   */
  _setupTuyaClusterListenersFallback() {
    this.log('[TUYA-DP] Setting up fallback cluster listeners...');

    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      if (!endpoint?.clusters) {
        this.log('[TUYA-DP] [WARN] No clusters on endpoint 1');
        return;
      }

      // Find Tuya cluster (0xEF00 = 61184)
      const tuyaCluster = endpoint.clusters.tuya ||
        endpoint.clusters.manuSpecificTuya ||
        endpoint.clusters['61184'] ||
        endpoint.clusters[61184] ||
        endpoint.clusters[0xEF00];

      if (!tuyaCluster) {
        this.log('[TUYA-DP] [WARN] Tuya cluster not found');
        this.log('[TUYA-DP] Available clusters:', Object.keys(endpoint.clusters).join(', '));
        return;
      }

      // Setup various event listeners
      const events = ['response', 'dataReport', 'reporting', 'report', 'datapoint', 'dp'];
      for (const evt of events) {
        if (typeof tuyaCluster.on === 'function') {
          this._p3643BindListener('fb:tuya:' + evt, tuyaCluster, evt, (data) => {
            if (this._destroyed) { return; }
            this.log(`[TUYA-DP] [IN] Cluster event '${evt}' received`);
            this._parseRawTuyaData(data);
          });
        }
      }

      // Also listen on endpoint for raw frames
      if (typeof endpoint.on === 'function') {
        this._p3643BindListener('fb:ep:frame', endpoint, 'frame', (frame) => {
          if (this._destroyed || !frame) { return; }
          if (frame.cluster === 0xEF00 || frame.cluster === 61184) {
            this.log('[TUYA-DP] [IN] Raw frame received');
            this._parseTuyaFrame(frame.data);
          }
        });
      }

      this.log('[TUYA-DP] [OK] Fallback cluster listeners registered');
    } catch (err) {
      this.log('[TUYA-DP] [WARN] Fallback setup error:', err.message);
    }
  }

  /**
   * Parse raw Tuya frame data
   */
  _parseTuyaFrame(data) {
    if (!data || data.length < 6) {return;}

    try {
      // Tuya frame format: [status:1][transid:1][dp:1][type:1][len:2][value:N]
      let offset = 2; // Skip status and transid
      while (offset < data.length - 4) {
        const dp = data[offset];
        const type = data[offset + 1];
        const len = (data[offset + 2] << 8) | data[offset + 3];

        // v5.5.500: Safety check - ensure we have enough data
        if (offset + 4 + len > data.length) {
          this.log(`[TUYA-DP] [WARN] Frame truncated at DP${dp}`);
          break;
        }

        const valueData = data.slice(offset + 4, offset + 4 + len);

        // v5.5.500: Safety check - ensure valueData has expected length
        if (!valueData || valueData.length < len) {
          this.log(`[TUYA-DP] [WARN] Buffer too short: expected ${len}, got ${valueData?.length || 0}`);
          offset++;
          continue;
        }

        let value;
        if (type === 0x01 && valueData.length >= 1) { // Bool
          value = valueData[0] !== 0;
        } else if (type === 0x02 && len === 4 && valueData.length >= 4) { // Value (4-byte)
          value = valueData.readInt32BE(0);
        } else if (type === 0x02 && len > 0) { // Value with non-standard length
          value = 0;
          for (let i = 0; i < Math.min(len, valueData.length); i++) {
            value = (value << 8) | (valueData[i] & 0xFF);
          }
        } else if (type === 0x04 && valueData.length >= 1) { // Enum
          value = valueData[0];
        } else {
          value = valueData;
        }

        this.log(`[TUYA-DP] Frame DP${dp} type=${type} len=${len} value=${value}`);
        this._handleDP(dp, value);

        offset += 4 + len;
      }
    } catch (err) {
      this.error('[TUYA-DP] Frame parse error:', err.message);
    }
  }

  _parseRawTuyaData(data) {
    try {
      if (!data) {return;}

      // Handle different data formats
      if (data.datapoints) {
        for (const dp of data.datapoints) {
          this._handleDP(dp.dp ?? dp.dpId, dp.value ?? dp.data);
        }
      } else if (data.dp !== undefined) {
        this._handleDP(data.dp, data.value ?? data.data);
      } else if (data.dpId !== undefined) {
        this._handleDP(data.dpId, data.dpValue ?? data.data);
      }
    } catch (err) {
      this.log('[TUYA-DP] Parse error:', err.message);
    }
  }

  _handleDP(dpId, rawValue) {
    // v5.5.200: CRITICAL - Initialize if not already done (race condition fix)
    if (!this._protocolStats) {
      this._protocolStats = {
        tuyaDP: { received: 0, lastTime: null },
        zcl: { received: 0, lastTime: null },
        iasZone: { received: 0, lastTime: null },
        raw: { received: 0, lastTime: null }
      };
    }

    const now = Date.now();
    const dp = parseInt(dpId);
    try {
      require('../performance/BootBudget').noteSeenDp(this, dp);
    } catch (_e) { /* keep DP path even if budget helper fails */ }
    // P3578: a user override (driver/app settings) beats the driver mapping for this DP.
    try { if (require('../intelligence').applyUserOverride(this, dp, rawValue)) { return; } } catch (_e) { /* optional */ }

    // v5.7.39: EARLY DEDUPLICATION - Check BEFORE logging to reduce noise
    // Multiple listeners (response, dataReport, dp, etc.) can fire for same event
    if (!this._dpDedup) {this._dpDedup = {};}
    const dedupKey = `${dp}-${JSON.stringify(rawValue)}`;
    const lastProcess = this._dpDedup[dedupKey];

    if (lastProcess && (now - lastProcess) < 500) {
      // Same DP+value processed within 500ms - skip duplicate silently
      return;
    }
    // P3065: hard cap - the 5 s purge below only runs every 100 DPs and keys embed the raw value
    // (Buffers serialise as long JSON), so a chatty device could keep thousands of keys between purges.
    if (lastProcess === undefined && (this._dpDedupN = (this._dpDedupN || 0) + 1) > 256) { this._dpDedup = {}; this._dpDedupN = 1; }
    this._dpDedup[dedupKey] = now;

    // v5.5.904: Enhanced diagnostic logging (same asSwitchBase)
    const dataType = this._detectDataType(rawValue);
    const rawDisplay = Buffer.isBuffer(rawValue) ? rawValue.toString('hex') : rawValue;
    
    // Track DP frequency for diagnostics
    if (!this._dpStats) {this._dpStats = {};}
    if (!this._dpStats[dp]) {this._dpStats[dp] = { count: 0, lastTime: 0 };}
    const stats = this._dpStats[dp];
    const interval = stats.lastTime ? now - stats.lastTime : 0;
    stats.count++;
    stats.lastTime = now;
    
    // P3065: sampled/truncated unless developer_debug_mode (see lib/utils/dp-log-sampler.js).
    {
      const dpLog = require('../utils/dp-log-sampler');
      const verbose = dpLog.isVerbose(this);
      const rawStr = dpLog.formatRaw(rawDisplay, verbose);
      if (dpLog.shouldLogDp(stats, rawStr, verbose)) {
        this.log(`[DP] [IN] DP${dp} type=${dataType} raw=${rawStr} interval=${interval}ms count=${stats.count}`);
      }
    }

    // Clean old dedup entries every 100 calls
    if (((this._protocolStats && this._protocolStats.tuyaDP && this._protocolStats.tuyaDP.received) || 0) % 100 === 0) {
      const cutoff = now - 5000;
      for (const key in this._dpDedup) {
        if (this._dpDedup[key] < cutoff) {delete this._dpDedup[key];}
      }
    }

    // Track protocol stats
    if (this._protocolStats?.tuyaDP) {
      this._protocolStats.tuyaDP.received++;
      this._protocolStats.tuyaDP.lastTime = Date.now();
    }

    // =======================================================================
    // v5.3.96: CRITICAL - Send time sync when device wakes up!
    // If we receive ANY data, the device is awake - send time immediately
    // =======================================================================
    this._sendTimeSyncIfNeeded();

    // v5.5.27: Track radio activity for sleepy device wake detection
    this.updateRadioActivity();

    // v5.5.347: REMOVED duplicate 'const dp' - already declared at line 1605

    // =======================================================================
    // v5.3.96: Handle special DPs that are common across ALL devices
    // =======================================================================
    this._handleCommonDP(dp, rawValue);

    // =======================================================================
    // v5.5.143: CONTEXT-AWARE DP MAPPING
    // Priority: 1) manufacturerName profile 2) local dpMappings 3) driverType 4) universal
    // =======================================================================
    const mfr = this._protocolInfo?.mfr || this.getSetting('zb_manufacturer_name') || '';
    const driverType = this.driver?.id || '';

    // v5.5.308: FIX - Local dpMappings MUST take priority over universal context mapping
    // Priority order: 1) local dpMappings 2) manufacturerName profile 3) driverType 4) universal
    let mapping = this.dpMappings[dp];
    if (!mapping && this.dpMappings) {mapping = this.dpMappings[String(dp)];}
    // WHY(P3462 / diag 831546c9): a cap:null internal/setting entry (ZG-204ZK DP124)
    // is driver-owned. It must not fall through to getUniversalDPMapping auto-batt
    // (pattern auto-batt wrote measure_battery=10) or to safeSetCapabilityValue(undefined).
    if (mapping && typeof mapping === 'object') {
      const cap = mapping.capability !== undefined ? mapping.capability : mapping.cap;
      if (cap == null && (mapping.internal || mapping.setting || mapping.cap === null)) {
        return;
      }
    }

    // P3213 (VicHY diag af98752d): on MTG075/MTG275/MTG235 radars DP113/115/116 are NOT siren settings
    // (the generic map wrote mode/alarm_time/alarm_volume). Z2M tuya.ts MTG075-ZB-RL: 113 parameter_setting_result,
    // 115 sensor (on/off/occupied/unoccupied), 116 distance_report (OFF/ON). Keep them as sourced store values only.
    if (!mapping && /presence_sensor_radar|sensor_presence_radar/i.test(driverType)
      && /clrdrnya|sbyx0lm6|dtzziy1e|mtoaryre|mp902om5|pfayrzcw|4qznlkbu/i.test(mfr)
      && (Number(dp) === 113 || Number(dp) === 115 || Number(dp) === 116)) {
      const mtgNames = { 113: 'mtg_parameter_setting_result', 115: 'mtg_sensor_mode', 116: 'mtg_distance_report' };
      const mtgEnum = { 115: ['on', 'off', 'occupied', 'unoccupied'], 116: ['OFF', 'ON'] };
      const v = this._parseValue(rawValue);
      const out = mtgEnum[dp] && mtgEnum[dp][v] !== undefined ? mtgEnum[dp][v] : v;
      try { this.setStoreValue?.(mtgNames[dp], out)?.catch?.(() => {}); } catch (_e) { /* optional */ }
      this.log(`[P3213-MTG] DP${dp} ${mtgNames[dp]} = ${out} (Z2M MTG075)`);
      return;
    }

    // Only use context mapping if NO local mapping exists
    if (!mapping) {
      const contextMapping = getContextualDpMapping(dp, mfr, '', driverType);

      // Use context mapping if available AND we have the capability
      if (contextMapping && contextMapping.capability && this.hasCapability(contextMapping.capability)) {
        this.log(`[DP-CTX] [GOAL] DP${dp} using ${contextMapping.source} profile (${contextMapping.deviceType || driverType})`);
        mapping = {
          capability: contextMapping.capability,
          transform: contextMapping.transform,
          setting: contextMapping.setting,
          divisor: 1  // transform already handles conversion
        };
      } else if (contextMapping && contextMapping.setting && !contextMapping.capability) {
        // Setting-only mapping (no capability update)
        const parsedValue = this._parseValue(rawValue);
        const settingValue = UnifiedSensorBase._p3065ApplyTransform(contextMapping.transform, parsedValue);
        this.log(`[DP-CTX] [CFG] DP${dp} -> setting.${contextMapping.setting} = ${settingValue}`);
        this.setSettings({ [contextMapping.setting]: settingValue }).catch(() => { });
        return;
      }
    }

    if (!mapping) {
      // =======================================================================
      // v5.5.84: AUTO-DISCOVERY - Try universal DP patterns
      // Uses patterns from Z2M, ZHA, and community research
      // =======================================================================
      const parsedValue = this._parseValue(rawValue);
      const autoMapping = getUniversalDPMapping(dp, parsedValue, (cap) => this.hasCapability(cap));

      if (autoMapping) {
        const finalValue = UnifiedSensorBase._p3065ApplyTransform(autoMapping.transform, parsedValue);
        this.log(`[DP-AUTO] [PRED] DP${dp} -> ${autoMapping.capability} = ${finalValue} (pattern: ${autoMapping.pattern})`);
        this._setAlarmOrSafeCapability(autoMapping.capability, finalValue).catch(() => {});
        return;
      }

      // =======================================================================
      // v5.5.983: PERMISSIVE MODE - Auto-infer capability from value patterns
      // Dynamically adds capabilities for unknown DPs based on value analysis
      // v9.0.259 (P63): Defensive wrap - 7x "this._inferCapabilityFromValue is
      // not a function" crashes seen in Gmail diagnostics. Some subclasses
      // or refactors lose the method from the prototype chain. Skip permissive
      // inference cleanly instead of throwing.
      // =======================================================================
      const parsedVal = this._parseValue(rawValue);
      let inferredCap = null;
      try {
        if (typeof this._inferCapabilityFromValue === 'function') {
          inferredCap = this._inferCapabilityFromValue(dp, parsedVal);
        }
      } catch (e) {
        // Best-effort - never let permissive mode crash the device
        if (this.log) {this.log(`[DP-PERMISSIVE] _inferCapabilityFromValue threw: ${e.message}`);}
      }
      
      if (inferredCap) {
        this.log(`[DP-PERMISSIVE] [SMART] DP${dp} auto-inferred -> ${inferredCap.capability} = ${inferredCap.value}`);
        
        // Dynamically add capability if missing and permissive mode enabled
        if (!this.hasCapability(inferredCap.capability)) {
          this._addCapabilityPermissive(inferredCap.capability).then(() => {
            this._setAlarmOrSafeCapability(inferredCap.capability, inferredCap.value).catch(() => {});
          }).catch(() => {});
        } else {
          this._setAlarmOrSafeCapability(inferredCap.capability, inferredCap.value).catch(() => {});
        }
        
        // Store learned mapping for future use
        if (!this._learnedDPMappings) {this._learnedDPMappings = {};}
        this._learnedDPMappings[dp] = inferredCap;
        return;
      }
      
      this.log(`[DP] [INFO] Unmapped DP${dp} = ${rawValue} (mfr: ${mfr}, driver: ${driverType})`);

      // v8.0.0: INTELLIGENT DP AUTO-DISCOVERY FALLBACK
      if (this._discovery) {
        this._discovery.analyzeDP(dp, rawValue);
        const discovered = this._discovery.applyDiscoveredValue(dp, rawValue);
        if (discovered && discovered.confidence >= 80) {
          this.log(`[DP-DISCOVERY] [GO] Auto-discovered DP${dp} -> ${discovered.capability} = ${discovered.value} (conf: ${discovered.confidence}%)`);
          this._setAlarmOrSafeCapability(discovered.capability, discovered.value).catch(() => {});
          return;
        }
      }
      return;
    }

    const { capability, divisor = 1, transform, dynamicAdd, skipValidator } = mapping;

    // v5.13.0: Dynamic capability addition (e.g. measure_temperature.probe for DP38)
    if (dynamicAdd && capability && !this.hasCapability(capability)) {
      this.addCapability(capability)
        .then(() => this.log(`[DP] * DYNAMIC ADD: ${capability} (from DP${dp})`))
        .catch((e) => this.log(`[DP] [WARN] Could not add ${capability}: ${e.message}`));
    }

    // v5.8.60: Skip DP1->alarm_motion via dpMappings - already handled by _handleCommonDP
    // with holdoff logic. Without this, dpMappings immediately clears motion (bypassing holdoff),
    // making PIR sensors like HOBEIAN _TZE200_3towulqd appear non-functional.
    if (dp === 1 && capability === 'alarm_motion') {
      // v9.0.390 (forum #2114/#2118): the early return above also skipped the
      // alsoSets block below, so hybrid door/window sensors (HOBEIAN ZG-227Z,
      // sensor_contact_presence) NEVER updated alarm_contact from DP1 - the
      // P85 fix was dead code. Apply non-motion alsoSets here before returning
      // (alarm_motion/alarm_human stay on the holdoff path).
      if (mapping.alsoSets && typeof mapping.alsoSets === 'object') {
        const parsedRaw = this._parseValue(rawValue);
        for (const [alsoCap, alsoTransform] of Object.entries(mapping.alsoSets)) {
          if (alsoCap === 'alarm_motion' || alsoCap === 'alarm_human') {continue;}
          if (this.hasCapability(alsoCap)) {
            const alsoValue = typeof alsoTransform === 'function' ? alsoTransform(parsedRaw) : parsedRaw;
            this.log(`[DP] DP${dp} -> ${alsoCap} = ${alsoValue} (alsoSets)`);
            this._setAlarmOrSafeCapability(alsoCap, alsoValue).catch(() => {});
          }
        }
      }
      return;
    }

    // Parse value
    let value = this._parseValue(rawValue);

    // v5.11.16: Double-division guard - skip if value was pre-divided by TuyaEF00Manager
    if (mapping.smartDivisor === true) {
      const { smartParse } = require('../managers/SmartDivisorManager');
      value = smartParse(value, dp, {
        manufacturerName: this.getSetting('zb_manufacturer_name') || '',
        capability: capability,
        deviceId: this.getData()?.id || '',
      });
    } else if (divisor > 1 && typeof value === 'number' && !Number.isInteger(value) && Math.abs(value) < divisor) {
      this.log(`[DP] [WARN] DP${dp} skip division (value=${value} already pre-divided, divisor=${divisor})`);
    } else if (divisor !== 1 && typeof value === 'number') {
      value = value / divisor;
    }

    // Apply custom transform if defined
    if (typeof transform === 'function') {
      value = transform(value);
    } else if (transform && typeof transform.fromDevice === 'function') {
      // P3065: ValueConverterRegistry converters ({ fromDevice, toDevice }) were silently ignored.
      try { value = transform.fromDevice(value); } catch (e) { this.log(`[DP] [WARN] DP${dp} fromDevice failed: ${e && e.message}`); }
    }

    // Apply calibration offset from settings if defined
    if (typeof value === 'number') {
      value = this._applyCalibration(capability, value);
    }

    // Round to reasonable precision
    if (typeof value === 'number') {
      const hp = (capability === 'measure_temperature' || capability === 'measure_humidity')
        && this.getSetting?.('sensor_precision') === '2';
      const f = hp ? 100 : capability === 'measure_battery' ? 1 : 10;
      value = Math.round(value * f) / f;
    }

    // =======================================================================
    // v5.6.2: INTELLIGENT VALUE VALIDATION with auto-correction
    // Replaces manual sanity checks with ProductValueValidator
    // =======================================================================
    if (value === null || value === undefined) {
      this.log(`[DP] [WARN] DP${dp} -> ${capability} = null (skipped by transform)`);
      return;
    }

    // v5.5.305: CRITICAL FIX - Reject NaN values
    if (typeof value === 'number' && isNaN(value)) {
      this.log(`[DP] [WARN] DP${dp} -> ${capability} = NaN (invalid data) - IGNORED`);
      return;
    }

    // v5.6.2: Use intelligent validator for auto-correction
    // v9.0.340: skipValidator flag bypasses validation for trusted sources (e.g. lux_direct)
    if (this._valueValidator && capability && !mapping?.skipValidator) {
      const validation = this._valueValidator.validate(value, capability);

      if (!validation.isValid) {
        this.log(`[VALIDATOR] [ERR] ${capability}: ${validation.message}`);
        return; // Reject invalid value
      }

      if (validation.correction) {
        this.log(`[VALIDATOR] [FIX] ${capability}: ${validation.message}`);
        value = validation.correctedValue;
      }
    }

    // v5.5.368: Battery-specific throttling (keep for spam prevention)
    if (capability === 'measure_battery' && typeof value === 'number') {
      const now = Date.now();
      const lastBatteryUpdate = this._lastBatteryUpdate || 0;
      const lastBatteryValue = this._lastBatteryValue ?? null;
      const timeSinceLastUpdate = now - lastBatteryUpdate;
      const batteryChange = lastBatteryValue !== null ? Math.abs(value - lastBatteryValue) : 100;

      const isClimateOrSensor = (this.driver?.manifest?.class === 'sensor')
        || /climate|temp|humid/i.test(this.driver?.id || '');
      const THROTTLE_MS = isClimateOrSensor ? 60000 : 300000;  // 1 min for climate, 5 min for remotes
      const SIGNIFICANT_CHANGE = isClimateOrSensor ? 1 : 2;  // 1% for climate, 2% for remotes

      if (batteryChange < SIGNIFICANT_CHANGE && timeSinceLastUpdate < THROTTLE_MS && lastBatteryUpdate !== 0) {
        return; // Suppress spam
      }

      // Reject large jumps (>30%) within 60 seconds - likely sensor glitch
      if (lastBatteryValue !== null && timeSinceLastUpdate < 60000 && batteryChange > 30) {
        this.log(`[DP] [WARN] Battery glitch: ${lastBatteryValue}% -> ${value}% - IGNORED`);
        return;
      }

      this._lastBatteryUpdate = now;
      this._lastBatteryValue = value;
    }

    // v5.7.39: CAPABILITY-LEVEL THROTTLING for radar sensors
    // Prevents rapid flickering from hardware/mesh issues
    if (!this._capThrottle) {this._capThrottle = {};}
    const throttleKey = capability;
    const lastCapUpdate = this._capThrottle[throttleKey];
    
    // Define throttle windows per capability type (ms)
    const THROTTLE_WINDOWS = {
      'alarm_motion': 2000,      // 2s min between motion changes
      'alarm_human': 2000,       // 2s min between presence changes
      'measure_luminance': 5000, // 5s min between lux updates (same value)
      'measure_luminance.distance': 1000,  // 1s min between distance updates (same value)
    };
    
    const throttleMs = THROTTLE_WINDOWS[capability];
    if (throttleMs && lastCapUpdate) {
      const timeSince = now - lastCapUpdate.time;
      const sameValue = lastCapUpdate.value === value;
      
      // Skip if same value within throttle window
      if (sameValue && timeSince < throttleMs) {
        return;
      }
      
      // For boolean capabilities (motion), prevent rapid toggling
      if ((capability === 'alarm_motion' || capability === 'alarm_human') && timeSince < throttleMs) {
        this.log(`[DP-THROTTLE] [TIME] ${capability} change blocked (${timeSince}ms < ${throttleMs}ms)`);
        return;
      }
    }
    this._capThrottle[throttleKey] = { time: now, value };

    this.log(`[DP] DP${dp} -> ${capability} = ${value}`);

    // v5.5.200: CRITICAL FIX - Initialize _sensorValues if undefined
    // This can happen if _handleDP is called before onNodeInit completes
    // (e.g., via low-level handleFrame override)
    if (!this._sensorValues) {
      this._sensorValues = {};
    }

    // Store value
    this._sensorValues[capability] = value;
    this._lastUpdate = Date.now();

    // Set capability
    this._setAlarmOrSafeCapability(capability, value).catch(() => {});

    // v5.5.170: Support alsoSets for mapping one DP to multiple capabilities (e.g. alarm_motion + alarm_human)
    if (mapping.alsoSets && typeof mapping.alsoSets === 'object') {
      const parsedRaw = this._parseValue(rawValue);
      for (const [alsoCap, alsoTransform] of Object.entries(mapping.alsoSets)) {
        if (this.hasCapability(alsoCap)) {
          const alsoValue = typeof alsoTransform === 'function' ? alsoTransform(parsedRaw) : parsedRaw;
          this.log(`[DP] DP${dp} -> ${alsoCap} = ${alsoValue} (alsoSets)`);
          this._setAlarmOrSafeCapability(alsoCap, alsoValue).catch(() => {});
        }
      }
    }
  }

  // P3679 (diag 23607d1e / forum #2360): route alarm_contact and alarm_water through
  // setCapabilityValue synchronously so driver polarity, ContactSourceLatch (P2763),
  // and debounce overrides run (BaseUnifiedDevice.safeSetCapabilityValue calls SDK directly).
  _setAlarmOrSafeCapability(capability, value) {
    try {
      if ((capability === 'alarm_contact' || capability === 'alarm_water')
        && typeof this.setCapabilityValue === 'function') {
        return Promise.resolve(this.setCapabilityValue(capability, value));
      }
      return Promise.resolve(this.safeSetCapabilityValue(capability, value));
    } catch (err) {
      return Promise.reject(err);
    }
  }


  /**
   * v9.0.178: Conservative fallback for permissive DP mode.
   * Keeps unknown DP traffic from crashing while only inferring common sensor values.
   */
  _inferCapabilityFromValue(dp, value) {
    const dpId = Number(dp);
    if (!Number.isFinite(dpId) || value === null || value === undefined) {return null;}

    const numeric = typeof value === 'number' ? value : Number(value);
    const finite = Number.isFinite(numeric);
    const has = (capability) => typeof this.hasCapability === 'function' && this.hasCapability(capability);
    const canUse = (capability) => has(capability) || this._isPermissiveCapabilityAllowed(capability);
    const asPercent = () => Math.max(0, Math.min(100, Math.round(numeric)));

    if ((value === true || value === false || numeric === 0 || numeric === 1)
      && [1, 2, 3, 101, 102, 103, 104, 105].includes(dpId)) {
      const boolValue = value === true || numeric === 1;
      if (canUse('alarm_human')) {
        return { capability: 'alarm_human', value: boolValue, source: 'binary_presence' };
      }
      if (canUse('alarm_motion')) {
        return { capability: 'alarm_motion', value: boolValue, source: 'binary_motion' };
      }
    }

    if (!this.mainsPowered && finite && [4, 15, 59, 101, 102, 103, 105].includes(dpId)
      && numeric >= 0 && numeric <= 100 && canUse('measure_battery')) {
      return { capability: 'measure_battery', value: asPercent(), source: 'battery_percent' };
    }

    if (!this.mainsPowered && dpId === 14 && Number.isInteger(numeric) && numeric >= 0 && numeric <= 2 && canUse('measure_battery')) {
      return { capability: 'measure_battery', value: this.batteryEnumMap[numeric] ?? asPercent(), source: 'battery_enum' };
    }

    if (finite && [1, 5, 101, 102, 103, 104, 105].includes(dpId) && canUse('measure_temperature')) {
      const learned = this._learnedDPMappings?.[dpId];
      if (learned?.capability === 'measure_temperature' && learned?.source === 'temperature_range_scaled') {
        return { capability: 'measure_temperature', value: Math.round(numeric) / 10, source: 'temperature_range_scaled' };
      }
      if (numeric >= -40 && numeric <= 100 && (!learned || learned?.capability !== 'measure_temperature' || learned?.source === 'temperature_range')) {
        return { capability: 'measure_temperature', value: Math.round(numeric * 10) / 10, source: 'temperature_range' };
      }
      if (numeric >= -400 && numeric <= 1000) {
        return { capability: 'measure_temperature', value: Math.round(numeric) / 10, source: 'temperature_range_scaled' };
      }
    }

    if (finite && [2, 3, 102, 103, 104, 105].includes(dpId) && canUse('measure_humidity')) {
      const learned = this._learnedDPMappings?.[dpId];
      if (learned?.capability === 'measure_humidity' && learned?.source === 'humidity_range_scaled') {
        return { capability: 'measure_humidity', value: Math.round(numeric) / 10, source: 'humidity_range_scaled' };
      }
      if (numeric >= 0 && numeric <= 100 && (!learned || learned?.capability !== 'measure_humidity' || learned?.source === 'humidity_range')) {
        return { capability: 'measure_humidity', value: Math.round(numeric * 10) / 10, source: 'humidity_range' };
      }
      if (numeric >= 0 && numeric <= 1000) {
        return { capability: 'measure_humidity', value: Math.round(numeric) / 10, source: 'humidity_range_scaled' };
      }
    }

    if (finite && [101, 102, 103, 104, 105, 106, 107].includes(dpId)
      && numeric >= 0 && numeric <= 100000 && canUse('measure_luminance')) {
      return { capability: 'measure_luminance', value: Math.round(numeric), source: 'luminance_range' };
    }

    return null;
  }

  _isPermissiveCapabilityAllowed(capability) {
    if (!capability) {return false;}
    const allowed = new Set(Array.isArray(this.sensorCapabilities) ? this.sensorCapabilities : []);
    return allowed.has(capability);
  }

  async _addCapabilityPermissive(capability) {
    if (!this._isPermissiveCapabilityAllowed(capability)) {return false;}
    if (typeof this.hasCapability === 'function' && this.hasCapability(capability)) {return true;}
    if (typeof this.addCapability !== 'function') {return false;}

    try {
      await this.addCapability(capability);
      this.log(`[DP-PERMISSIVE] Added capability ${capability}`);
      return true;
    } catch (err) {
      this.log(`[DP-PERMISSIVE] Could not add ${capability}: ${err.message}`);
      return false;
    }
  }
  /**
   * v5.5.305: Enhanced value parser with better Buffer handling
   * Fixes DP12 NaN issue where Buffer {type:"Buffer",data:[0,0,13,70]} was parsed as 'F'
   */
  _parseValue(raw) {
    // Already a number
    if (typeof raw === 'number') {return raw;}

    // Boolean
    if (typeof raw === 'boolean') {return raw ? 1 : 0;}

    // v5.5.305: Handle JSON-serialized Buffer object: {type: "Buffer", data: [...]}
    if (raw && typeof raw === 'object' && raw.type === 'Buffer' && Array.isArray(raw.data)) {
      const bytes = raw.data;
      if (bytes.length === 0) {return 0;}
      if (bytes.length === 1) {return bytes[0];}
      // Parse as big-endian unsigned integer
      let value = 0;
      for (let i = 0; i < bytes.length; i++) {
        value = (value << 8) | (bytes[i] & 0xFF);
      }
      return value;
    }

    // Buffer/Array
    if (Buffer.isBuffer(raw) || Array.isArray(raw)) {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (buf.length === 0) {return 0;}
      if (buf.length === 1) {return buf[0];}
      if (buf.length === 2) {return buf.readInt16BE(0);}
      if (buf.length === 4) {return buf.readInt32BE(0);}
      // For larger buffers, parse as big-endian
      let value = 0;
      for (let i = 0; i < Math.min(buf.length, 4); i++) {
        value = (value << 8) | buf[i];
      }
      return value;
    }

    // String number
    if (typeof raw === 'string') {
      const num = parseFloat(raw);
      return isNaN(num) ? raw : num;
    }

    return raw;
  }

  // ===========================================================================
  // v5.3.96: TIME SYNC ON DEVICE WAKE
  // ===========================================================================

  /**
   * v5.5.904: Detect data type for diagnostic logging (same asSwitchBase)
   */
  _detectDataType(value) {
    if (value === null || value === undefined) {return 'null';}
    if (Buffer.isBuffer(value)) {return `buffer[${value.length}]`;}
    if (typeof value === 'boolean') {return 'bool';}
    if (typeof value === 'number') {
      if (Number.isInteger(value)) {return value >= 0 && value <= 255 ? 'uint8' : 'int32';}
      return 'float';
    }
    if (typeof value === 'string') {return `str[${value.length}]`;}
    if (Array.isArray(value)) {return `arr[${value.length}]`;}
    if (typeof value === 'object') {return 'obj';}
    return typeof value;
  }

  /**
   * v5.5.904: Get DP statistics for diagnostics
   */
  getDPStats() {
    return this._dpStats || {};
  }

  /**
   * Send time sync when device wakes up (received data = device is awake)
   * Only send once per 5 minutes to avoid spam
   */
  _sendTimeSyncIfNeeded() {
    if (require('../zigbee/sleepyBattery').isSleepyBattery(this)
      && require('../zigbee/TimeClusterPolicy').isSleepyNoClock(this)
      && this.useTuyaEpoch !== true) {
      return;
    }
    const now = Date.now();
    const lastSync = this._lastTimeSync || 0;
    const minInterval = 5 * 60 * 1000; // 5 minutes

    if (now - lastSync < minInterval) {return;}

    this._lastTimeSync = now;
    this.log('[TIME-SYNC] [TIME] Device is awake - sending time sync...');

    // v5.5.187: CRITICAL - Auto-detect if device needs Tuya epoch (2000) for LCD display
    // _TZE284_*, _TZE204_*, _TZE200_* with LCD displays need Tuya epoch!
    const mfr = this.getSetting?.('zb_manufacturer_name') || '';
    const needsTuyaEpoch = mfr.toUpperCase().startsWith('_TZE284') || mfr.toUpperCase().startsWith('_TZE204') ||
      this.useTuyaEpoch === true || this.driver?.id?.includes('lcd') ||
      this.driver?.id?.includes('climate');

    // Use improved syncDeviceTimeTuya with epoch auto-detection
    syncDeviceTimeTuya(this, {
      logPrefix: '[TIME-SYNC]',
      useTuyaEpoch: needsTuyaEpoch
    }).catch(e => this.log('[TIME-SYNC] Tuya sync failed:', e.message));

    // Also try via TuyaEF00Manager as fallback
    if (this.tuyaEF00Manager?.sendTimeSync) {
      this.tuyaEF00Manager.sendTimeSync(this.zclNode).catch(e =>
        this.log('[TIME-SYNC] Manager sync failed:', e.message)
      );
    }

    // Also try direct method
    this._sendDirectTimeSync().catch(() => { });
  }

  /**
   * v5.3.98: Send time sync directly to Tuya cluster with TIMEZONE support
   * Based on Z2M Discussion #26036 - device needs local time with proper format
   */
  async _sendDirectTimeSync() {
    try {
      const endpoint = this.zclNode?.endpoints?.[1];
      const tuyaCluster = endpoint?.clusters?.tuya ||
        endpoint?.clusters?.manuSpecificTuya ||
        endpoint?.clusters?.['61184'] ||
        endpoint?.clusters?.[61184];

      if (!tuyaCluster) {return;}

      const now = new Date();

      // Get timezone offset in hours (e.g., +1 for Paris, +2 for Paris DST)
      const timezoneOffsetMinutes = -now.getTimezoneOffset(); // JS gives negative for positive UTC
      const timezoneOffsetHours = Math.floor(timezoneOffsetMinutes / 60);

      this.log('[TIME-SYNC] [TIME] Local time:', now.toLocaleString());
      this.log('[TIME-SYNC] [WORLD] Timezone offset:', `UTC${timezoneOffsetHours >= 0 ? '+' : ''}${timezoneOffsetHours}`);

      // Method 1: Standard Tuya local time format (DP 0x24)
      const localPayload = Buffer.from([
        now.getFullYear() - 2000,
        now.getMonth() + 1,
        now.getDate(),
        now.getHours(),      // LOCAL hours
        now.getMinutes(),
        now.getSeconds(),
        Math.floor((now.getDay() + 6) % 7) // Monday = 0
      ]);

      // Method 2: UTC + Timezone format (DP 0x1C) - for devices that need this
      const utcTimestamp = Math.floor(now.getTime() / 1000);
      const utcPayload = Buffer.alloc(8);
      utcPayload.writeUInt32BE(utcTimestamp, 0);
      utcPayload.writeInt16BE(timezoneOffsetMinutes, 4); // Timezone in minutes
      utcPayload.writeUInt16BE(0, 6); // Reserved

      // Try Method 1 first (local time - most common for TH05Z)
      if (typeof tuyaCluster.setData === 'function') {
        try {
          await tuyaCluster.setData({
            status: 0,
            transid: Math.floor(Math.random() * 255),
            dp: 0x24,
            datatype: 0x00,
            length_hi: 0,
            length_lo: localPayload.length,
            data: localPayload
          });
          this.log('[TIME-SYNC] [OK] Local time sent (DP 0x24)');
        } catch (e) {
          this.log('[TIME-SYNC] DP 0x24 failed:', e.message);
        }

        // Also try UTC+timezone format
        try {
          await tuyaCluster.setData({
            status: 0,
            transid: Math.floor(Math.random() * 255),
            dp: 0x1C, // UTC time sync DP
            datatype: 0x00,
            length_hi: 0,
            length_lo: utcPayload.length,
            data: utcPayload
          });
          this.log('[TIME-SYNC] [OK] UTC+TZ sent (DP 0x1C)');
        } catch (e) {
          // Some devices don't support this - that's OK
        }
      }
    } catch (err) {
      this.log('[TIME-SYNC] [WARN] Error:', err.message);
    }
  }

  // ===========================================================================
  // v5.3.96: COMMON DP HANDLING (buttons, LED, presence, etc.)
  // ===========================================================================

  /**
   * Handle DPs that are common across many device types
   * v5.5.226: Fixed to not trigger button detection for DPs already mapped to capabilities
   */
  async _handleCommonDP(dp, rawValue) {
    const value = this._parseValue(rawValue);

    // -------------------------------------------------------------------------
    // BUTTON PRESS DETECTION (various DPs used by different devices)
    // v5.5.226: Only trigger if device has button capability AND DP is not mapped
    // -------------------------------------------------------------------------
    const buttonDPs = [101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 120, 121];
    const hasButtonCapability = this.hasCapability('button') ||
      this.hasCapability('button.1') ||
      this.hasCapability('button.2');

    // v5.5.226: Check if this DP is already mapped to a capability in dpMappings
    const dpIsMapped = this.dpMappings && this.dpMappings[dp] && this.dpMappings[dp].capability;

    // P3620 (#767, diag 32f64fe8): an explicit cap:null internal/setting DP
    // mapping is driver-owned (same doctrine as P3462 in _handleTuyaDP).
    // _handleCommonDP runs BEFORE that check, so without this guard the
    // generic battery steal / illuminance handlers below still wrote
    // measure_battery=5 from ZG-106Z DP101 over the real ZCL battery.
    const dpMappingEntry = this.dpMappings?.[dp];
    const dpIsInternal = Boolean(dpMappingEntry && typeof dpMappingEntry === 'object'
      && (dpMappingEntry.capability === null || dpMappingEntry.cap === null || dpMappingEntry.internal === true || dpMappingEntry.setting));
    if (dpIsInternal) {return;}

    // v10.3.0 FIX (B8): DPs 101/102/104/105 double as battery-percent DPs.
    // When the device has measure_battery, a 0-2% battery report must NOT be
    // decoded as a button press (and a button DP must not set battery 0-2%).
    const batteryDPs = [4, 10, 14, 15, 21, 100, 101, 102, 104, 105];
    const dpIsBattery = batteryDPs.includes(dp) && this.hasCapability('measure_battery');

    // Only process as button if: has button capability, DP not mapped, value is button-like
    if (hasButtonCapability && !dpIsMapped && !dpIsBattery && buttonDPs.includes(dp) && (value === 0 || value === 1 || value === 2)) {
      this.log(`[BUTTON] [BTN] Button press detected! DP${dp} = ${value}`);

      // Trigger button capability if available
      if (this.hasCapability('button')) {
        await this.safeSetCapabilityValue('button', true).catch(() => { });
        (this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : globalThis.setTimeout)(async () => {
          if (this._destroyed) {return;}
          await this.safeSetCapabilityValue('button', false).catch(() => { });
        }, 500);
      }

      // Emit event for flows
      // v10.3.0 FIX (B8): the button_pressed card declares a 'type' token
      // (app.json), not 'action' - the old token name was silently dropped.
      this.homey.flow.getDeviceTriggerCard('button_pressed')?.trigger(this, {
        button: dp.toString(),
        type: value === 0 ? 'single' : value === 1 ? 'double' : 'hold'
      }).catch(() => { });
    }

    // -------------------------------------------------------------------------
    // LED STATE (commonly DP 101 or DP 13)
    // -------------------------------------------------------------------------
    if ((dp === 13 || dp === 101) && this.hasCapability('onoff.led')) {
      const ledOn = Boolean(value);
      this.log(`[LED] [HINT] LED state: ${ledOn ? 'ON' : 'OFF'}`);
      await this.safeSetCapabilityValue('onoff.led', ledOn).catch(() => { });
    }

    // -------------------------------------------------------------------------
    // PRESENCE/MOTION (DP 1 is most common for presence sensors)
    // v5.5.840: FORUM FIX - Apply invert_presence setting for ZG-204ZL and similar
    // v5.8.3: Use holdoff to prevent false "no motion" triggers (Forum #1335)
    // -------------------------------------------------------------------------
    if (dp === 1 && this.hasCapability('alarm_motion')) {
      let motion = Boolean(value);
      const invertSetting = this.getSetting?.('invert_presence');
      if (invertSetting) {
        motion = !motion;
        this.log(`[PRESENCE] [SYNC] Motion inversion applied: ${Boolean(value)} -> ${motion}`);
      }
      this.log(`[PRESENCE] [WALK] Motion/Presence: ${motion ? 'DETECTED' : 'clear'}`);
      this._handleMotionWithHoldoff(motion);
    }

    // -------------------------------------------------------------------------
    // BATTERY (multiple common DPs)
    // -------------------------------------------------------------------------
    // v5.8.69: Added DP10, DP21, DP102, DP104, DP105 to match unified battery DP list
    // P143: skip battery steal when this DP is already mapped (e.g. contact DP101 -> lux)
    if ([4, 10, 14, 15, 21, 100, 101, 102, 104, 105].includes(dp) && this.hasCapability('measure_battery')) {
      const dpEntry = this.dpMappings?.[dp];
      const mappedCap = dpEntry?.capability;
      if (dpEntry?.internal || dpEntry?.setting || mappedCap === null || (mappedCap && mappedCap !== 'measure_battery' && mappedCap !== 'alarm_battery')) {
        // Sacred mapped DP (lux/temp/etc.) - do not treat as battery %
      } else if (typeof value === 'number' && value >= 0 && value <= 100) {
        this._handleBatteryDP(dp, value);
      }
    }

    // -----------------------------------------------------------------------------
    // ILLUMINANCE (DP 12, 101, 103, or 106 - 101 = ZG-102ZL / contact with lux)
    // v5.5.226: Added DP106 for ZG-204ZM radar sensors
    // v5.5.306: RONNY FIX #760 - Clamp lux to 2000 max for TZE devices
    // P143: include DP101 + apply lux calibration (was missing for mapped contacts)
    // -----------------------------------------------------------------------------
    if ([12, 101, 103, 106].includes(dp) && this.hasCapability('measure_luminance')) {
      // Prefer explicit lux mapping; if DP101 is battery-only mapping, skip
      const mappedCap = this.dpMappings?.[dp]?.capability;
      if (dp === 101 && mappedCap && mappedCap !== 'measure_luminance') {
        // not lux
      } else if (typeof value === 'number' && value >= 0) {
        // v5.5.306: RONNY FIX #760 - Clamp lux for TZE devices (spec: 0-2000 lux)
        const mfr = this.getSetting?.('zb_manufacturer_name') || '';
        let luxValue = value;
        let maxLux = 100000; // Default max

        // v5.12: TZE sensors - raised from 2000 to 10000 (diag: real values 2177-2444 were clamped)
        if (mfr.toUpperCase().startsWith('_TZE284') || mfr.toUpperCase().startsWith('_TZE204') || mfr.toUpperCase().startsWith('_TZE200')) {
          maxLux = 10000; // v5.12: raised from 2000
          // Auto-detect raw ADC values (if > 5x max, likely needs conversion)
          if (luxValue > maxLux * 5) {
            luxValue = Math.round(luxValue / 100);
            this.log(`[LUX] [STAT] Raw ADC converted: ${value} -> ${luxValue} lux`);
          }
          // Clamp to spec range
          if (luxValue > maxLux) {
            this.log(`[LUX] [WARN] Clamping ${luxValue} -> ${maxLux} lux (TZE device spec limit)`);
            luxValue = maxLux;
          }
        }

        // v9.0.415 (P92.123): user calibration factor, applied AFTER the
        // clamp so the user can intentionally exceed the device spec range.
        luxValue = this._applyLuxCalibration(luxValue);

        this.log(`[LUX] [SUN] Illuminance: ${luxValue} lux`);
        await this.safeSetCapabilityValue('measure_luminance', parseFloat(luxValue)).catch(() => { });
      }
    }

    // -------------------------------------------------------------------------
    // TARGET DISTANCE (DP 9 for radar sensors)
    // -------------------------------------------------------------------------
    if (dp === 9 && this.hasCapability('measure_luminance.distance')) {
      const distance = typeof value === 'number' ? value / 100 : value; // cm to m
      this.log(`[RADAR] [LEN] Target distance: ${distance}m`);
      await this.safeSetCapabilityValue('measure_luminance.distance', parseFloat(distance)).catch(() => { });
    }
  }

  /**
   * Handle ZCL data from UniversalDataHandler
   * v5.3.94: FIX - UDH already converts values, don't divide again!
   */
  /**
   * P3524 (ZG-205Z/A, unconfirmed profile): radar configs with iasMotionFallbackOnly use IAS 0x0500 only until
   * the first Tuya DP1 frame arrived (EF00 is primary). noIasMotion stays an unconditional block at the call sites.
   */
  _radarIasFallbackBlocked(cfg) {
    return cfg?.iasMotionFallbackOnly === true && !!this._dp1SeenAt;
  }

  /** P3524: ZCL 0x0400 lux is a fallback only for configs with luxDpPrimary (Z2M #19803: ZCL value 100x too high). */
  _zclLuxSuppressed() {
    try {
      const cfg = typeof this._getRadarConfig === 'function' ? this._getRadarConfig() : null;
      return cfg?.luxDpPrimary === true && !!this._luxDpSeenAt;
    } catch (_e) { return false; }
  }

  _handleZCLData(cluster, attr, value) {
    // Track protocol stats
    if (this._protocolStats?.zcl) {
      this._protocolStats.zcl.received++;
      this._protocolStats.zcl.lastTime = Date.now();
    }

    this.log(`[ZCL-DATA] ${cluster}.${attr} = ${value}`);

    // v5.3.94: UDH already converts values (temp/100, humidity/100, etc.)
    // So we just need to map to capabilities WITHOUT additional division
    const zclMappings = {
      'temperatureMeasurement.measuredValue': 'measure_temperature',
      'msTemperatureMeasurement.measuredValue': 'measure_temperature',
      'relativeHumidity.measuredValue': 'measure_humidity',
      'msRelativeHumidity.measuredValue': 'measure_humidity',
      'illuminanceMeasurement.measuredValue': 'measure_luminance',
      'msIlluminanceMeasurement.measuredValue': 'measure_luminance',
      'powerConfiguration.batteryPercentageRemaining': 'measure_battery',
      'genPowerCfg.batteryPercentageRemaining': 'measure_battery',
      'occupancySensing.occupancy': 'alarm_motion',
      'msOccupancySensing.occupancy': 'alarm_motion',
      // v5.5.64: iasZone.zoneStatus - auto-detect capability (motion > contact)
      'iasZone.zoneStatus': 'auto_ias'
    };

    const key = `${cluster}.${attr}`;
    let capability = zclMappings[key];
    if (capability === 'measure_luminance' && this._zclLuxSuppressed()) {
      this.log('[ZCL-DATA] P3524 ignoring ZCL illuminance (luxDpPrimary: DP106 already seen)');
      return;
    }

    // v5.5.64: Smart IAS Zone mapping - prioritize alarm_motion over alarm_contact for radars
    if (capability === 'auto_ias') {
      if (this.hasCapability('alarm_motion')) {
        capability = 'alarm_motion';
      } else if (this.hasCapability('alarm_contact')) {
        capability = 'alarm_contact';
      } else if (this.hasCapability('alarm_water')) {
        capability = 'alarm_water';
      } else if (this.hasCapability('alarm_smoke')) {
        capability = 'alarm_smoke';
      } else if (this.hasCapability('alarm_vibration')) {
        capability = 'alarm_vibration';
      } else {
        // Default to alarm_motion for sensors
        capability = 'alarm_motion';
      }
      // WHY(P3432b / deCONZ#8573): respect noIasMotion on ZCL UDH IAS path too
      const radarCfgZcl = typeof this._getRadarConfig === 'function' ? this._getRadarConfig() : null;
      if (capability === 'alarm_motion' && (radarCfgZcl?.noIasMotion === true || this._radarIasFallbackBlocked(radarCfgZcl))) {
        this.log(`[ZCL-DATA] P3432b ignoring IAS alarm_motion (noIasMotion profile: ${radarCfgZcl.configName || 'radar'})`);
        return;
      }
      this.log(`[ZCL-DATA] IAS Zone auto-mapped to: ${capability}`);
    }

    if (capability) {
      // Convert boolean-like values
      let finalValue = value;
      if (capability.startsWith('alarm_')) {
        finalValue = typeof value === 'boolean' ? value : value > 0;
      }
      // Apply calibration
      if (typeof finalValue === 'number') {
        finalValue = this._applyCalibration(capability, finalValue);
      }
      // Round numeric values according to sensor_precision
      if (typeof finalValue === 'number') {
        const hp = (capability === 'measure_temperature' || capability === 'measure_humidity')
          && this.getSetting?.('sensor_precision') === '2';
        const f = hp ? 100 : capability === 'measure_battery' ? 1 : 10;
        finalValue = Math.round(finalValue * f) / f;
      }

      this.log(`[ZCL-DATA] -> ${capability} = ${finalValue}`);
      this.safeSetCapabilityValue(capability, finalValue).catch(() => {});
    }
  }

  async _requestInitialDPs() {
    if (!this.tuyaEF00Manager) {return;}

    try {
      const dps = Object.keys(this.dpMappings).map(Number);
      this.log(`[TUYA-DP] Requesting initial DPs: ${dps.join(', ')}`);

      if (typeof this.tuyaEF00Manager.requestDPs === 'function') {
        await this.tuyaEF00Manager.requestDPs(dps);
      }
    } catch (err) {
      this.log('[TUYA-DP] [WARN] Could not request DPs (device may be sleeping)');
    }
  }

  // ===========================================================================
  // ZCL MODE (Standard clusters)
  // ===========================================================================

  async _setupZCLMode(zclNode) {
    this.log('[ZCL] ========================================================');
    this.log('[ZCL] Setting up standard ZCL mode...');
    this.log('[ZCL] ========================================================');

    const endpoint = zclNode?.endpoints?.[1];
    if (!endpoint) {
      this.log('[ZCL] [WARN] No endpoint 1 found');
      return;
    }

    const clusters = endpoint.clusters || {};

    const customHandlers = this.clusterHandlers || {};
    
    // Temperature (0x0402)
    if (!customHandlers.temperatureMeasurement && !customHandlers.msTemperatureMeasurement) {
      await this._setupZCLCluster(clusters,
        ['temperatureMeasurement', 'msTemperatureMeasurement'],
        'measure_temperature',
        (value) => Math.round((value / 100) * 10) / 10
      );
    }

    // Humidity (0x0405)
    if (!customHandlers.relativeHumidity && !customHandlers.msRelativeHumidity) {
      await this._setupZCLCluster(clusters,
        ['relativeHumidity', 'msRelativeHumidity', 'relativeHumidityMeasurement'],
        'measure_humidity',
        // v10.7.0 / P127 (z2m #28987, GH #516): TS0201-clone firmwares report
        // humidity as raw% ×10 - 580 -> 58% via _scaleZclHumidity (not /100).
        (value) => this._scaleZclHumidity(value)
      );
    }

    // Battery (0x0001)
    if (!customHandlers.powerConfiguration && !customHandlers.genPowerCfg) {
      await this._setupZCLCluster(clusters,
        ['powerConfiguration', 'genPowerCfg'],
        'measure_battery',
        (value) => normalizeZclBatteryPercent(value, { manufacturer: manufacturerOf(this) }) ?? 0,
        'batteryPercentageRemaining'
      );
    }

    // Illuminance (0x0400)
    if (!customHandlers.illuminanceMeasurement && !customHandlers.msIlluminanceMeasurement) {
      await this._setupZCLCluster(clusters,
        ['illuminanceMeasurement', 'msIlluminanceMeasurement'],
        'measure_luminance',
        // v9.0.415 (P92.123): user calibration factor (Z2M-style
        // illuminance_calibration) - Tuya lux encodings vary wildly
        // (forum Peter_van_Werkhoven #2114/#2134: shown lux ~0.15-0.5× real).
        // Adaptive: small values are often already linear lux; large values
        // are ZCL log-encoded measuredValue.
        (value) => {
          // WHY(P3524 ZG-205Z/A, unconfirmed): DP106 is the lux source once seen; ZCL 0x0400 only until then
          if (this._zclLuxSuppressed()) {return this.getCapabilityValue('measure_luminance');}
          return this._applyLuxCalibration(this._decodeIlluminanceRaw(value));
        }
      );
    }

    // Occupancy / Motion (0x0406) - v5.5.791: Support inversion
    if (!customHandlers.occupancySensing && !customHandlers.msOccupancySensing) {
      await this._setupZCLCluster(clusters,
        ['occupancySensing', 'msOccupancySensing'],
        'alarm_motion',
        (value) => {
          // P3613: zigbee-clusters OccupancySensingCluster decodes map8('occupied') as a Bitmap
          // ({ occupied: true/false }); raw `value > 0` evaluated to false for Bitmap objects.
          let rawOccupied = false;
          if (typeof value === 'boolean') {
            rawOccupied = value;
          } else if (typeof value === 'number') {
            rawOccupied = value > 0;
          } else if (value && typeof value === 'object') {
            if (typeof value.occupied === 'boolean' || typeof value.occupied === 'number') {
              rawOccupied = Boolean(value.occupied);
            } else if (typeof value.get === 'function' && value.get('occupied') !== undefined) {
              rawOccupied = Boolean(value.get('occupied'));
            } else if (typeof value.value === 'number' || typeof value.value === 'boolean') {
              rawOccupied = Boolean(value.value);
            } else if (value.bitmap !== undefined) {
              rawOccupied = Boolean(value.bitmap);
            }
          }
          let occupied = rawOccupied;
          // v5.5.791: Apply inversion if setting enabled
          const invertSetting = this.getSetting?.('invert_presence');
          if (invertSetting) {
            occupied = !occupied;
            this.log?.(`[ZCL] [SYNC] Occupancy inversion: ${rawOccupied} -> ${occupied}`);
          }
          return occupied;
        },
        'occupancy'
      );
    }

    // IAS Zone (0x0500) - Contact, Motion, Water, Smoke
    await this._setupIASZone(clusters);

    // -------------------------------------------------------------------------
    // v5.5.84: UNIVERSAL ZCL LISTENERS - Auto-discover ALL other clusters
    // Uses TuyaUnifiedParser for maximum coverage
    // -------------------------------------------------------------------------
    this.log('[ZCL-UNIVERSAL] Setting up universal listeners for all endpoints...');
    try {
      setupUniversalZCLListeners(this, zclNode, this.clusterHandlers || {});
    } catch (e) {
      this.log('[ZCL-UNIVERSAL] [WARN] Universal setup warning:', e.message);
    }

    this.log('[ZCL] [OK] ZCL setup complete (with universal coverage)');
  }

  async _setupZCLCluster(clusters, clusterNames, capability, transform, attribute = 'measuredValue') {
    if (!this.hasCapability(capability)) {return;}

    let cluster = null;
    let clusterLabel = null;
    for (const name of clusterNames) {
      if (clusters[name]) {
        cluster = clusters[name];
        clusterLabel = name;
        break;
      }
    }

    if (!cluster) {return;}

    try {
      // Setup attribute listener
      const attrEvent = `attr.${attribute}`;
      cluster.on(attrEvent, (value) => {
        // Track protocol stats
        if (this._protocolStats?.zcl) {
          this._protocolStats.zcl.received++;
          this._protocolStats.zcl.lastTime = Date.now();
        }
        // WHY(forum #2392): keep the last value on ZCL unknown sentinels; DP106/DP110 win once received.
        if (require('../protocol/Zg204zvRx').ignoreZcl(this, capability, value)) {return;}
        if (capability === 'measure_battery') {
          const battery = require('../battery/zcl-percent');
          if (battery.isWaterLeak(this)) {
            if (!battery.isValidZclPercentage(value)) {return;}
            battery.markWaterPercentage(this);
          }
        }
        const transformed = transform(value);
        this.log(`[ZCL] [IN] ${capability} = ${transformed}`);
        this.safeSetCapabilityValue(capability, transformed).catch(() => {});
      });

      // v9.0.412 (P92.120): smart read - attributes this device already
      // answered UNSUPPORTED_ATTRIBUTE for are skipped silently (negative
      // cache persisted in the device store), so diag logs stop flooding
      // with "not supported" on every boot/poll. Transient errors
      // (sleepy device, timeout) are never blacklisted.
      // WHY(P3638 / #767): on non-first boot, sleepy battery sensors are asleep;
      // boot-time readAttributes + configureReporting fail and arm periodic polling.
      const sleepyNonFirstBoot = isSleepyBattery(this) && typeof this.isFirstInit === 'function' && !this.isFirstInit();
      if (!sleepyNonFirstBoot) {
        const readPromise = readAttributesSmart(this, cluster, clusterLabel, [attribute])
          .then(data => {
            if (data?.[attribute] != null) {
              if (require('../protocol/Zg204zvRx').ignoreZcl(this, capability, data[attribute])) {return;}
              if (capability === 'measure_battery') {
                const battery = require('../battery/zcl-percent');
                if (battery.isWaterLeak(this)) {
                  if (!battery.isValidZclPercentage(data[attribute])) {return;}
                  battery.markWaterPercentage(this);
                }
              }
              const transformed = transform(data[attribute]);
              this.log(`[ZCL] Initial ${capability} = ${transformed}`);
              this.safeSetCapabilityValue(capability, transformed).catch(() => {});
            }
          })
          .catch(() => { });

        await Promise.race([readPromise, new Promise(r => safeSetTimeout(this, r, 3000))]);
      }

      // =======================================================================
      // v5.4.00: ENHANCED REPORTING CONFIGURATION (from OpenHAB/Z2M research)
      // minInterval: Don't report more often than this (seconds)
      // maxInterval: Force report even if no change (seconds)
      // minChange: Minimum change to trigger report (after minInterval)
      // =======================================================================
      if (!sleepyNonFirstBoot && typeof cluster.configureReporting === 'function') {
        // Reporting intervals based on capability type
        const reportingConfig = this._getReportingConfig(capability, attribute);

        // v9.0.412 (P92.120): skipped/blacklisted once unsupported instead
        // of logging a failure line on every boot.
        // v9.0.414 (P92.122): when reporting CANNOT be configured, the
        // device must not stay blind - start a polling fallback that
        // reads the attribute through the full fallback chain (named
        // cluster -> raw/numeric cluster -> Tuya DP).
        configureReportingSmart(this, cluster, clusterLabel, {
          [attribute]: reportingConfig
        }).then((ok) => {
          if (ok) {
            this.log(`[ZCL] [OK] Reporting configured: ${capability} (${reportingConfig.minInterval}s-${reportingConfig.maxInterval}s)`);
          } else {
            this._setupCapabilityPollingFallback(cluster, clusterLabel, capability, transform, attribute, reportingConfig);
          }
        }).catch(() => {
          this._setupCapabilityPollingFallback(cluster, clusterLabel, capability, transform, attribute, reportingConfig);
        });
      }

      this.log(`[ZCL] [OK] ${capability} configured`);
    } catch (err) {
      this.log(`[ZCL] [WARN] ${capability} setup failed:`, err.message);
    }
  }

  /**
   * v9.0.414 (P92.122): polling fallback for a capability whose ZCL
   * reporting could not be configured (unsupported / refused). Reads the
   * attribute periodically through the full fallback chain so the device
   * never stays blind. One timer per capability, cleaned up on uninit.
   */
  _setupCapabilityPollingFallback(cluster, clusterLabel, capability, transform, attribute, reportingConfig) {
    try {
      // WHY(P3638 / #767): never arm 15-60m ZCL polling fallback on sleepy battery sensors.
      if (isSleepyBattery(this)) {
        this.log(`[ZCL] P3638 skip polling fallback for sleepy battery ${capability} (passive RX only)`);
        return;
      }
      this._capPollTimers = this._capPollTimers || {};
      if (this._capPollTimers[capability]) { return; } // already polling
      const seconds = Math.min(Math.max(reportingConfig?.maxInterval || 900, 300), 3600);
      const scheduler = this.homey && typeof this.homey.setInterval === 'function' ? this.homey : globalThis;
      this._capPollTimers[capability] = scheduler.setInterval(async () => {
        if (this._destroyed) { return; }
        try {
          const { ok, value, via } = await readSensorWithFallbacks(this, cluster, clusterLabel, attribute, { failover: true }); // P3017 method chain
          if (ok && value !== undefined && value !== null) {
            const transformed = transform(value);
            if (this.getCapabilityValue(capability) !== transformed) {
              this.log(`[ZCL-POLL] [IN] ${capability} = ${transformed} (via ${via})`);
              this.safeSetCapabilityValue(capability, transformed).catch(() => {});
            }
          }
        } catch (_e) { /* sleepy device - next tick retries */ }
      }, seconds * 1000);
      this.log(`[ZCL-POLL] [TIME] ${capability}: reporting unsupported -> polling every ${seconds}s (fallback chain active)`);
    } catch (e) {
      this.log(`[ZCL-POLL] [WARN] polling fallback setup failed for ${capability}: ${e.message}`);
    }
  }

  /**
   * Decode raw illuminance attribute / DP into lux.
   * - ZCL measuredValue is log-encoded: lux = 10^((v-1)/10000) (typically v>>5000)
   * - Many Tuya firmwares put linear lux in the same attribute (v < ~5000)
   * Applying the log formula to linear lux under-reports (~155 vs ~1000, #2134).
   */
  _decodeIlluminanceRaw(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) {return 0;}
    if (n < 5000) {
      return Math.round(n);
    }
    return Math.round(Math.pow(10, (n - 1) / 10000));
  }

  /**
   * v9.0.415 (P92.123): Z2M-style illuminance calibration.
   * Setting `illuminance_calibration` = percentage (10-1000, default 100).
   * Tuya lux encodings vary per firmware (raw lux, log-scale, ADC counts,
   * half-scale...) - let the user align the reported value with reality.
   * @param {number} lux
   * @returns {number}
   */
  _applyLuxCalibration(lux) {
    if (typeof lux !== 'number' || !Number.isFinite(lux)) { return lux; }
    const pct = Number(this.getSetting?.('illuminance_calibration'));
    if (!Number.isFinite(pct) || pct <= 0 || pct === 100) { return lux; }
    const factor = Math.min(Math.max(pct, 10), 1000) / 100;
    return Math.round(lux * factor);
  }

  /**
   * v5.4.00: Get optimal reporting configuration per capability
   * Based on OpenHAB, Z2M, and Hubitat research
   *
   * @param {string} capability - Homey capability name
   * @param {string} attribute - ZCL attribute name
   * @returns {Object} Reporting config {minInterval, maxInterval, minChange}
   */
  _getReportingConfig(capability, attribute) {
    // Battery-powered device detection
    const isBatteryPowered = !this.mainsPowered;

    // Optimal intervals based on capability type
    const configs = {
      // Temperature: Report on 0.5°C change, every 5-60 min (battery) or 1-30 min (mains)
      'measure_temperature': {
        minInterval: isBatteryPowered ? 300 : 60,    // 5 min / 1 min
        maxInterval: isBatteryPowered ? 3600 : 1800, // 1 hour / 30 min
        minChange: 50  // 0.5°C (value in centidegrees)
      },

      // Humidity: Report on 2% change, every 5-60 min (battery) or 1-30 min (mains)
      'measure_humidity': {
        minInterval: isBatteryPowered ? 300 : 60,
        maxInterval: isBatteryPowered ? 3600 : 1800,
        minChange: 200  // 2% (value in 0.01%)
      },

      // Battery: Report on 1% change, every 10 min - 6 hours
      'measure_battery': {
        minInterval: 600,   // 10 min minimum
        maxInterval: 21600, // 6 hours
        minChange: 2        // 1% (ZCL reports half value, so 2 = 1%)
      },

      // Illuminance: Report on significant change, every 1-30 min
      'measure_luminance': {
        minInterval: 60,
        maxInterval: 1800,
        minChange: 1000  // ~25% change in lux
      },

      // Motion/Occupancy: Report immediately (0), max 5 min
      'alarm_motion': {
        minInterval: 0,     // Report immediately
        maxInterval: 300,   // Force update every 5 min
        minChange: 1
      },

      // Contact: Report immediately
      'alarm_contact': {
        minInterval: 0,
        maxInterval: 3600,
        minChange: 1
      }
    };

    // Return config for capability, or default
    return configs[capability] || {
      minInterval: isBatteryPowered ? 300 : 60,
      maxInterval: isBatteryPowered ? 3600 : 1800,
      minChange: 1
    };
  }

  async _setupIASZone(clusters) {
    const iasCluster = clusters.iasZone || clusters.ssIasZone || clusters[0x0500] || clusters[1280];
    if (!iasCluster) {return;}

    try {
      // v5.5.65: Smart capability detection - use EXISTING capability first!
      // Priority: alarm_motion > alarm_contact > alarm_water > alarm_smoke
      let capability = null;

      // Check what capabilities the device ALREADY has
      if (this.hasCapability('alarm_vibration')) {
        capability = 'alarm_vibration';
      } else if (this.hasCapability('alarm_motion')) {
        capability = 'alarm_motion';
      } else if (this.hasCapability('alarm_contact')) {
        capability = 'alarm_contact';
      } else if (this.hasCapability('alarm_water')) {
        capability = 'alarm_water';
      } else if (this.hasCapability('alarm_smoke')) {
        capability = 'alarm_smoke';
      }

      // Only read zoneType if we don't have an existing capability
      if (!capability) {
        try {
          const attrs = await iasCluster.readAttributes(['zoneType']);
          const zoneType = attrs?.zoneType;

          if (zoneType === 0x000D) {capability = 'alarm_motion';}      // Motion
          else if (zoneType === 0x0015) {capability = 'alarm_contact';} // Contact
          else if (zoneType === 0x002A) {capability = 'alarm_water';}   // Water
          else if (zoneType === 0x0028) {capability = 'alarm_smoke';}   // Smoke
          else if (zoneType === 0x002D) {capability = 'alarm_vibration';} // Vibration/Movement
          else {capability = 'alarm_motion';} // Default to motion for sensors
        } catch (e) {
          capability = 'alarm_motion'; // Default to motion on error
        }

        // Only add capability if device doesn't have ANY alarm capability
        if (!this.hasCapability(capability)) {
          await this.addCapability(capability).catch(() => { });
        }
      }

      this.log(`[IAS] Using existing capability: ${capability}`);

      iasCluster.on('attr.zoneStatus', (status) => {
        // v5.9.9: Route through _handleIASZoneStatus for proper inversion logic
        // Previously bypassed XOR inversion, causing reversed values for
        // inverted-by-default contact sensors (F1 Lasse_K HOBEIAN regression)
        this._handleIASZoneStatus(status);
      });

      this.log(`[IAS] [OK] ${capability} configured`);
    } catch (err) {
      this.log('[IAS] Setup error:', err.message);
    }
  }

  // ===========================================================================
  // IAS ZONE STATUS PARSER - Handles ALL formats
  // ===========================================================================

  /**
   * v5.5.17: Universal IAS Zone status parser
   * Handles ALL possible formats: Buffer, serialized Buffer, number, object, bitfield
   *
   * @param {any} zoneStatus - Raw zone status in any format
   * @returns {{alarm1: boolean, alarm2: boolean, tamper: boolean, battery: boolean, raw: number}}
   */
  _parseIASZoneStatus(zoneStatus) {
    let rawValue = 0;

    if (zoneStatus === null || zoneStatus === undefined) {
      return { alarm1: false, alarm2: false, tamper: false, battery: false, raw: 0 };
    }

    // Format 1: Direct number (most common for attr.zoneStatus)
    if (typeof zoneStatus === 'number') {
      rawValue = zoneStatus;
    }
    // Format 2: Boolean (some devices send true/false directly)
    else if (typeof zoneStatus === 'boolean') {
      rawValue = zoneStatus ? 1 : 0;
    }
    // Format 3: Node.js Buffer
    else if (Buffer.isBuffer(zoneStatus)) {
      rawValue = zoneStatus.length >= 2
        ? (zoneStatus[1] << 8) | zoneStatus[0]  // Little-endian
        : zoneStatus[0] || 0;
    }
    // Format 4: Serialized Buffer {type: "Buffer", data: [1, 0]}
    else if (zoneStatus.type === 'Buffer' && Array.isArray(zoneStatus.data)) {
      const data = zoneStatus.data;
      rawValue = data.length >= 2
        ? (data[1] << 8) | data[0]  // Little-endian
        : data[0] || 0;
    }
    // Format 5: Array directly [1, 0]
    else if (Array.isArray(zoneStatus)) {
      rawValue = zoneStatus.length >= 2
        ? (zoneStatus[1] << 8) | zoneStatus[0]
        : zoneStatus[0] || 0;
    }
    // Format 6: Object with properties {alarm1: true, alarm2: false, ...}
    else if (typeof zoneStatus === 'object') {
      // Try to read individual bits from object
      if ('alarm1' in zoneStatus || 'alarm2' in zoneStatus) {
        return {
          alarm1: !!zoneStatus.alarm1,
          alarm2: !!zoneStatus.alarm2,
          tamper: !!zoneStatus.tamper,
          battery: !!zoneStatus.batteryLow || !!zoneStatus.battery,
          raw: (zoneStatus.alarm1 ? 1 : 0) | (zoneStatus.alarm2 ? 2 : 0)
        };
      }
      // Try to extract value from object
      if ('value' in zoneStatus) {
        rawValue = typeof zoneStatus.value === 'number' ? zoneStatus.value : 0;
      } else if ('data' in zoneStatus) {
        rawValue = typeof zoneStatus.data === 'number' ? zoneStatus.data : 0;
      }
    }
    // Format 7: String (some devices send "1" or "true")
    else if (typeof zoneStatus === 'string') {
      if (zoneStatus === 'true' || zoneStatus === '1') {
        rawValue = 1;
      } else {
        rawValue = parseInt(zoneStatus, 10) || 0;
      }
    }

    // Parse bits from raw value (ZCL IAS Zone Status bitmap)
    // Bit 0: Alarm1 (zone-specific alarm)
    // Bit 1: Alarm2 (zone-specific alarm)
    // Bit 2: Tamper
    // Bit 3: Battery low
    return {
      alarm1: (rawValue & 0x01) !== 0,
      alarm2: (rawValue & 0x02) !== 0,
      tamper: (rawValue & 0x04) !== 0,
      battery: (rawValue & 0x08) !== 0,
      raw: rawValue
    };
  }

  /**
   * v5.13.6: Sensor-specific Flow Triggering
   * Overrides TuyaZigbeeDevice._triggerCustomFlowsIfNeeded to handle advanced sensor flows
   */
  async _triggerCustomFlowsIfNeeded(capability, value, previousValue) {
    // Only trigger on actual state CHANGES (not repeats)
    if (value === previousValue) {return;}

    try {
      const driverId = this.driver.id;

      // Smoke detector flows
      if (capability === 'alarm_smoke') {
        const cardIds = value 
          ? [`${driverId}_alarm_smoke_true`, 'smoke_detector_advanced_alarm_smoke_true', 'smoke_alarm_triggered']
          : [`${driverId}_alarm_smoke_false`, 'smoke_detector_advanced_alarm_smoke_false', 'smoke_alarm_cleared'];
        
        for (const cardId of cardIds) {
          if (await this.triggerFlowCard(cardId, { smoke: value })) {break;}
        }
      }

      // Gas sensor flows
      if (capability === 'alarm_gas') {
        const cardIds = value 
          ? [`${driverId}_alarm_gas_true`, 'gas_sensor_alarm_gas_true', 'gas_alarm_triggered']
          : [`${driverId}_alarm_gas_false`, 'gas_sensor_alarm_gas_false', 'gas_alarm_cleared'];
        
        for (const cardId of cardIds) {
          if (await this.triggerFlowCard(cardId, { gas: value })) {break;}
        }
      }

      // Water leak sensor flows
      if (capability === 'alarm_water') {
        const cardIds = value 
          ? [`${driverId}_alarm_water_true`, 'water_leak_sensor_alarm_water_true', 'water_leak_detected']
          : [`${driverId}_alarm_water_false`, 'water_leak_sensor_alarm_water_false', 'water_leak_cleared'];
        
        for (const cardId of cardIds) {
          if (await this.triggerFlowCard(cardId, { water: value })) {break;}
        }
      }

      // Contact sensor flows - include canonical opened/closed IDs used by compose manifests
      if (capability === 'alarm_contact') {
        const cardIds = value 
          ? [
            `${driverId}_alarm_contact_true`,
            `${driverId}_opened`,
            `${driverId}_contact_opened`,
            `${driverId}_contact_sensor_opened`,
            'contact_sensor_alarm_contact_true',
            'contact_sensor_opened',
            'contact_opened',
          ]
          : [
            `${driverId}_alarm_contact_false`,
            `${driverId}_closed`,
            `${driverId}_contact_closed`,
            `${driverId}_contact_sensor_closed`,
            'contact_sensor_alarm_contact_false',
            'contact_sensor_closed',
            'contact_closed',
          ];
        
        for (const cardId of cardIds) {
          if (await this.triggerFlowCard(cardId)) {break;}
        }
      }

      // Tamper flows
      if (capability === 'alarm_tamper' && value === true) {
        const cardIds = [`${driverId}_tamper_true`, `${driverId}_alarm_tamper_true`, 'contact_sensor_tamper_true', 'vibration_sensor_tamper_true'];
        for (const cardId of cardIds) {
          if (await this.triggerFlowCard(cardId)) {break;}
        }
      }

      // Vibration flows
      if ((capability === 'alarm_vibration' || capability === 'alarm_generic.vibration') && value === true) {
        const cardIds = ['vibration_sensor_vibration_detected', 'vibration_sensor_vibration_alarm', `${driverId}_vibration_detected`];
        for (const cardId of cardIds) {
          await this.triggerFlowCard(cardId);
        }
      }

      // Illuminance change
      if (capability === 'measure_luminance' && typeof value === 'number') {
        await this.triggerFlowCard(`${driverId}_illuminance_changed`, { lux: value }).catch(() => {
          return this.triggerFlowCard('motion_illuminance_changed', { lux: value });
        });
      }

      // v5.13.4: Hook probe observation
      if (this._probeObservationSamples && capability.startsWith('measure_temperature')) {
        this._recordProbeObservation?.();
      }

    } catch (err) {
      this.log(`[WARN] [FLOW] Trigger error: ${err.message}`);
    }
  }

  /**
   * v5.5.28: Apply calibration offset from settings
   * @param {string} capability - Capability name
   * @param {any} value - Raw value
   * @returns {any} - Calibrated value
   */
  _applyCalibration(capability, value, opts) {
    // Only calibrate numeric values
    if (typeof value !== 'number') {return value;}
    // WHY(P3002): DP/ZCL handlers calibrate before safeSet; mark the output so safeSet
    // (which calls this same method with forSet) does not add the offset again.
    let out = this._applyCalibrationRaw(capability, value);
    if (!(opts && opts.forSet)) {
      CalibrationLedger.mark(this, capability, value, out);
      // P3023: value-anomaly check (range / rate / ×10^k scale); corrects only a confirmed scale
      // confusion when SoakFlags.anomalyCorrect (master soak), otherwise flags only.
      try { out = require('../smart/ValueAnomaly').apply(this, capability, out); } catch (_e) { /* optional */ }
    }
    return out;
  }

  _applyCalibrationRaw(capability, value) {
    if (typeof capability !== 'string') {return value;} // P3065: internal DPs (capability null) were throwing on startsWith

    const settings = this.getSettings?.() || {};

    // v5.13.2: Support sub-capabilities via regex matching
    const hp = settings.sensor_precision === '2';
    const f = hp ? 100 : 10;

    if (capability.startsWith('measure_temperature')) {
      const tempOffset = parseFloat(settings.temperature_calibration ?? settings.temperature_offset) || 0;
      if (tempOffset !== 0) {
        const calibrated = Math.round((value + tempOffset) * f) / f;
        this.log(`[CALIBRATION] ${capability}: ${value}°C + ${tempOffset}°C = ${calibrated}°C`);
        return calibrated;
      }
    } else if (capability.startsWith('measure_humidity')) {
      const humOffset = parseFloat(settings.humidity_calibration ?? settings.humidity_offset ?? settings.moisture_calibration) || 0;
      if (humOffset !== 0) {
        const calibrated = Math.max(0, Math.min(100, Math.round((value + humOffset) * f) / f));
        this.log(`[CALIBRATION] ${capability}: ${value}% + ${humOffset}% = ${calibrated}%`);
        return calibrated;
      }
    }

    return value;
  }

  // ===========================================================================
  // CAPABILITY REGISTRATION OVERRIDE (Block ZCL for Tuya DP)
  // ===========================================================================

  async registerCapability(capabilityId, clusterId, opts) {
    if (this._isPureTuyaDP) {
      this.log(`[ZCL-GUARD] [STOP] registerCapability(${capabilityId}) BLOCKED - Tuya DP device`);
      return;
    }
    return super.registerCapability(capabilityId, clusterId, opts);
  }

  async registerAllCapabilitiesWithReporting() {
    if (this._isPureTuyaDP) {
      this.log('[ZCL-GUARD] [STOP] registerAllCapabilitiesWithReporting() BLOCKED - Tuya DP device');
      return;
    }
    return super.registerAllCapabilitiesWithReporting();
  }

  // ===========================================================================
  // TUYA STATUS HANDLER (called by TuyaSpecificClusterDevice or TuyaEF00Manager)
  // ===========================================================================

  /**
   * v5.3.82: CRITICAL - Handle Tuya status reports
   * This method is called when Tuya DP data is received
   */
  onTuyaStatus(status) {
    this.log('[TUYA-STATUS] ====================================================');
    this.log('[TUYA-STATUS] [IN] Received Tuya status data!');
    this.log('[TUYA-STATUS] Raw data:', JSON.stringify(status));

    try {
      // Handle different status formats
      if (Array.isArray(status)) {
        // Array of datapoints: [{dp: 1, value: 230}, {dp: 2, value: 65}]
        for (const item of status) {
          const dp = item.dp ?? item.dpId ?? item.id;
          const value = item.value !== undefined ? item.value : item.data;
          if (dp !== undefined && value !== undefined) {
            this._handleDP(dp, value);
          }
        }
      } else if (typeof status === 'object' && status !== null) {
        // Object with datapoints property
        if (status.datapoints) {
          for (const dp of status.datapoints) {
            this._handleDP(dp.dp ?? dp.dpId, dp.value ?? dp.data);
          }
        }
        // Object with numeric keys (DP IDs)
        for (const [key, value] of Object.entries(status)) {
          const dp = parseInt(key);
          if (!isNaN(dp) && value !== undefined) {
            this._handleDP(dp, value);
          }
        }
        // Single DP object
        if (status.dp !== undefined || status.dpId !== undefined) {
          const dp = status.dp ?? status.dpId;
          const value = status.value !== undefined ? status.value : status.data;
          this._handleDP(dp, value);
        }
      }
    } catch (err) {
      this.error('[TUYA-STATUS] Error processing status:', err.message);
    }

    this.log('[TUYA-STATUS] ====================================================');
  }

  // ===========================================================================
  // UTILITY METHODS
  // ===========================================================================

  /**
   * Get current sensor values
   */
  getSensorValues() {
    return { ...this._sensorValues };
  }

  /**
   * Get last update timestamp
   */
  getLastUpdate() {
    return this._lastUpdate;
  }

  /**
   * Check if device is Tuya DP
   */
  isTuyaDP() {
    return this._protocolInfo?.isTuyaDP || false;
  }

  /**
   * Log available clusters (for debugging)
   */
  logClusters() {
    try {
      const endpoints = this.zclNode?.endpoints || {};
      for (const [epId, ep] of Object.entries(endpoints)) {
        const clusters = Object.keys(ep?.clusters || {});
        this.log(`[CLUSTERS] Endpoint ${epId}: ${clusters.join(', ') || '(none)'}`);
      }
    } catch (err) {
      this.log('[CLUSTERS] Error:', err.message);
    }
  }

  // ===========================================================================
  // v5.5.27: TuyaDataQuery Integration
  // ===========================================================================

  /**
   * v5.5.27: Query Tuya DPs - standardized DP query method
   * @param {number|number[]} dpIds - DP IDs to query
   * @param {Object} options - Query options
   */
  async tuyaDataQuery(dpIds, options = {}) {
    return tuyaDataQuery(this, dpIds, options);
  }

  /**
   * v5.5.27: Safe query for sleepy devices - respects wake windows
   * @param {number|number[]} dpIds - DP IDs to query
   * @param {Object} options - Query options
   */
  async safeTuyaDataQuery(dpIds, options = {}) {
    return safeTuyaDataQuery(this, dpIds, options);
  }

  /**
   * v5.5.27: Check if this device is a sleepy end device
   * @returns {boolean}
   */
  isSleepyEndDevice() {
    return isSleepyEndDevice(this);
  }

  /**
   * v5.5.27: Update last radio activity timestamp
   * Call this from DP/ZCL handlers to track device wake state
   * v5.5.33: Also mark device awake forDataQuery
   * v5.5.111: Also read battery while device is awake!
   */
  updateRadioActivity() {
    updateRadioActivity(this);

    // v5.5.33: Mark awake for queries
    if (this.DataQuery) {
      this.DataQuery.markAwake();
    }

    // v5.5.111: Read battery while device is awake (for sleepy devices)
    // Only if battery-powered and not read recently (debounce 5 min)
    if (!this.mainsPowered && this.hasCapability('measure_battery')) {
      const now = Date.now();
      const lastRead = this._lastBatteryRead || 0;
      const BATTERY_READ_INTERVAL = 5 * 60 * 1000; // 5 minutes

      if (now - lastRead > BATTERY_READ_INTERVAL) {
        this._lastBatteryRead = now;
        this._readBatteryWhileAwake();
      }
    }
  }

  /**
   * v5.5.118: Smart battery reading for sleepy devices
   * - Called automatically from updateRadioActivity() with 5min debounce
   * - Keep previous value if read fails (device went back to sleep)
   * - Timeout prevents hanging
   * - Clear logging of value changes
   */
  async _readBatteryWhileAwake() {
    const currentBattery = this.getCapabilityValue('measure_battery');

    try {
      const ep1 = this.zclNode?.endpoints?.[1];
      if (!ep1) {return;}

      const powerCluster =
        ep1.clusters?.powerConfiguration ||
        ep1.clusters?.genPowerCfg ||
        ep1.clusters?.[0x0001];

      if (!powerCluster?.readAttributes) {
        return; // Silent - no power cluster
      }

      this.log(`[BATTERY-WAKE] [BAT] Current: ${currentBattery}% - reading while awake...`);

      const data = await Promise.race([
        powerCluster.readAttributes(['batteryPercentageRemaining', 'batteryVoltage']),
        new Promise((_, reject) => safeSetTimeout(this, () => { if (this._destroyed) {return;} reject(new Error('Timeout')); }, 2000))
      ]);

      if (data?.batteryPercentageRemaining !== undefined && data.batteryPercentageRemaining !== 255) {
        // WHY(P3635 / diag c126dd99+722da7ad, ZG-204Z v9.0.1718): HOBEIAN
        // reports ZCL batteryPercentageRemaining=200 + batteryVoltage=30 as
        // frozen placeholders while DP121 carries the real percent (30/34%).
        // 200 must be a sentinel here (whitelist in UnifiedBatteryHandler
        // still wins), and the placeholder voltage must not overwrite DP121.
        const battery = normalizeZclBatteryPercent(
          data.batteryPercentageRemaining,
          { manufacturer: manufacturerOf(this), treat200AsSentinel: true },
        );
        if (battery == null) {
          this.log(`[BATTERY-WAKE] [BAT] ZCL 200 sentinel - KEEPING: ${currentBattery}%`);
          return;
        }
        require('../battery/zcl-percent').markWaterPercentage(this);
        this.log(`[BATTERY-WAKE] [BAT] Battery UPDATED: ${currentBattery}% -> ${battery}%`);
        await this.safeSetCapabilityValue('measure_battery', parseFloat(battery)).catch(() => { });
        // v5.8.69: Persist for sleeping device restore
        await this.setStoreValue('last_battery_percentage', battery).catch(() => {});
      } else if (data?.batteryVoltage !== undefined && data.batteryVoltage > 0) {
        if (require('../battery/zcl-percent').waterPercentageKnown(this)) {return;}
        // Fallback: estimate from voltage (CR2450/CR2032: 3.0V=100%, 2.0V=0%)
        const voltage = data.batteryVoltage / 10;
        // v5.8.67: Non-linear curve instead of broken linear formula
        const battery = this._voltageToPercentCurve(Math.round(voltage * 1000));
        this.log(`[BATTERY-WAKE] [BAT] Battery UPDATED (voltage): ${currentBattery}% -> ${battery}%`);
        await this.safeSetCapabilityValue('measure_battery', parseFloat(battery)).catch(() => { });
        // v5.8.69: Persist for sleeping device restore
        await this.setStoreValue('last_battery_percentage', battery).catch(() => {});
      } else {
        this.log(`[BATTERY-WAKE] [BAT] No valid data - KEEPING: ${currentBattery}%`);
      }
    } catch (e) {
      // Device went back to sleep - keep previous value
      this.log(`[BATTERY-WAKE] [BAT] Device sleeping - KEEPING: ${currentBattery}%`);
    }
  }

  /**
   * v5.5.27: Generic refresh handler for Flow Cards
   * Override refreshAll() in subclass to implement device-specific refresh
   */
  async onFlowCardRefresh() {
    this.log('[REFRESH] Flow card refresh triggered');

    if (typeof this.refreshAll === 'function') {
      return this.refreshAll();
    }
    if (typeof this.refreshBattery === 'function') {
      return this.refreshBattery();
    }

    // Default: query common DPs based on device mappings
    const dpIds = Object.keys(this.dpMappings || {}).map(Number).filter(n => !isNaN(n));
    if (dpIds.length > 0) {
      this.log(`[REFRESH] Querying ${dpIds.length} DPs: [${dpIds.join(', ')}]`);
      return this.safeTuyaDataQuery(dpIds, { logPrefix: '[REFRESH]' });
    }

    this.log('[REFRESH] No refresh method or dpMappings available');
    return false;
  }

  /**
   * v5.5.28: Sync device time (for devices with clocks/displays)
   * Uses TuyaTimeSync module
   * @param {Object} options - Sync options
   */
  async syncTime(options = {}) {
    // #110 / Z2M #13004: per-device opt-out (setting tuya_time_sync off).
    if (!require('../tuya/TimeSyncPolicy').timeSyncAllowed(this)) { return { skipped: 'time_sync_disabled' }; }
    return syncDeviceTime(this, options);
  }

  /**
   * v5.5.31: Force immediate data recovery
   * Useful for manual refresh or Flow Card action
   */
  async forceDataRecovery() {
    this.log('[HYBRID-SENSOR] [ALERT] Force data recovery triggered');

    if (this._dataRecoveryManager) {
      await this._dataRecoveryManager.forceRecovery();
    } else {
      // Fallback: use existing retry mechanism
      await this._forceDataRetry?.();
    }

    return true;
  }

  /**
   * v5.5.27: Get DP presets for this device type
   * @returns {Object} DP preset constants
   */
  static get DP_PRESETS() {
    return DP_PRESETS;
  }

  /**
   * v5.5.25: Clean up timers on device deletion
   */
  async onDeleted() {
    this._destroyed = true;
    this._p3643DetachListeners();
    this.log('[HYBRID-SENSOR] Device deleted - cleaning up...');

    // Clear dataQuery interval
    if (this._dataQueryInterval) {
      this.homey.clearInterval(this._dataQueryInterval);
      this._dataQueryInterval = null;
    }

    // v9.0.414 (P92.122): Clear capability polling fallback timers
    if (this._capPollTimers) {
      for (const cap of Object.keys(this._capPollTimers)) {
        try {
          const clearer = this.homey && typeof this.homey.clearInterval === 'function'
            ? this.homey.clearInterval.bind(this.homey) : clearInterval;
          clearer(this._capPollTimers[cap]);
        } catch (_e) { /* no-op */ }
      }
      this._capPollTimers = {};
    }

    // Clear optimization timer
    if (this._optimizationTimer) {
      clearTimeout(this._optimizationTimer);
      this._optimizationTimer = null;
    }

    // v5.5.30: Clear data retry timers
    if (this._dataRetryTimer) {
      clearTimeout(this._dataRetryTimer);
      this._dataRetryTimer = null;
    }
    if (this._secondRetryTimer) {
      clearTimeout(this._secondRetryTimer);
      this._secondRetryTimer = null;
    }

    // v5.5.33: Clear capability status timer
    if (this._capabilityStatusTimer) {
      clearTimeout(this._capabilityStatusTimer);
      this._capabilityStatusTimer = null;
    }

    // v5.5.31: Clean up DataRecoveryManager
    if (this._dataRecoveryManager) {
      this._dataRecoveryManager.destroy();
      this._dataRecoveryManager = null;
    }

    // Clear TuyaEF00Manager
    if (this.tuyaEF00Manager) {
      this.tuyaEF00Manager.removeAllListeners?.();
      this.tuyaEF00Manager = null;
    }

    // Clear UniversalDataHandler
    if (this.universalDataHandler) {
      this.universalDataHandler.removeAllListeners?.();
      this.universalDataHandler = null;
    }

    // v5.5.63: Clear ProtocolAutoOptimizer
    if (this.protocolOptimizer) {
      this.protocolOptimizer.destroy();
      this.protocolOptimizer = null;
    }

    this.log('[HYBRID-SENSOR] [OK] Cleanup complete');

    // v9.0.349: Call parent onDeleted so zigbee listeners are removed
    // (prevents "Cannot read properties of null (reading '_onDeleted')" crashes)
    if (super.onDeleted && typeof super.onDeleted === 'function') {
      try {
        await super.onDeleted();
      } catch (err) {
        this.error('Parent onDeleted failed:', err);
      }
    }
  }

  // v5.8.49: Handle settings changes - write Tuya DPs for common sensor settings
  // SDK3 best practice: onSettings writes config back to device in real-time
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    // Call parent onSettings first (handles power_source, battery_type, optimization_mode)
    await super.onSettings({ oldSettings, newSettings, changedKeys });

    this.log(`[SENSOR] [SETTINGS] Changed: ${changedKeys.join(', ')}`);

    // Map common sensor setting keys to Tuya DPs
    const SETTING_DP_MAP = {
      sensitivity: { dp: 2, type: 'value' },
      motion_sensitivity: { dp: 2, type: 'enum' },
      detection_delay: { dp: 102, type: 'value' },
      reporting_interval: { dp: 104, type: 'value' },
      illuminance_threshold: { dp: 103, type: 'value' },
      temperature_offset: { dp: 106, type: 'value', scale: 10 },
      humidity_offset: { dp: 107, type: 'value', scale: 10 },
      alarm_duration: { dp: 105, type: 'value' },
      // v9.0.423 (P92.130): canonical Tuya mmWave radar settings
      // (Z2M MTG075/ZY-M100 map - the same one presence_sensor_radar uses).
      // The presence-hybrid drivers (air_purifier_presence,
      // climate_sensor_presence, device_air_purifier_presence) declare
      // these settings; unknown DPs are safely rejected by other devices.
      radar_sensitivity: { dp: 2, type: 'value' },
      min_range: { dp: 3, type: 'value', scale: 100 },        // m -> cm
      max_range: { dp: 4, type: 'value', scale: 100 },        // m -> cm
      detection_range: { dp: 4, type: 'value', scale: 100 },  // alias
      shield_range: { dp: 3, type: 'value', scale: 100 },     // alias
      entry_filter_time: { dp: 101, type: 'value', scale: 10 },
      fading_time: { dp: 102, type: 'value', scale: 10 },
      indicator: { dp: 108, type: 'bool' },
    };

    for (const key of changedKeys) {
      try {
        const mapping = SETTING_DP_MAP[key];
        if (mapping && this.tuyaEF00Manager) {
          let val = typeof newSettings[key] === 'boolean' ? newSettings[key] ? 1 : 0 : parseInt(newSettings[key]) || 0;
          if (mapping.scale) {val = Math.round(val * mapping.scale);}
          await this.tuyaEF00Manager.sendDP(mapping.dp, val, mapping.type);
          this.log(`[SENSOR] [SETTINGS] Applied ${key}=${val} (DP${mapping.dp})`);
        } else {
          this.log(`[SENSOR] [SETTINGS] ${key} = ${newSettings[key]} (no DP mapping or no Tuya manager)`);
        }
      } catch (err) {
        this.log(`[SENSOR] [SETTINGS] Error ${key}: ${err.message}`);
      }
    }
  }
}

UnifiedSensorBase.UnifiedSensorBase = UnifiedSensorBase;
UnifiedSensorBase.SensorBase = UnifiedSensorBase;
UnifiedSensorBase._p3065ApplyTransform = require('../utils/dp-transform').applyTransform; // P3065

module.exports = UnifiedSensorBase;

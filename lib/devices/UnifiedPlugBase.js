'use strict';

const TuyaZigbeeDevice = require('../tuya/TuyaZigbeeDevice');
const { applyMappedDpSideEffects } = require('../tuya/applyMappedDp');
const { BoundCluster } = require('zigbee-clusters');
const greenPower = require('../green_power');
const { containsCI } = require('../utils/CaseInsensitiveMatcher');
const { CONFIGS: REPORTING } = require('../constants/REPORTING_CONFIGS');
const ProtocolAutoOptimizer = require('../ProtocolAutoOptimizer');
const { getAppVersionPrefixed } = require('../utils/AppVersion');
const ManufacturerVariationManager = require('../ManufacturerVariationManager');
const { ProductValueValidator } = require('../ProductValueValidator');
const { ensureManufacturerSettings } = require('../helpers/ManufacturerNameHelper');
// v5.5.84: Universal parser for intelligent multi-format support
const {
  parseTuyaFrame,
  getUniversalDPMapping,
  setupUniversalZCLListeners,
} = require('../tuya/TuyaUnifiedParser');

/**
 *UnifiedPlugBase - Base class for ALL Tuya smart plugs
 *
 * v5.5.63: TRUE HYBRID - Listens to BOTH Tuya DP AND ZCL simultaneously
 *          After 15 min, pauses unused protocol methods
 *
 * FEATURES:
 * - On/Off control (ZCL or Tuya DP)
 * - Energy monitoring (power, voltage, current, energy)
 * - Anti-double initialization
 * - MaxListeners bump
 * - Protocol auto-detection
 * - v5.5.49: MULTI-FALLBACK Tuya DP handling
 *
 * FALLBACK CHAIN:
 * - P1: BoundCluster.bind() (Athom SDK)
 * - P2: cluster.on('response') (Community)
 * - P3: endpoint.on('frame') (Raw)
 * - P4: TuyaEF00Manager (Legacy)
 *
 * SUPPORTED PLUG TYPES:
 * - Smart plug (basic on/off)
 * - Energy monitoring plug
 * - USB outlets
 * - Power strips (single device, not multi-gang)
 */
class UnifiedPlugBase extends TuyaZigbeeDevice {

  get mainsPowered() { return true; }
  get maxListeners() { return 50; }

  get plugCapabilities() {
    return ['onoff', 'measure_power', 'meter_power', 'measure_voltage', 'measure_current'];
  }

  // v5.12.25: Configurable ZCL energy divisors with user-defined scaling support
  get zclEnergyDivisors() {
    // v5.12.0: Allow user settings to override multipliers for ZCL devices
    const powerScale = parseFloat(this.getSetting?.('power_scale')) || 1;
    const voltageScale = parseFloat(this.getSetting?.('voltage_scale')) || 1;
    const currentScale = parseFloat(this.getSetting?.('current_scale')) || 1;
    const energyScale = parseFloat(this.getSetting?.('meter_power_scale')) || parseFloat(this.getSetting?.('energy_scale')) || 1;

    let mfr = this.getSetting?.('zb_manufacturer_name') || '';
    // WHY(P3574 #559): zb_manufacturer_name can still be empty right after pairing or an app update;
    // fall back to the identity helper so the exact-couple divisors below do not silently revert to /10.
    if (!mfr) { try { mfr = (typeof this.getManufacturerName === 'function' && this.getManufacturerName()) || ''; } catch (_e) { mfr = ''; } }
    // Z2M/forum: PJ-1203A (81yrt3*) and TS011F USB plugs (w0qqde0g) report activePower in Watts (÷1), not deciWatts.
    const isDirectWatt = containsCI(mfr, '81yrt3')
      || containsCI(mfr, 'w0qqde0g');
    // WHY(P3574 #559): _TZ3210_w0qqde0g (Haozee HT-SP-ZB-01) reports 0x0B04 rmsVoltage in plain volts
    // (user interview 241, shown as 22.x V with /10). deCONZ tuya/_TZ3000_TS011F_smart_plug.json
    // (state/voltage eval Item.val = Attr.val) and Hubitat kkossev Tuya Zigbee Metering Plug getVoltageDiv()
    // (1 for ZCL TS011F) agree. With /10 the P3400 authority rejected every real report (22.8 < 50 V).
    const isDirectVolt = containsCI(mfr, 'w0qqde0g');

    return { 
      power: (isDirectWatt ? 1 : 10) / powerScale, 
      voltage: (isDirectVolt ? 1 : 10) / voltageScale, 
      current: 1000 / currentScale,
      energy: 100 / energyScale
    };
  }

  /**
   * v5.5.130: ENRICHED dpMappings from Zigbee2MQTT TS011F/TS0121 documentation
   * https://www.zigbee2mqtt.io/devices/TS011F_plug_1.html
   */
  get dpMappings() {
    return {
      // Core control
      1: { capability: 'onoff', transform: (v) => v === 1 || v === true },
      9: { capability: 'onoff.usb1', transform: (v) => v === 1 || v === true },

      // Child lock / Button lock
      7: { capability: null, setting: 'child_lock' }, // true/false

      // Countdown timer (seconds)
      11: { capability: null, internal: 'countdown', writable: true },

      // Power on behavior (0=off, 1=on, 2=previous)
      14: { capability: 'power_on_behavior', transform: (v) => ({ 0: 'off', 1: 'on', 2: 'previous' }[v] ?? 'previous') },
      121: { capability: 'power_on_behavior', transform: (v) => ({ 0: 'off', 1: 'on', 2: 'previous' }[v] ?? 'previous') }, // Alternative DP

      // Energy monitoring (v9.1: smartDivisor for auto-detection)
      17: { capability: 'measure_current', smartDivisor: true },   // mA -> A
      18: { capability: 'measure_power', smartDivisor: true },     // W * 10
      19: { capability: 'measure_voltage', smartDivisor: true },   // V * 10
      20: { capability: 'meter_power', smartDivisor: true },       // kWh * 100
      21: { capability: null, internal: 'frequency', divisor: 100 }, // Hz

      // LED indicator mode (0=off, 1=on/off_state, 2=position)
      26: { capability: null, setting: 'indicator_mode' },
      27: { capability: null, setting: 'indicator_mode' }, // Alternative DP

      // Advanced energy
      101: { capability: null, internal: 'power_factor', divisor: 10 },
      102: { capability: null, setting: 'max_power_alert' }, // W threshold
      103: { capability: null, setting: 'energy_reset' }, // Reset meter
    };
  }

  async onNodeInit({ zclNode }) {
    // v5.12.60 (P92.128): partial-init resilience - base crash must not
    // kill the plug's own (already guarded) init chain.
    if (super.onNodeInit) {
      try {
        await super.onNodeInit({ zclNode });
      } catch (e) {
        this.error(`[HYBRID-PLUG] [WARN] base onNodeInit failed (continuing): ${e.message}`);
        this.zclNode = this.zclNode || zclNode;
      }
    }

    if (this.PlugInited) {
      this.log('[HYBRID-PLUG] [WARN] Already initialized');
      return;
    }
    this.PlugInited = true;

    // v5.8.57: Ensure zb_manufacturer_name / zb_model_id settings populated
    await ensureManufacturerSettings(this).catch(() => {});

    // v5.6.2: Initialize intelligent value validator
    try {
      const driverType = this.driver?.id || 'plug_smart';
      const productType = ProductValueValidator.detectProductType(driverType);
      this._valueValidator = ProductValueValidator.createDeviceValidator(this, productType);
      this.log(`[VALIDATOR] [GOAL] Initialized for productType: ${productType}`);
    } catch (e) {
      this.log(`[HYBRID-PLUG] [WARN] Validator init: ${e.message}`);
    }

    // Reject phantom sub-devices
    const data = this.getData();
    if (data.subDeviceId !== undefined) {
      await this.setUnavailable(`[WARN] Phantom device (subDevice ${data.subDeviceId}). Delete this.`).catch(() => { });
      return;
    }

    // v5.11.182: CRITICAL - Wrap init chain to guarantee capability listener registration
    this.zclNode = zclNode;
    let initError = null;
    try {
      // v5.6.0: Apply dynamic manufacturerName configuration
      await this._safeInvoke(async () => await this._applyManufacturerConfig(), 'applyManufacturerConfig');

      this._protocolInfo = this._detectProtocol();

      this.log('');
      this.log('+==============================================================+');
      this.log(`${`|          HYBRID PLUG BASE ${getAppVersionPrefixed()}`.padEnd(62)  }|`);
      this.log(`| Model: ${this._protocolInfo?.modelId || '?'} | Mode: ${this._protocolInfo?.protocol || '?'}`);
      this.log('+==============================================================+');

      await this._migrateCapabilities().catch(e => this.log(`[HYBRID-PLUG] [WARN] Migrate: ${e.message}`));
      this._bumpMaxListeners(zclNode);

      // v5.5.63: Initialize Protocol Auto-Optimizer
      try {
        this.protocolOptimizer = new ProtocolAutoOptimizer(this, { verbose: true });
        await this.protocolOptimizer.initialize(zclNode);
        this.protocolOptimizer.on('decision', (mode, stats) => {
          this.log(`[AUTO-OPT] [OK] Decision: ${mode} (Tuya=${stats.protocols.tuya.hits}, ZCL=${stats.protocols.zcl.hits})`);
        });
      } catch (e) {
        this.log(`[HYBRID-PLUG] [WARN] ProtocolOptimizer: ${e.message}`);
      }

      // v5.5.63: Setup BOTH protocols simultaneously - optimizer will decide later
      await Promise.all([
        this._setupTuyaDPMode().catch(() => { }),
        this._setupZCLMode(zclNode).catch(() => { })
      ]);
    } catch (err) {
      initError = err;
      this.error(`[HYBRID-PLUG] [ERR] Init chain error: ${err.message}`);
    }

    // v5.11.182: ALWAYS register on/off listener - absolute minimum for device control
    try {
      if (this.hasCapability('onoff')) {
        this.registerCapabilityListener('onoff', async (value) => {
          if (typeof this.markAppCommand === 'function') {this.markAppCommand(1, value);}
          const r = await this._setOnOff(value);
          // P3595 (#559): measure again ~2 s after an app on/off command (plug_energy_monitor poll, no-op elsewhere)
          try { if (this._p3595Poll) { if (this._zclAuthority && typeof this._zclAuthority.noteOnOff === 'function') { this._zclAuthority.noteOnOff(value); } this._p3595Poll.kick(); } } catch (_e) { /* soft */ }
          return r;
        });
      }
    } catch (e) {
      this.error(`[HYBRID-PLUG] [ERR] onoff listener: ${e.message}`);
    }

    // Power On Behavior capability listener
    try {
      if (this.hasCapability('power_on_behavior')) {
        this.registerCapabilityListener('power_on_behavior', async (value) => {
          await this.setPowerOnBehavior(value);
          await this.setSettings({ power_on_behavior: value === 'previous' ? 'memory' : value }).catch(() => {});
          return true;
        });
      }
    } catch (e) {
      this.error(`[HYBRID-PLUG] [ERR] power_on_behavior listener: ${e.message}`);
    }

    // v5.8.49: ZCL attribute reporting + initial state read (SDK3 best practice)
    await this._setupZCLReporting(zclNode).catch(e =>
      this.log(`[PLUG] [WARN] ZCL reporting: ${e.message}`)
    );
    await this._readInitialPlugState(zclNode).catch(e =>
      this.log(`[PLUG] [WARN] Initial state read: ${e.message}`)
    );

    // v5.9.7: Periodic energy poll fallback for ZCL plugs that don't support configureReporting
    this._startEnergyPoll(zclNode);

    // v5.5.163: Start energy capability watchdog - removes unused energy caps after 15min
    this._startEnergyCapabilityWatchdog();

    // v9.0.418 (P92.126): virtual energy estimation when the hardware
    // exposes NO metering path - on-time × configurable load per gang.
    // NOTE: runs BEFORE the watchdog's 15min verdict would matter; the
    // estimator only activates when no real metering exists, and feeds
    // measure_power/meter_power so the watchdog keeps the caps alive.
    try {
      const hasRealMetering = Object.values(zclNode?.endpoints || {}).some((ep) =>
        ep?.clusters && (ep.clusters.haElectricalMeasurement || ep.clusters.electricalMeasurement
          || ep.clusters.seMetering || ep.clusters.metering
          || ep.clusters[0x0B04] || ep.clusters[0x0702]));
      const mappings = this.dpMappings || {};
      const hasEnergyDp = Object.values(mappings).some((m) => m
        && ['measure_power', 'meter_power', 'measure_voltage', 'measure_current'].includes(m.capability));
      const estimationEnabled = typeof this.getSetting !== 'function'
        || this.getSetting('enable_power_estimation') !== false;
      if (!hasRealMetering && !hasEnergyDp && estimationEnabled && !this.virtualEnergyEstimator) {
        const VirtualEnergyEstimator = require('../managers/VirtualEnergyEstimator');
        this.virtualEnergyEstimator = new VirtualEnergyEstimator(this);
        await this.virtualEnergyEstimator.initialize();
        this.log('[VIRTUAL-ENERGY] [PWR] no hardware metering -> on-time estimation enabled');
      }
    } catch (e) {
      this.log(`[VIRTUAL-ENERGY] [WARN] estimator init: ${e.message}`);
    }

    if (initError) {
      this.log('[HYBRID-PLUG] [WARN] Initialization completed with errors');
    } else {
      this.log('[HYBRID-PLUG] [OK] Initialization complete (TRUE HYBRID mode)');
    }
  }

  /**
   * v5.5.340: MEMORY LEAK PREVENTION - Cleanup lifecycle method
   * Inspired by JohanBendz/com.philips.hue.zigbee PR#679
   */
  async onUninit() {
    this.log('[HYBRID-PLUG] [CLEAN] onUninit() - Cleaning up resources...');

    // v5.9.7: Clear energy poll interval
    if (this._energyPollTimer) {
      this.homey.clearInterval(this._energyPollTimer);
      this._energyPollTimer = null;
      this.log('[CLEANUP] [OK] Cleared energy poll timer');
    }

    // Clear energy watchdog timer
    if (this._energyWatchdogTimer) {
      this.homey.clearTimeout(this._energyWatchdogTimer);
      this._energyWatchdogTimer = null;
      this.log('[CLEANUP] [OK] Cleared energy watchdog timer');
    }

    // Cleanup Protocol Auto-Optimizer
    if (this.protocolOptimizer) {
      this.protocolOptimizer.removeAllListeners?.();
      this.protocolOptimizer = null;
      this.log('[CLEANUP] [OK] Cleaned up Protocol Auto-Optimizer');
    }

    // Clear stored references
    this.zclNode = null;
    this._energyCapReceived = null;

    this.log('[HYBRID-PLUG] [CLEAN] Cleanup complete');
  }

  /**
   * v5.6.0: Applique la configuration dynamique basée sur manufacturerName
   */
  async _applyManufacturerConfig() {
    // v5.5.916: Fixed manufacturer/model retrieval - use settings/store like other drivers
    const settings = this.getSettings?.() || {};
    const store = this.getStore?.() || {};
    const data = this.getData() || {};
    
    const manufacturerName = settings.zb_manufacturer_name || 
                             store.manufacturerName || 
                             data.manufacturerName || 
                             'unknown';
    const productId = settings.zb_model_id || 
                      store.modelId || 
                      data.productId || 
                      'unknown';
    const driverType = this.driver?.id || 'unknown_plug';

    this.log(`[PLUG] [SCAN] Config: ${manufacturerName} / ${productId} (${driverType})`);

    // v5.8.80: Apply registry profile if available
    const profile = this.getDeviceProfile?.() || this._deviceProfile;
    if (profile && profile.dpMappings) {
      this._dynamicDpMappings = { ...this.dpMappings, ...profile.dpMappings };
      this.log(`[PLUG] [LIST] Registry profile: ${profile.id}`);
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
      this.log(`[PLUG] [SYNC] Using dynamic DP mappings: ${Object.keys(config.dpMappings).join(', ')}`);
    }

    this.log(`[PLUG] [CFG] Protocol: ${config.protocol}`);
    this.log(`[PLUG] [AC] Endpoints: ${Object.keys(config.endpoints).join(', ')}`);
    this.log(`[PLUG] [ZB] ZCL Clusters: ${config.zclClusters.join(', ')}`);

    if (config.specialHandling) {
      this.log(`[PLUG] * Special handling: ${config.specialHandling}`);
    }
  }

  /**
   * v5.9.7: Periodic energy poll - fallback for ZCL plugs that don't support configureReporting
   * Reads activePower, rmsVoltage, rmsCurrent every 60s so energy caps stay populated
   */
  _startEnergyPoll(zclNode) {
    const ep = zclNode?.endpoints?.[1];
    const elec = ep?.clusters?.haElectricalMeasurement || ep?.clusters?.electricalMeasurement || ep?.clusters?.[0x0B04];
    // WHY(P3294 #559): the meter is polled too (meter_power stayed empty on TS011F that never report it).
    const meter = ep?.clusters?.seMetering || ep?.clusters?.metering || ep?.clusters?.[0x0702];
    if (!elec?.readAttributes && !meter?.readAttributes) {return;}

    const POLL_INTERVAL = 120 * 1000; // 120 seconds (v5.12.12: increased from 60s to reduce network flooding)
    // WHY(P3691 / diag a721bd7b): unreachable plugs were re-polled every 120 s forever
    // (failures only logged, no skip). Bounded exponential backoff: after consecutive
    // failed polls, skip ticks for 4/8/16 min, capped at 30 min; any successful read
    // resets it. Read-only polling, never replays a command.
    this._energyPollFailures = 0;
    this._energyPollNextAt = 0;
    this._energyPollTimer = this.homey.setInterval(async () => {
      if (this._destroyed) {return;}
      if (Date.now() < (this._energyPollNextAt || 0)) {return;}
      let pollOk = false;
      try {
        if (await this._p3294PollMeter(meter)) {pollOk = true;}
        if (!elec?.readAttributes) {
          this._p3691EnergyPollOutcome(pollOk, POLL_INTERVAL);
          return;
        }
        const attrs = await elec.readAttributes(['activePower', 'rmsVoltage', 'rmsCurrent']).catch((e) => { this._p3294Warn('poll electricalMeasurement', e); return null; });
        if (!attrs) {
          this._p3691EnergyPollOutcome(pollOk, POLL_INTERVAL);
          return;
        }
        pollOk = true;
        const div = this.zclEnergyDivisors;
        if (attrs.activePower !== undefined && this.hasCapability('measure_power')) {
          await this.safeSetCapabilityValue('measure_power', Math.max(0, attrs.activePower / div.power)).catch(() => {});
          this._energyCapReceived = this._energyCapReceived || {};
          this._energyCapReceived['measure_power'] = true;
        }
        if (this._destroyed) {return;}
        if (attrs.rmsVoltage !== undefined && this.hasCapability('measure_voltage')) {
          await this.safeSetCapabilityValue('measure_voltage', attrs.rmsVoltage / div.voltage).catch(() => {});
          this._energyCapReceived = this._energyCapReceived || {};
          this._energyCapReceived['measure_voltage'] = true;
        }
        if (attrs.rmsCurrent !== undefined && this.hasCapability('measure_current')) {
          await this.safeSetCapabilityValue('measure_current', attrs.rmsCurrent / div.current).catch(() => {});
          this._energyCapReceived = this._energyCapReceived || {};
          this._energyCapReceived['measure_current'] = true;
        }
      } catch (e) {
        // P3294: bounded warning (3 per device) instead of a silent swallow; offline plugs do not spam logs.
        this._p3294Warn('poll', e);
      }
      this._p3691EnergyPollOutcome(pollOk, POLL_INTERVAL);
    }, POLL_INTERVAL);
    this.log('[PLUG] [TIME] v5.9.7: Energy poll started (120s interval)');
  }

  /** P3691: record one energy-poll outcome; failures back off exponentially (cap 30 min). */
  _p3691EnergyPollOutcome(ok, pollIntervalMs) {
    if (ok) {
      this._energyPollFailures = 0;
      this._energyPollNextAt = 0;
      return;
    }
    this._energyPollFailures = (this._energyPollFailures || 0) + 1;
    const delay = Math.min(pollIntervalMs * Math.pow(2, this._energyPollFailures), 30 * 60 * 1000);
    this._energyPollNextAt = Date.now() + delay;
  }

  /** P3294: bounded warning - at most 3 lines per device, never throws. */
  _p3294Warn(where, e) {
    this._p3294WarnCount = (this._p3294WarnCount || 0) + 1;
    if (this._p3294WarnCount <= 3) { this.log(`[PLUG] [WARN] P3294 ${where}: ${(e && e.message) || e}${this._p3294WarnCount === 3 ? ' (further warnings muted)' : ''}`); }
  }

  /** P3294: meter_power from the zigbee-clusters attribute `currentSummationDelivered` (uint48). */
  async _p3294PollMeter(meter) {
    if (!meter?.readAttributes || !this.hasCapability('meter_power')) {return false;}
    const m = await meter.readAttributes(['currentSummationDelivered']).catch((e) => { this._p3294Warn('poll metering', e); return null; });
    const rawE = m?.currentSummationDelivered;
    if (rawE === undefined || rawE === null) {return false;}
    const raw = typeof rawE === 'object' ? rawE[0] || 0 : rawE;
    await this.safeSetCapabilityValue('meter_power', raw / this.zclEnergyDivisors.energy).catch(() => {});
    return true;
  }

  /**
   * P3294: true when the interview exposes a ZCL metering path (0x0B04 electricalMeasurement or 0x0702 metering).
   * WHY: on such a node an empty energy capability means "not reported yet", not "no hardware".
   */
  _p3294HasHardwareMetering() {
    const eps = this.zclNode?.endpoints || {};
    return Object.values(eps).some((ep) => {
      const c = ep?.clusters;
      return !!(c && (c.haElectricalMeasurement || c.electricalMeasurement || c.seMetering || c.metering || c[0x0B04] || c[0x0702]));
    });
  }

  /**
   * v5.5.163: Energy capability watchdog
   * Removes measure_power, measure_voltage, measure_current, meter_power
   * if they haven't received any value after 15 minutes
   */
  _startEnergyCapabilityWatchdog() {
    const WATCHDOG_DELAY = 15 * 60 * 1000; // 15 minutes
    const ENERGY_CAPABILITIES = ['measure_power', 'measure_voltage', 'measure_current', 'meter_power'];

    // Track which capabilities received values
    this._energyCapReceived = {};

    this.log('[WATCHDOG] [TIME] Energy capability watchdog started (15 min timeout)');

    this._energyWatchdogTimer = this.homey.setTimeout(async () => {
      if (this._destroyed) {return;}
      this.log('[WATCHDOG] [TIME] Checking energy capabilities after 15 minutes...');

      for (const cap of ENERGY_CAPABILITIES) {
        if (!this.hasCapability(cap)) {continue;}

        const value = this.getCapabilityValue(cap);
        const received = this._energyCapReceived[cap];

        // v5.9.7: Only remove if truly null/undefined - value=0 is VALID (no load)
        // WHY(P3294 #559): a node WITH metering clusters keeps its energy capabilities; removing them
        // after 15 silent minutes left the TS011F plug without power/energy forever.
        if (!received && (value === null || value === undefined) && this._p3294HasHardwareMetering()) {
          this.log(`[WATCHDOG] [OK] Keeping ${cap} (no data yet, node has ZCL metering clusters)`);
        } else if (!received && (value === null || value === undefined)) {
          try {
            await this.removeCapability(cap);
            this.log(`[WATCHDOG] [DEL] Removed unused capability: ${cap} (no data received)`);
          } catch (e) {
            this.log(`[WATCHDOG] [WARN] Could not remove ${cap}: ${e.message}`);
          }
        } else {
          this.log(`[WATCHDOG] [OK] Keeping ${cap} (value=${value}, received=${received})`);
        }
      }
    }, WATCHDOG_DELAY);
  }

  /**
   * v5.5.922: FIXED - Use correct settings keys (zb_model_id, zb_manufacturer_name)
   * Previous version used wrong keys causing TS0601 to be detected as ZCL instead of TUYA_DP
   */
  _detectProtocol() {
    // WHY(P214/P2521f BOTH): delegate to IntelligentProtocolDetect
    try {
      const { applyIntelligentProtocol } = require('../protocol/IntelligentProtocolDetect');
      const info = applyIntelligentProtocol(this, this.zclNode);
      this.log(`[PROTOCOL] ${info.protocol} (${info.reason})`);
      return info;
    } catch (e) {
      this.log?.(`[PROTOCOL] detect fallback: ${e.message}`);
    }
    // legacy fallback continues below
    const settings = this.getSettings?.() || {};
    const store = this.getStore?.() || {};
    const data = this.getData?.() || {};
    
    // v5.5.922: Try multiple sources for model ID
    const modelId = settings.zb_model_id || settings.zb_modelId || 
                    store.modelId || store.productId || 
                    data.modelId || data.productId || '';
    
    // v5.5.922: Try multiple sources for manufacturer name
    const mfr = settings.zb_manufacturer_name || settings.zb_manufacturerName || 
                store.manufacturerName || data.manufacturerName || '';
    
    // TS0601 devices ALWAYS use Tuya DP protocol
    const isTuyaDP = modelId.toUpperCase() === 'TS0601' || modelId.toUpperCase().startsWith('TS0601') || 
                     mfr.toUpperCase().startsWith('_TZE');

    this.log(`[PLUG] [SCAN] Protocol detection: model=${modelId}, mfr=${mfr}, isTuyaDP=${isTuyaDP}`);
    return {
      protocol: isTuyaDP ? 'TUYA_DP' : 'ZCL',
      isTuyaDP,
      modelId,
      mfr
    };
  }

  async _migrateCapabilities() {
    const required = ['onoff'];
    for (const cap of required) {
      if (!this.hasCapability(cap)) {
        await this.addCapability(cap).catch(() => { });
      }
    }
  }

  _bumpMaxListeners(zclNode) {
    try {
      const max = this.maxListeners;
      if (!zclNode?.endpoints) {return;}

      // v5.5.57: Log Green Power analysis and filter usable endpoints
      greenPower.logEndpointAnalysis(zclNode, this.log.bind(this));
      const usableEndpoints = greenPower.getUsableEndpoints(zclNode);

      for (const { endpoint } of usableEndpoints) {
        if (typeof endpoint.setMaxListeners === 'function') {
          endpoint.setMaxListeners(max);
        }
        for (const cluster of Object.values(endpoint?.clusters || {})) {
          if (typeof cluster?.setMaxListeners === 'function') {
            cluster.setMaxListeners(max);
          }
        }
      }
    } catch (e) { this.log('[MAX-LISTENERS] Failed to bump:', e.message); }
  }

  /**
   * v5.5.49: MULTI-FALLBACK Tuya DP mode
   */
  async _setupTuyaDPMode() {
    this.log('[TUYA] ====================================================');
    this.log('[TUYA] Setting up MULTI-FALLBACK Tuya DP mode for plug...');
    this.log('[TUYA] ====================================================');

    const endpoint = this.zclNode?.endpoints?.[1];
    if (!endpoint) {
      this.log('[TUYA] [WARN] No endpoint 1');
      return;
    }

    // Track which methods succeeded
    this._tuyaListeners = {
      boundCluster: false,
      clusterEvents: false,
      rawFrames: false,
      legacyManager: false,
    };

    // =======================================================================
    // PRIORITY 1: BoundCluster (Athom SDK pattern)
    // =======================================================================
    try {
      await this._setupTuyaBoundCluster(endpoint);
    } catch (e) {
      this.log('[TUYA-P1] BoundCluster failed:', e.message);
    }

    // =======================================================================
    // PRIORITY 2: Cluster event listeners (Community pattern)
    // =======================================================================
    try {
      await this._setupTuyaClusterEvents(endpoint);
    } catch (e) {
      this.log('[TUYA-P2] Cluster events failed:', e.message);
    }

    // =======================================================================
    // PRIORITY 3: Raw frame listener
    // =======================================================================
    try {
      this._setupRawFrameListener(endpoint);
    } catch (e) {
      this.log('[TUYA-P3] Raw frames failed:', e.message);
    }

    // =======================================================================
    // PRIORITY 4: Legacy TuyaEF00Manager
    // =======================================================================
    if (this.tuyaEF00Manager) {
      this.tuyaEF00Manager.on('dpReport', ({ dpId, value }) => {
        this.log(`[TUYA-P4] [IN] DP${dpId} = ${value}`);
        this._handleDP(dpId, value);
      });
      this._tuyaListeners.legacyManager = true;
      this.log('[TUYA-P4] [OK] TuyaEF00Manager listener registered');
    }

    // Log summary
    this.log('[TUYA] ====================================================');
    this.log('[TUYA] FALLBACK STATUS:');
    this.log(`[TUYA]   P1 BoundCluster:   ${this._tuyaListeners.boundCluster ? '[OK]' : '[ERR]'}`);
    this.log(`[TUYA]   P2 ClusterEvents:  ${this._tuyaListeners.clusterEvents ? '[OK]' : '[ERR]'}`);
    this.log(`[TUYA]   P3 RawFrames:      ${this._tuyaListeners.rawFrames ? '[OK]' : '[ERR]'}`);
    this.log(`[TUYA]   P4 LegacyManager:  ${this._tuyaListeners.legacyManager ? '[OK]' : '[ERR]'}`);
    this.log('[TUYA] ====================================================');
  }

  /**
   * P1: Setup TuyaBoundCluster (Athom SDK pattern)
   */
  async _setupTuyaBoundCluster(endpoint) {
    this.log('[TUYA-P1] Setting up BoundCluster...');

    const device = this;

    class TuyaPlugBoundCluster extends BoundCluster {
      response(payload) {
        device.log('[TUYA-BOUND] [IN] response');
        device._processTuyaPayload(payload);
      }
      reporting(payload) {
        device.log('[TUYA-BOUND] [IN] reporting');
        device._processTuyaPayload(payload);
      }
      dataReport(payload) {
        device.log('[TUYA-BOUND] [IN] dataReport');
        device._processTuyaPayload(payload);
      }
    }

    const clusterNames = ['tuya', 'tuyaSpecific', 'manuSpecificTuya', 61184, 0xEF00];

    for (const name of clusterNames) {
      try {
        endpoint.bind(name, new TuyaPlugBoundCluster());
        this.log(`[TUYA-P1] [OK] BoundCluster bound: ${name}`);
        this._tuyaListeners.boundCluster = true;
        return;
      } catch (e) { /* try next */ }
    }
    this.log('[TUYA-P1] [WARN] Could not bind BoundCluster');
  }

  /**
   * P2: Setup cluster event listeners
   */
  async _setupTuyaClusterEvents(endpoint) {
    this.log('[TUYA-P2] Setting up cluster events...');

    const tuyaCluster = endpoint.clusters?.tuya
      || endpoint.clusters?.tuyaSpecific
      || endpoint.clusters?.[61184]
      || endpoint.clusters?.[0xEF00];

    if (!tuyaCluster || typeof tuyaCluster.on !== 'function') {
      this.log('[TUYA-P2] Tuya cluster not found or no .on()');
      return;
    }

    const events = ['response', 'reporting', 'dataReport', 'dp'];
    for (const eventName of events) {
      tuyaCluster.on(eventName, (data, ...args) => {
        this.log(`[TUYA-P2] [IN] ${eventName} event`);
        if (eventName === 'dp' && args.length >= 1) {
          this._handleDP(data, args[0]);
        } else {
          this._processTuyaPayload(data);
        }
      });
    }
    this.log('[TUYA-P2] [OK] Event listeners registered');
    this._tuyaListeners.clusterEvents = true;
  }

  /**
   * P3: Setup raw frame listener
   */
  _setupRawFrameListener(endpoint) {
    this.log('[TUYA-P3] Setting up raw frame listener...');

    if (typeof endpoint.on !== 'function') {return;}

    endpoint.on('frame', (frame) => {
      if (frame.cluster === 0xEF00 || frame.cluster === 61184) {
        this.log('[TUYA-P3] [IN] Raw frame received');
        if (frame.data && frame.data.length > 2) {
          this._parseTuyaRawFrame(frame.data);
        }
      }
    });
    this.log('[TUYA-P3] [OK] Raw frame listener registered');
    this._tuyaListeners.rawFrames = true;
  }

  /**
   * Process Tuya payload from BoundCluster or events
   */
  _processTuyaPayload(data) {
    if (!data) {return;}
    if (data.dpValues && Buffer.isBuffer(data.dpValues)) {
      this._parseTuyaRawFrame(Buffer.concat([Buffer.alloc(2), data.dpValues]));
    } else if (data.dp !== undefined) {
      this._handleDP(data.dp, data.value ?? data.data);
    }
  }

  /**
   * v5.5.84: Parse raw Tuya frame with multi-format support
   * Uses TuyaUnifiedParser for intelligent parsing
   */
  _parseTuyaRawFrame(buffer) {
    try {
      // Use universal multi-format parser
      const results = parseTuyaFrame(buffer, this.log.bind(this));

      for (const { dpId, value } of results) {
        // v5.5.63: Register hit with optimizer
        if (this.protocolOptimizer) {
          this.protocolOptimizer.registerHit('tuya', dpId, value);
        }
        if (!this.protocolOptimizer || this.protocolOptimizer.isActive('tuya')) {
          this._handleDP(dpId, value);
        }
      }
    } catch (e) {
      this.log('[TUYA-RAW] Parse error:', e.message);
    }
  }

  async _setupZCLMode(zclNode) {
    this.log('[ZCL] Setting up ZCL mode for plug...');

    const endpoint = zclNode?.endpoints?.[1];
    const onOffCluster = endpoint?.clusters?.onOff || endpoint?.clusters?.genOnOff;

    if (onOffCluster && this.hasCapability('onoff')) {
      onOffCluster.on('attr.onOff', async (value) => {
        // v5.5.63: Register hit with optimizer
        if (this.protocolOptimizer) {
          this.protocolOptimizer.registerHit('zcl', 'onOff', value);
        }
        if (!this.protocolOptimizer || this.protocolOptimizer.isActive('zcl')) {
          this.log(`[ZCL] onoff = ${value}`);
          await this.safeSetCapabilityValue('onoff', value).catch(() => { });
        }
      });

      // Read initial state
      onOffCluster.readAttributes(['onOff']).then(async data => {
        if (data?.onOff != null) {
          await this.safeSetCapabilityValue('onoff', data.onOff).catch(() => { });
        }
      }).catch(() => { });
    }

    // Energy monitoring clusters
    // WHY(P3090 #559): zigbee-clusters registers these as `metering` /
    // `electricalMeasurement`; the old Z2M-style names alone never matched, so
    // TS011F energy reports were left unparsed. Keep the old names as fallback.
    const meteringCluster = endpoint?.clusters?.seMetering || endpoint?.clusters?.metering;
    const electricalCluster = endpoint?.clusters?.haElectricalMeasurement || endpoint?.clusters?.electricalMeasurement;

    if (meteringCluster) {
      meteringCluster.on('attr.instantaneousDemand', async (value) => {
        this.log(`[ZCL] power = ${value}W`);
        await this.safeSetCapabilityValue('measure_power', parseFloat(value)).catch(() => { });
      });
    }

    if (electricalCluster) {
      electricalCluster.on('attr.activePower', async (value) => {
        // v5.11.17: Use configurable divisor (default 10 = deciWatts -> Watts)
        const watts = value / this.zclEnergyDivisors.power;
        if (watts >= 0 && watts <= 50000) {
          await this.safeSetCapabilityValue('measure_power', parseFloat(watts)).catch(() => { });
        }
      });
      electricalCluster.on('attr.rmsVoltage', async (value) => {
        // v5.11.99: FIX #137 - use configurable divisor like activePower/rmsCurrent
        const volts = value / this.zclEnergyDivisors.voltage;
        if (volts >= 50 && volts <= 300) {
          await this.safeSetCapabilityValue('measure_voltage', parseFloat(volts)).catch(() => { });
        }
      });
      electricalCluster.on('attr.rmsCurrent', async (value) => {
        // v5.11.17: Use configurable divisor (default 1000 = milliAmps -> Amps)
        const amps = value / this.zclEnergyDivisors.current;
        if (amps >= 0 && amps <= 100) {
          await this.safeSetCapabilityValue('measure_current', parseFloat(amps)).catch(() => { });
        }
      });
    }

    // v5.12.25: Added missing Metering cluster energy listener
    if (meteringCluster && this.hasCapability('meter_power')) {
      const energyHandler = async (value) => {
        const raw = typeof value === 'object' ? value[0] || 0 : value;
        const kWh = raw / this.zclEnergyDivisors.energy;
        this.log(`[ZCL] energy = ${kWh}kWh (raw=${raw})`);
        await this.safeSetCapabilityValue('meter_power', parseFloat(kWh)).catch(() => { });
      };
      
      meteringCluster.on('attr.currentSummDelivered', energyHandler);
      meteringCluster.on('attr.currentSummationDelivered', energyHandler);
    }

    // v5.5.84: Universal ZCL listeners for maximum coverage
    // v5.11.99: FIX #137 - skip electricalMeasurement/metering in universal handler
    // becausePlugBase already has dedicated listeners with configurable
    // zclEnergyDivisors. The universal handler has hardcoded /10 that overwrites
    // device-specific divisors (e.g. _TZ3210_w0qqde0g needs divisor 1, not 10).
    try {
      setupUniversalZCLListeners(this, zclNode, {
        electricalMeasurement: { attributeReport: () => {} },
        haElectricalMeasurement: { attributeReport: () => {} },
        seMetering: { attributeReport: () => {} },
        metering: { attributeReport: () => {} },
      });
    } catch (e) {
      this.log('[ZCL-UNIVERSAL] [WARN] Warning:', e.message);
    }
  }

  _handleDP(dpId, rawValue) {
    const mapping = this.dpMappings[dpId];
    if (!mapping) {
      // v5.8.5: PERMISSIVE MODE - Log and attempt auto-inference for unknown DPs
      this._handleUnknownDP(dpId, rawValue);
      return;
    }

    if (typeof rawValue === 'string' && /^hex:[0-9a-f]+$/i.test(rawValue.trim())) {
      try { rawValue = Buffer.from(rawValue.trim().slice(4), 'hex'); } catch (_e) { /* keep string */ }
    }
    let value = typeof rawValue === 'number' ? rawValue :
      Buffer.isBuffer(rawValue) ? rawValue.readIntBE(0, rawValue.length) : rawValue;

    // Energy counters: uint32 >= 2^31 must not go negative (signed int32 decode)
    value = require('../tuya/TuyaUnsignedValue').counterSafeRaw(mapping.capability, value);
    // v9.1: SmartDivisorManager auto-detection (replaces hardcoded divisor)
    if (mapping.smartDivisor === true) {
      const { smartParse } = require('../managers/SmartDivisorManager');
      value = smartParse(value, dpId, {
        manufacturerName: this.getSetting('zb_manufacturer_name') || '',
        capability: mapping.capability,
        deviceId: this.getData()?.id || '',
      });
    } else if (mapping.divisor) {value = value / mapping.divisor;}
    if (mapping.transform) {
      const _xf = typeof mapping.transform === 'object' && typeof mapping.transform.fromDevice === 'function'
        ? mapping.transform.fromDevice : mapping.transform;
      value = _xf(value);
    }

    // v5.6.1: Apply manufacturer-specific energy scaling
    value = this._applyEnergyScaling(mapping.capability, value);

    // v5.6.2: Use intelligent validator for auto-correction
    if (this._valueValidator && mapping.capability) {
      const validation = this._valueValidator.validate(value, mapping.capability);

      if (!validation.isValid) {
        this.log(`[VALIDATOR] [ERR] ${mapping.capability}: ${validation.message}`);
        return; // Reject invalid value
      }

      if (validation.correction) {
        this.log(`[VALIDATOR] [FIX] ${mapping.capability}: ${validation.message}`);
        value = validation.correctedValue;
      }
    }

    // v5.5.107: Fallback sanity checks (if validator not available)
    if (value === null || value === undefined) {return;}

    if (!applyMappedDpSideEffects(this, mapping, dpId, value, this.log.bind(this))) {
      return;
    }

    this.log(`[DP] DP${dpId} -> ${mapping.capability} = ${value}`);

    // v5.5.118: Use safe setter with dynamic capability addition
    this.safeSetCapabilityValue(mapping.capability, value);
  }

  _handleUnknownDP(dpId, rawValue) {
    const v = typeof rawValue === 'number' ? rawValue :
      Buffer.isBuffer(rawValue) ? rawValue.readIntBE(0, rawValue.length) : rawValue;
    this.log(`[DP-PERMISSIVE] ? DP${dpId} = ${v} (${typeof v})`);
    if (typeof v !== 'number' || v <= 1) {return;}
    if (v > 100 && v < 300000 && [101,105,112].includes(dpId))
      {this.safeSetCapabilityValue('measure_power', v / 10);}
    else if (v > 1000 && v < 2800000 && [102,106,113].includes(dpId))
      {this.safeSetCapabilityValue('measure_voltage', v / 10);}
    else if (v > 0 && v < 200000 && [103,107,114].includes(dpId))
      {this.safeSetCapabilityValue('measure_current', v / 1000);}
  }

  /**
   * v5.6.1: Apply manufacturer-specific energy scaling
   * Handles brands like Lidl Silvercrest that report Wh instead of kWh
   */
  _applyEnergyScaling(capability, value) {
    const config = this._manufacturerConfig;
    if (!config?.energyScaling) {return value;}

    const scaling = config.energyScaling;

    // Apply energy multiplier (e.g., 0.001 for Wh->kWh conversion)
    if (capability === 'meter_power' && scaling.energy_multiplier !== 1) {
      const scaled = value * scaling.energy_multiplier;
      this.log(`[SCALING] meter_power: ${value} × ${scaling.energy_multiplier} = ${scaled} kWh`);
      return scaled;
    }

    return value;
  }

  /**
   * v5.5.118: Capabilities that can be dynamically added for plugs
   */
  static get DYNAMIC_CAPABILITIES() {
    return [
      'onoff', 'measure_power', 'measure_voltage', 'measure_current',
      'meter_power', 'measure_temperature', 'measure_humidity'
    ];
  }

  /**
   * safeSetCapabilityValue override to include energy capability watchdog marking
   * v5.13.6: Integrated with TuyaZigbeeDevice hardening
   */
  async safeSetCapabilityValue(capability, value) {
    // v5.5.163: Mark energy capability as received for watchdog
    const isEnergy = ['measure_power', 'measure_voltage', 'measure_current', 'meter_power'].includes(capability);
    if (this._energyCapReceived && isEnergy) {
      this._energyCapReceived[capability] = true;
    }
    // WHY(P3294 #559): a capability removed by an older watchdog comes back with the first real value,
    // only on nodes that really have ZCL metering clusters (additive, no re-pair).
    if (isEnergy && !this.hasCapability(capability) && this._p3294HasHardwareMetering()) {
      try {
        await this.addCapability(capability);
        this.log(`[PLUG] P3294 restored ${capability} (real ZCL metering value)`);
      } catch (e) { this._p3294Warn(`restore ${capability}`, e); }
    }

    return super.safeSetCapabilityValue(capability, value);
  }

  _p3090ZclOnlyOnOff() {
    const eps = this.zclNode?.endpoints || {};
    let hasOnOff = false;
    for (const ep of Object.values(eps)) {
      const c = ep?.clusters || {};
      if (c.tuya || c.manuSpecificTuya || c[0xEF00] || c['61184'] || c.ef00) {return false;}
      if (c.onOff || c.genOnOff) {hasOnOff = true;}
    }
    const pid = String(this.getSetting?.('zb_model_id') || this.getData?.()?.productId || '').toUpperCase();
    return hasOnOff && pid !== 'TS0601';
  }

  async _setOnOff(value) {
    this.log(`[PLUG] Setting onoff = ${value}`);

    // WHY(P3090 #559): a node whose interview has a ZCL OnOff cluster but no
    // 0xEF00 cluster (e.g. TS011F plugs) cannot act on DP1; drive it over ZCL.
    if (this._isPureTuyaDP && this.tuyaEF00Manager && !this._p3090ZclOnlyOnOff()) {
      await this.tuyaEF00Manager.sendDP(1, value ? 1 : 0, 'bool');
    } else {
      const endpoint = this.zclNode?.endpoints?.[1];
      const cluster = endpoint?.clusters?.onOff || endpoint?.clusters?.genOnOff;
      if (cluster) {
        try {
          await (value ? cluster.setOn() : cluster.setOff());
        } catch (err) {
          if (!this.tuyaEF00Manager) {throw err;}
          this.log(`[PLUG] ZCL onoff failed (${err.message}), falling back to Tuya DP1`);
          await this.tuyaEF00Manager.sendDP(1, value ? 1 : 0, 'bool');
        }
      } else if (this.tuyaEF00Manager) {
        await this.tuyaEF00Manager.sendDP(1, value ? 1 : 0, 'bool');
      } else {
        const message = '[PLUG] No on/off control path available (missing ZCL OnOff cluster and Tuya DP manager)';
        this.error(message);
        throw new Error(message);
      }
    }
  }

  // v5.8.49 / P3612 (#559): Configure ZCL attribute reporting for plug onOff + power metering.
  // Scales minChange by zclEnergyDivisors (direct-unit plugs like _TZ3210_w0qqde0g use div 1, not 10)
  // and reports real configureReporting failures instead of unconditionally logging [OK].
  async _setupZCLReporting(zclNode) {
    const ep = zclNode?.endpoints?.[1];
    if (!ep?.clusters) { return { configured: [], failed: [] }; }
    const configured = [];
    const failed = [];

    const onOff = ep.clusters.onOff || ep.clusters.genOnOff;
    if (onOff?.configureReporting) {
      try {
        await onOff.configureReporting({ onOff: REPORTING.onoff });
        configured.push('onOff');
      } catch (e) {
        failed.push('onOff');
        this.log(`[PLUG] [WARN] ZCL reporting onOff failed: ${e && e.message ? e.message : e}`);
      }
    }

    const elec = ep.clusters.haElectricalMeasurement || ep.clusters.electricalMeasurement || ep.clusters[0x0B04];
    const meter = ep.clusters.seMetering || ep.clusters.metering || ep.clusters[0x0702];
    // WHY(P3294 #559 / Z2M TS011F configure): bind electricalMeasurement + metering so reports reach Homey.
    for (const [name, c] of [['electricalMeasurement', elec], ['metering', meter]]) {
      if (c?.bind) { await c.bind().catch((e) => this._p3294Warn(`bind ${name}`, e)); }
    }

    if (elec?.configureReporting) {
      const div = this.zclEnergyDivisors || {};
      const divPower = Number(div.power) > 0 ? Number(div.power) : 10;
      const divVolt = Number(div.voltage) > 0 ? Number(div.voltage) : 10;
      const divCurr = Number(div.current) > 0 ? Number(div.current) : 1000;

      const minInterval = this.getSetting?.('report_min_power') ?? REPORTING.power.minInterval;
      const maxInterval = this.getSetting?.('report_max_power') ?? REPORTING.power.maxInterval;
      const cfgPowerChange = this.getSetting?.('report_change_power');
      const hasCfgPowerChange = cfgPowerChange !== undefined && cfgPowerChange !== null && cfgPowerChange !== '' && Number.isFinite(Number(cfgPowerChange)) && Number(cfgPowerChange) > 0;
      // REPORTING.power.minChange (10) assumes deciWatts (div 10 = 1 W); scale proportionally for direct-unit plugs (div 1 -> 1 W).
      const minChange = hasCfgPowerChange
        ? Math.max(1, Math.round(Number(cfgPowerChange) * divPower))
        : Math.max(1, Math.round(REPORTING.power.minChange * (divPower / 10)));
      const voltMinChange = Math.max(1, Math.round(REPORTING.voltage.minChange * (divVolt / 10)));
      const currMinChange = Math.max(1, Math.round(REPORTING.current.minChange * (divCurr / 1000)));

      try {
        await elec.configureReporting({
          activePower: { minInterval, maxInterval, minChange },
          rmsVoltage: { ...REPORTING.voltage, minChange: voltMinChange },
          rmsCurrent: { ...REPORTING.current, minChange: currMinChange },
        });
        configured.push('electricalMeasurement');
      } catch (e) {
        failed.push('electricalMeasurement');
        this.log(`[PLUG] [WARN] ZCL reporting electricalMeasurement failed: ${e && e.message ? e.message : e}`);
      }
    }

    if (meter?.configureReporting) {
      try {
        await meter.configureReporting({ currentSummationDelivered: REPORTING.energy });
        configured.push('metering');
      } catch (e) {
        failed.push('metering');
        this.log(`[PLUG] [WARN] ZCL reporting metering failed: ${e && e.message ? e.message : e}`);
      }
    }

    if (failed.length === 0 && configured.length > 0) {
      this.log(`[PLUG] [OK] ZCL reporting configured (${configured.join(', ')})`);
    } else if (configured.length > 0) {
      this.log(`[PLUG] [WARN] ZCL reporting partial: ok=[${configured.join(', ')}] failed=[${failed.join(', ')}]`);
    } else if (failed.length > 0) {
      this.log(`[PLUG] [WARN] ZCL reporting failed for all clusters: [${failed.join(', ')}]`);
    } else {
      this.log('[PLUG] [WARN] ZCL reporting skipped (no reportable clusters)');
    }
    return { configured, failed };
  }

  // v5.8.49: Read initial plug state from ZCL clusters on startup
  async _readInitialPlugState(zclNode) {
    const ep = zclNode?.endpoints?.[1];
    if (!ep?.clusters) {return;}
    const onOff = ep.clusters.onOff || ep.clusters.genOnOff;
    if (onOff?.readAttributes && this.hasCapability('onoff')) {
      const a = await onOff.readAttributes(['onOff']).catch(() => null);
      if (a?.onOff !== undefined) {await this.safeSetCapabilityValue('onoff', a.onOff).catch(() => {});}
    }
    // v5.8.91: Read initial energy values for ZCL plugs (GH#110)
    const elec = ep.clusters.haElectricalMeasurement || ep.clusters.electricalMeasurement || ep.clusters[0x0B04];
    if (elec?.readAttributes) {
      const attrs = await elec.readAttributes(['activePower', 'rmsVoltage', 'rmsCurrent']).catch(() => null);
      if (attrs) {
        const div = this.zclEnergyDivisors;
        if (attrs.activePower !== undefined && this.hasCapability('measure_power'))
          {await this.safeSetCapabilityValue('measure_power', Math.max(0, attrs.activePower / div.power)).catch(() => {});}
        if (attrs.rmsVoltage !== undefined && this.hasCapability('measure_voltage'))
          {await this.safeSetCapabilityValue('measure_voltage', attrs.rmsVoltage / div.voltage).catch(() => {});}
        if (attrs.rmsCurrent !== undefined && this.hasCapability('measure_current'))
          {await this.safeSetCapabilityValue('measure_current', attrs.rmsCurrent / div.current).catch(() => {});}
      }
    }

    // v5.12.25: Read initial energy (meter_power)
    const meter = ep.clusters.seMetering || ep.clusters.metering || ep.clusters[0x0702];
    if (meter?.readAttributes && this.hasCapability('meter_power')) {
      const div = this.zclEnergyDivisors;
      // WHY(P3294 #559): `currentSummDelivered` is not a zigbee-clusters name; asking for it made the whole read throw.
      const mAttrs = await meter.readAttributes(['currentSummationDelivered']).catch((e) => { this._p3294Warn('read metering', e); return null; });
      if (mAttrs) {
        const rawE = mAttrs.currentSummationDelivered;
        if (rawE !== undefined) {
          const raw = typeof rawE === 'object' ? rawE[0] || 0 : rawE;
          await this.safeSetCapabilityValue('meter_power', raw / div.energy).catch(() => {});
        }
      }
    }
  }

  async registerCapability(capabilityId, clusterId, opts) {
    // v5.5.63: Check if ZCL is active
    if (this.protocolOptimizer && !this.protocolOptimizer.isActive('zcl')) {return;}
    return super.registerCapability(capabilityId, clusterId, opts);
  }

  /**
   * v5.5.929: Handle settings changes for LED indicator and power-on behavior
   */
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    // Call parent onSettings first (handles power_source, battery_type, optimization_mode)
    await super.onSettings({ oldSettings, newSettings, changedKeys });

    for (const key of changedKeys) {
      try {
        switch (key) {
        case 'indicator_mode':
          await this.setIndicatorMode(newSettings[key]);
          break;
        case 'power_on_behavior':
          await this.setPowerOnBehavior(newSettings[key]);
          break;
        }
      } catch (e) {
        this.error(`[SETTINGS] Failed to apply ${key}:`, e.message);
      }
    }
  }

  /**
   * v5.5.929: Set LED indicator mode via DP26/27
   * @param {string} mode - 'off', 'relay', 'inverted', 'always_on'
   */
  async setIndicatorMode(mode) {
    const modeMap = { off: 0, relay: 1, inverted: 2, always_on: 3 };
    const dpValue = modeMap[mode] ?? 1;
    
    this.log(`[PLUG] [HINT] Setting LED indicator: ${mode} (DP26=${dpValue})`);
    
    if (this.tuyaEF00Manager) {
      await this.tuyaEF00Manager.sendDP(26, dpValue, 'enum');
    } else {
      // Try direct cluster access
      const endpoint = this.zclNode?.endpoints?.[1];
      const tuyaCluster = endpoint?.clusters?.tuya || endpoint?.clusters?.[0xEF00];
      if (tuyaCluster?.datapoint) {
        await tuyaCluster.datapoint({ dp: 26, datatype: 4, data: Buffer.from([dpValue]) });
      }
    }
    return true;
  }

  /**
   * v5.5.929: Set power-on behavior via DP14/121
   * @param {string} behavior - 'off', 'on', 'memory'
   */
  async setPowerOnBehavior(behavior) {
    const behaviorMap = { off: 0, on: 1, memory: 2, previous: 2 };
    const dpValue = behaviorMap[behavior] ?? 2;

    this.log(`[PLUG] [PWR] Setting power-on behavior: ${behavior} (DP14=${dpValue})`);

    if (this.tuyaEF00Manager) {
      await this.tuyaEF00Manager.sendDP(14, dpValue, 'enum');
    } else {
      const endpoint = this.zclNode?.endpoints?.[1];
      const tuyaCluster = endpoint?.clusters?.tuya || endpoint?.clusters?.[0xEF00];
      if (tuyaCluster?.datapoint) {
        await tuyaCluster.datapoint({ dp: 14, datatype: 4, data: Buffer.from([dpValue]) });
      }
    }
    // Sync to capability if present
    if (this.hasCapability('power_on_behavior')) {
      const capVal = { off: 'off', on: 'on', memory: 'previous' }[behavior] ?? 'previous';
      await this.safeSetCapabilityValue('power_on_behavior', capVal).catch(() => {});
    }
    return true;
  }

  async onDeleted() {
    this._destroyed = true;
    // v5.5.63: Cleanup optimizer
    if (this.protocolOptimizer) {
      this.protocolOptimizer.destroy();
      this.protocolOptimizer = null;
    }
    // v5.9.7: Cleanup energy poll timer
    if (this._energyPollTimer) {
      this.homey.clearInterval(this._energyPollTimer);
      this._energyPollTimer = null;
    }
    // v5.5.163: Cleanup watchdog timer
    if (this._energyWatchdogTimer) {
      this.homey.clearTimeout(this._energyWatchdogTimer);
      this._energyWatchdogTimer = null;
    }
    // v9.0.418 (P92.126): Cleanup virtual energy estimator
    if (this.virtualEnergyEstimator && typeof this.virtualEnergyEstimator.destroy === 'function') {
      try { this.virtualEnergyEstimator.destroy(); } catch (_e) { /* no-op */ }
      this.virtualEnergyEstimator = null;
    }
    if (super.onDeleted) { await super.onDeleted(); }
  }
}

UnifiedPlugBase.UnifiedPlugBase = UnifiedPlugBase;
module.exports = UnifiedPlugBase;

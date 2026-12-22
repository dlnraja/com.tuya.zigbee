'use strict';

// RawClusterFallback v5.12.0
// Fixes: bind before listen, configureReporting, readAttributes, proper skip
const { logUnknownClusterAttr } = require('../utils/UnknownDPLogger');
const { containsCI } = require('../utils/CaseInsensitiveMatcher');
const { isSleepyBattery } = require('../zigbee/sleepyBattery'); // P3668

const ZCL_AUTO_MAP = {
  'msTemperatureMeasurement.measuredValue': { cap: 'measure_temperature', div: 100 },
  'temperatureMeasurement.measuredValue': { cap: 'measure_temperature', div: 100 },
  'msRelativeHumidity.measuredValue': { cap: 'measure_humidity', div: 100 },
  'relativeHumidity.measuredValue': { cap: 'measure_humidity', div: 100 },
  'msPressureMeasurement.measuredValue': { cap: 'measure_pressure', div: 1 },
  'msIlluminanceMeasurement.measuredValue': { cap: 'measure_luminance', fn: 'lux' },
  'msOccupancySensing.occupancy': { cap: 'alarm_motion', fn: 'bool' },
  'occupancySensing.occupancy': { cap: 'alarm_motion', fn: 'bool' },
  'seMetering.instantaneousDemand': { cap: 'measure_power', div: 1 },
  'seMetering.currentSummDelivered': { cap: 'meter_power', div: 1000 },
  'haElectricalMeasurement.activePower': { cap: 'measure_power', div: 10 },
  'haElectricalMeasurement.rmsVoltage': { cap: 'measure_voltage', div: 10 },
  'haElectricalMeasurement.rmsCurrent': { cap: 'measure_current', div: 1000 },
  'genPowerCfg.batteryPercentageRemaining': { cap: 'measure_battery', div: 2 },
  'genPowerCfg.batteryVoltage': { cap: 'measure_battery', fn: 'voltage' },
  'hvacThermostat.localTemperature': { cap: 'measure_temperature', div: 100 },
  'hvacThermostat.occupiedHeatingSetpoint': { cap: 'target_temperature', div: 100 },
  'closuresWindowCovering.currentPositionLiftPercentage': { cap: 'windowcoverings_set', div: 100 },
  'closuresDoorLock.lockState': { cap: 'locked', fn: 'doorlock' },
  'genOnOff.onOff': { cap: 'onoff', fn: 'bool' },
  'genLevelCtrl.currentLevel': { cap: 'dim', div: 254 },
  'lightingColorCtrl.colorTemperatureMireds': { cap: 'light_temperature', fn: 'mireds' },
  'ssIasZone.zoneStatus': { cap: 'alarm_contact', fn: 'ias_zone' },
  // WHY(P2540): complementary ZCL air-quality alternates (ZHA/Z2M 0x040d / VOC / HCHO / PM2.5)
  'msCO2.measuredValue': { cap: 'measure_co2', div: 1 },
  'carbonDioxideMeasurement.measuredValue': { cap: 'measure_co2', div: 1 },
  'msCarbonDioxide.measuredValue': { cap: 'measure_co2', div: 1 },
  'pm25Measurement.measuredValue': { cap: 'measure_pm25', div: 1 },
  'msFineParticle.measuredValue': { cap: 'measure_pm25', div: 1 },
  'formaldehydeMeasurement.measuredValue': { cap: 'measure_formaldehyde', div: 100 },
  'msFormaldehyde.measuredValue': { cap: 'measure_formaldehyde', div: 100 },
  'vocMeasurement.measuredValue': { cap: 'measure_voc', div: 1 },
  'msVOC.measuredValue': { cap: 'measure_voc', div: 1 },
  'msVoc.measuredValue': { cap: 'measure_voc', div: 1 },
};

const SKIP_CLUSTERS = new Set([
  'genBasic', 'genIdentify', 'genGroups', 'genScenes', 'genTime',
  'genOta', 'genPollCtrl', 'greenPower', 'touchlink'
]);

const CLUSTER_ATTRS = {
  'msTemperatureMeasurement': ['measuredValue'],
  'temperatureMeasurement': ['measuredValue'],
  'msRelativeHumidity': ['measuredValue'],
  'relativeHumidity': ['measuredValue'],
  'msIlluminanceMeasurement': ['measuredValue'],
  'msPressureMeasurement': ['measuredValue'],
  'msOccupancySensing': ['occupancy'],
  'occupancySensing': ['occupancy'],
  'seMetering': ['instantaneousDemand', 'currentSummDelivered'],
  'haElectricalMeasurement': ['activePower', 'rmsVoltage', 'rmsCurrent'],
  'genPowerCfg': ['batteryPercentageRemaining', 'batteryVoltage'],
  'hvacThermostat': ['localTemperature', 'occupiedHeatingSetpoint'],
  'closuresWindowCovering': ['currentPositionLiftPercentage'],
  'closuresDoorLock': ['lockState'],
  'genOnOff': ['onOff'],
  'genLevelCtrl': ['currentLevel'],
  'lightingColorCtrl': ['colorTemperatureMireds'],
  'ssIasZone': ['zoneStatus'],
  // P2540 - listen+report for AQ ZCL alternates (was map-only -> never read)
  'msCO2': ['measuredValue'],
  'carbonDioxideMeasurement': ['measuredValue'],
  'msCarbonDioxide': ['measuredValue'],
  'pm25Measurement': ['measuredValue'],
  'msFineParticle': ['measuredValue'],
  'formaldehydeMeasurement': ['measuredValue'],
  'msFormaldehyde': ['measuredValue'],
  'vocMeasurement': ['measuredValue'],
  'msVOC': ['measuredValue'],
  'msVoc': ['measuredValue'],
};

class RawClusterFallback {
  constructor(device) {
    this.device = device;
    this.handled = new Set();
    this.discovered = [];
    this.timer = null;
    this._quirkExotic = null;
    this.device.log('[RAW-FALLBACK] Initialized (v5.12.1 - quirk-table aware)');
  }

  _loadExoticClusterHints() {
    if (this._quirkExotic) {return this._quirkExotic;}
    try {
      const { loadProtocolQuirkTable } = require('../io/HomeyCompensationLayer');
      const table = loadProtocolQuirkTable();
      this._quirkExotic = table?.exoticClusters || {};
    } catch (_e) {
      this._quirkExotic = {};
    }
    return this._quirkExotic;
  }

  async initialize(zclNode) {
    if (!zclNode || !zclNode.endpoints) {return;}

    // Soft: ask compensation layer to alias interview-miss keys first
    try {
      const hcl = this.device.homeyCompensation;
      if (hcl && typeof hcl.compensateInterviewMiss === 'function') {
        hcl.compensateInterviewMiss(zclNode);
      }
    } catch (_e) { /* non-fatal */ }

    for (const epId in zclNode.endpoints) {
      const ep = zclNode.endpoints[epId];
      if (!ep.clusters) {continue;}

      for (const clusterName in ep.clusters) {
        const cluster = ep.clusters[clusterName];
        if (this._shouldSkip(clusterName, cluster)) {continue;}

        const key = this._getId(clusterName, cluster);
        if (this._isHandled(key)) {continue;}

        this.device.log(`[RAW-FALLBACK] [SCAN] Found unhandled cluster: ${clusterName} (EP:${epId})`);
        this.handled.add(key);
        this.discovered.push({ ep: epId, cluster: clusterName });

        await this._attachListener(cluster, clusterName, epId, key);
      }
    }
    
    this._scheduleSummary();
  }

  _shouldSkip(name, cluster) {
    if (SKIP_CLUSTERS.has(name)) {return true;}
    if (containsCI(name, 'tuya') || name === '0xef00') {return true;}

    // Quirk-table exotic mfr clusters - still attach, but mark for diagnostics
    try {
      const exotic = this._loadExoticClusterHints();
      const upper = String(name).toUpperCase();
      if (exotic[upper] || exotic[`0x${upper.replace(/^0X/, '')}`]) {
        this.device.log?.(`[RAW-FALLBACK] exotic quirk cluster: ${name}`);
      }
    } catch (_e) { /* noop */ }
    
    // v5.12.0 FIX: Safely check for listeners without crashing
    try {
      const hasListener = cluster.listenerCount && (cluster.listenerCount('attr') > 0 || cluster.listenerCount('report') > 0);
      return hasListener;
    } catch (e) {
      return false;
    }
  }

  _getId(name, cluster) {
    return `${name}_${cluster.NAME || 'unknown'}`;
  }

  _isHandled(key) {
    return this.handled.has(key);
  }

  async _attachListener(cluster, name, epId, key) {
    try {
      // v5.12.0 CRITICAL FIX 1: Must bind before listening to ZCL attributes
      const firstInit = typeof this.device?.isFirstInit === 'function' ? this.device.isFirstInit() : false;
      if (typeof cluster.bind === 'function' && (firstInit || !isSleepyBattery(this.device))) {
        this.device.log(`[RAW-FALLBACK] [LINK] Binding cluster ${name} on EP ${epId}...`);
        await cluster.bind().catch(e => {
          this.device.log(`[RAW-FALLBACK] [WARN] Bind failed for ${name}: ${e.message}`);
        });
      }

      // v5.12.0 CRITICAL FIX 2: Correct event name is 'attr', not 'report'
      cluster.on('attr', (attr, value) => {
        this._onRawAttr(key, cluster, attr, value, epId);
      });
      
      this.device.log(`[RAW-FALLBACK] [LISTEN] Listening to ${name} on EP ${epId}`);

      // v5.12.0 CRITICAL FIX 3 & 4: Deferred configureReporting and readAttributes
      this._deferClusterRead(cluster, name, epId);

    } catch (err) {
      this.device.log(`[RAW-FALLBACK] [ERR] Failed to attach listener to ${name}: ${err.message}`);
    }
  }

  _deferClusterRead(cluster, name, epId) {
    const firstInit = typeof this.device?.isFirstInit === 'function' ? this.device.isFirstInit() : false;
    if (!firstInit && isSleepyBattery(this.device)) {
      this.device.log(`[RAW-FALLBACK] [SKIP] Skipping deferred configureReporting/readAttributes for ${name} on sleepy battery device (P3668)`);
      return;
    }
    (this.device.homey?.setTimeout ? this.device.homey.setTimeout.bind(this.device.homey) : globalThis.setTimeout)(async () => {
      const attrsToRead = CLUSTER_ATTRS[name] || [];
      if (attrsToRead.length === 0) {return;}

      try {
        // Configure reporting if supported
        if (typeof cluster.configureReporting === 'function') {
          for (const attr of attrsToRead) {
            this.device.log(`[RAW-FALLBACK] [CFG] Configuring reporting for ${name}.${attr}...`);
            await cluster.configureReporting({
              attribute: attr,
              minimumReportInterval: 10,
              maximumReportInterval: 3600,
              reportableChange: 1
            }).catch(e => this.device.log(`[RAW-FALLBACK] [WARN] Config reporting failed: ${e.message}`));
          }
        }

        // Read initial attributes
        if (typeof cluster.readAttributes === 'function') {
          this.device.log(`[RAW-FALLBACK] [DOC] Reading initial attributes for ${name}...`);
          const data = await cluster.readAttributes(attrsToRead).catch(() => null);
          if (data) {
            for (const [attr, value] of Object.entries(data)) {
              if (value !== undefined && value !== null) {
                this.device.log(`[RAW-FALLBACK] [IN] Initial read ${name}.${attr} = ${value}`);
                this._onRawAttr(`${name}_init`, cluster, attr, value, epId);
              }
            }
          }
        }
      } catch (err) {
        this.device.log(`[RAW-FALLBACK] [WARN] Deferred setup failed for ${name}: ${err.message}`);
      }
    }, 5000 + (Math.random() * 5000)); // Staggered delay to avoid network flood
  }

  _onRawAttr(key, cluster, attr, value, epId) {
    const clusterName = cluster.NAME || key.split('_')[0];
    const attrName = typeof attr === 'object' ? attr.name || attr.id : attr;
    const lookupKey = `${clusterName}.${attrName}`;
    
    // WHY(P2927 / Bastien 1.0.161 diag): one log per raw attribute frame flooded the diag ring on
    // chatty Basic/0x0000 devices. Log the first 3 per key, then every 100th (bounded key map).
    if (!this._rawLogCounts) {this._rawLogCounts = new Map();}
    const seen = (this._rawLogCounts.get(lookupKey) || 0) + 1;
    if (this._rawLogCounts.size < 64 || this._rawLogCounts.has(lookupKey)) {this._rawLogCounts.set(lookupKey, seen);}
    if (seen <= 3 || seen % 100 === 0) {
      this.device.log(`[RAW-FALLBACK] RAW ZCL: ${lookupKey} = ${value} (EP:${epId}) #${seen}`);
    }
    
    // Log for unknown DP tracking
    logUnknownClusterAttr(this.device, epId, clusterName, attrName, value);
    
    // Try to auto-map to Homey capability
    this._tryAutoMap(lookupKey, value);
  }

  _tryAutoMap(lookupKey, value) {
    const mapping = ZCL_AUTO_MAP[lookupKey];
    if (!mapping) {return;}

    if (!this.device.hasCapability(mapping.cap)) {
      this.device.log(`[RAW-FALLBACK] [WARN] Device lacks capability ${mapping.cap} for ${lookupKey}`);
      return;
    }

    let finalValue = value;
    
    if (mapping.div) {
      finalValue = value / mapping.div;
    } else if (mapping.fn === 'bool') {
      finalValue = Boolean(value);
    } else if (mapping.fn === 'lux') {
      finalValue = Math.max(0, Math.round(Math.pow(10, (value - 1) / 10000)));
    } else if (mapping.fn === 'voltage') {
      const volts = value / 10;
      finalValue = Math.min(100, Math.max(0, Math.round(((volts - 2.2) / 0.8) * 100)));
    } else if (mapping.fn === 'doorlock') {
      // ZCL DoorLock lockState: 0=not locked, 1=locked, 2=unlocked
      finalValue = value === 1;
    } else if (mapping.fn === 'mireds') {
      // Color temp mireds -> 0..1 scale (153-500 mireds typical)
      finalValue = Math.min(1, Math.max(0, (value - 153) / (500 - 153)));
    } else if (mapping.fn === 'ias_zone') {
      // IAS Zone status bit 0 = alarm1 (contact/tamper)
      finalValue = Boolean(value & 0x01);
    } else if (mapping.fn === 'enum') {
      finalValue = value;
    }

    this.device.log(`[RAW-FALLBACK] [AUTO] Auto-mapped: ${lookupKey} -> ${mapping.cap} = ${finalValue}`);
    // v9.0.79 / P2540: L14 + fusion source tag when available
    if (typeof this.device.confirmInbound === 'function') {
      this.device.confirmInbound(mapping.cap, finalValue, 'raw_cluster').catch((e) => {
        this.device.log(`[RAW-FALLBACK] [ERR] confirmInbound failed: ${e.message}`);
      });
      return;
    }
    this.device.safeSetCapabilityValue(mapping.cap, finalValue, { source: 'raw_cluster' }).catch((e) => {
      this.device.log(`[RAW-FALLBACK] [ERR] Set capability failed: ${e.message}`);
    });
  }

  _scheduleSummary() {
    if (this.timer) {clearTimeout(this.timer);}
    this.timer = (this.device.homey?.setTimeout ? this.device.homey.setTimeout.bind(this.device.homey) : globalThis.setTimeout)(() => this._writeSummary(), 10000);
  }

  _writeSummary() {
    if (this.discovered.length === 0) {return;}
    this.device.log('=== RAW CLUSTER FALLBACK SUMMARY ===');
    this.device.log(`Tracking ${this.discovered.length} unhandled clusters:`);
    this.discovered.forEach(d => {
      this.device.log(` - EP ${d.ep}: ${d.cluster}`);
    });
    this.device.log('====================================');
  }

  getSummary() {
    return this.discovered;
  }

  destroy() {
    if (this.timer) {clearTimeout(this.timer);}
    this.handled.clear();
  }
}

RawClusterFallback.ZCL_AUTO_MAP = ZCL_AUTO_MAP;
RawClusterFallback.CLUSTER_ATTRS = CLUSTER_ATTRS;
module.exports = RawClusterFallback;

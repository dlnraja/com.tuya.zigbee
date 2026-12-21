'use strict';

/**
 * Data Collector - Comprehensive data collection & storage
 * Inspired by: Homey SDK3 best practices, community apps
 *
 * Collects data from:
 * - Standard Zigbee clusters (battery, power, climate, etc.)
 * - Tuya DP protocol (hidden cluster 0xEF00)
 * - Attribute reports (configured via cluster-configurator)
 * - Periodic polling (fallback when reports fail)
 *
 * Stores data for:
 * - Real-time device state
 * - Historical KPI (via energy-kpi.js)
 * - Debugging & diagnostics
 */

const { pushEnergySample } = require('./energy-kpi');
const { readBattery, readEnergy } = require('./battery-reader');

/**
 * Register attribute report listeners
 * Based on: SDK3 docs, IKEA/Philips apps
 *
 * @param {Object} device - Homey device
 * @param {Object} zclNode - ZCL node
 * @returns {Promise<void>}
 */
async function registerReportListeners(device, zclNode) {
  // WHY(P2960): SmartDriverAdaptation runs on every (re-)init; each run stacked ANOTHER set of
  // attr.* listeners on the same cluster objects (memory + N x KPI writes per report). Idempotent now.
  if (device && zclNode && device.__dcListenersNode === zclNode) {
    device.log('[DATA-COLLECTOR] listeners already registered for this zclNode - skip');
    return;
  }
  if (device && zclNode) {device.__dcListenersNode = zclNode;}
  device.log('[DATA-COLLECTOR] [ZB] Registering attribute report listeners...');

  try {
    if (!zclNode || !zclNode.endpoints || !zclNode.endpoints[1]) {
      device.log('[DATA-COLLECTOR] [WARN]  No endpoint 1 available');
      return;
    }

    const endpoint = zclNode.endpoints[1];

    // BATTERY REPORTING
    if (endpoint.clusters.genPowerCfg) {
      device.log('[DATA-COLLECTOR] Registering battery listeners...');

      // Battery percentage (most common)
      // P2547/P216: never blind /2 - Tuya often already sends 0-100 (SDK3 + zcl-percent).
      endpoint.clusters.genPowerCfg.on('attr.batteryPercentageRemaining', async (value) => {
        try {
          const { normalizeZclBatteryPercent, manufacturerOf } = require('../battery/zcl-percent');
          const { setCapabilityCaught } = require('./Sdk3ZclSafe');
          const percent = normalizeZclBatteryPercent(value, {
            manufacturer: manufacturerOf(device),
          });
          if (percent == null) {return;}
          device.log(`[DATA-COLLECTOR] [BAT] Battery report: ${percent}% (raw=${value})`);

          if (device.hasCapability('measure_battery')) {
            await setCapabilityCaught(device, 'measure_battery', parseFloat(percent));
          }

          // Store for fallback
          await device.setStoreValue('last_battery_percent', percent).catch(() => { });

        } catch (err) {
          device.error('[DATA-COLLECTOR] Battery report error:', err.message);
        }
      });

      // Battery voltage (fallback)
      endpoint.clusters.genPowerCfg.on('attr.batteryVoltage', async (value) => {
        try {
          const voltage = value / 10; // Convert to V
          device.log(`[DATA-COLLECTOR] [BAT] Battery voltage report: ${voltage}V`);

          if (device.hasCapability('measure_voltage')) {
            await device.safeSetCapabilityValue('measure_voltage', parseFloat(voltage)).catch(() => { });
          }

          // Convert to percentage
          const percent = voltageToPercent(voltage);
          if (device.hasCapability('measure_battery')) {
            await device.safeSetCapabilityValue('measure_battery', parseFloat(percent)).catch(() => { });
          }

        } catch (err) {
          device.error('[DATA-COLLECTOR] Battery voltage report error:', err.message);
        }
      });
    }

    // POWER/ENERGY REPORTING
    if (endpoint.clusters.haElectricalMeasurement) {
      device.log('[DATA-COLLECTOR] Registering power listeners...');

      // Active power
      endpoint.clusters.haElectricalMeasurement.on('attr.activePower', async (value) => {
        try {
          device.log(`[DATA-COLLECTOR] [PWR] Power report: ${value}W`);

          if (device.hasCapability('measure_power')) {
            await device.safeSetCapabilityValue('measure_power', parseFloat(value)).catch(() => { });
          }

          // Push to KPI
          await pushEnergySample(device.homey, device.getData().id, { power: value });

        } catch (err) {
          device.error('[DATA-COLLECTOR] Power report error:', err.message);
        }
      });

      // RMS voltage
      endpoint.clusters.haElectricalMeasurement.on('attr.rmsvoltage', async (value) => {
        try {
          device.log(`[DATA-COLLECTOR] [PWR] Voltage report: ${value}V`);

          if (device.hasCapability('measure_voltage')) {
            await device.safeSetCapabilityValue('measure_voltage', parseFloat(value)).catch(() => { });
          }

          // Push to KPI
          await pushEnergySample(device.homey, device.getData().id, { voltage: value });

        } catch (err) {
          device.error('[DATA-COLLECTOR] Voltage report error:', err.message);
        }
      });

      // RMS current
      endpoint.clusters.haElectricalMeasurement.on('attr.rmscurrent', async (value) => {
        try {
          const current = value / 1000; // mA to A
          device.log(`[DATA-COLLECTOR] [PWR] Current report: ${current}A`);

          if (device.hasCapability('measure_current')) {
            await device.safeSetCapabilityValue('measure_current', parseFloat(current)).catch(() => { });
          }

          // Push to KPI
          await pushEnergySample(device.homey, device.getData().id, { current });

        } catch (err) {
          device.error('[DATA-COLLECTOR] Current report error:', err.message);
        }
      });
    }

    // TEMPERATURE REPORTING
    if (endpoint.clusters.msTemperatureMeasurement) {
      device.log('[DATA-COLLECTOR] Registering temperature listener...');

      endpoint.clusters.msTemperatureMeasurement.on('attr.measuredValue', async (value) => {
        try {
          const temp = value / 100; // Convert to °C
          device.log(`[DATA-COLLECTOR] [TEMP]  Temperature report: ${temp}°C`);

          if (device.hasCapability('measure_temperature')) {
            await device.safeSetCapabilityValue('measure_temperature', parseFloat(temp)).catch(() => { });
          }

        } catch (err) {
          device.error('[DATA-COLLECTOR] Temperature report error:', err.message);
        }
      });
    }

    // HUMIDITY REPORTING
    if (endpoint.clusters.msRelativeHumidity) {
      device.log('[DATA-COLLECTOR] Registering humidity listener...');

      endpoint.clusters.msRelativeHumidity.on('attr.measuredValue', async (value) => {
        try {
          const humidity = value / 100; // Convert to %
          device.log(`[DATA-COLLECTOR] [WET] Humidity report: ${humidity}%`);

          if (device.hasCapability('measure_humidity')) {
            await device.safeSetCapabilityValue('measure_humidity', parseFloat(humidity)).catch(() => { });
          }

        } catch (err) {
          device.error('[DATA-COLLECTOR] Humidity report error:', err.message);
        }
      });
    }

    // ONOFF REPORTING
    if (endpoint.clusters.genOnOff) {
      device.log('[DATA-COLLECTOR] Registering OnOff listener...');

      endpoint.clusters.genOnOff.on('attr.onOff', async (value) => {
        try {
          const state = Boolean(value);
          device.log(`[DATA-COLLECTOR] [HINT] OnOff report: ${state ? 'ON' : 'OFF'}`);

          if (device.hasCapability('onoff')) {
            await device.safeSetCapabilityValue('onoff', state).catch(() => { });
          }

        } catch (err) {
          device.error('[DATA-COLLECTOR] OnOff report error:', err.message);
        }
      });
    }

    // LEVEL CONTROL REPORTING
    if (endpoint.clusters.genLevelCtrl) {
      device.log('[DATA-COLLECTOR] Registering level listener...');

      endpoint.clusters.genLevelCtrl.on('attr.currentLevel', async (value) => {
        try {
          const level = value / 254; // 0-254 -> 0-1
          device.log(`[DATA-COLLECTOR] [SLIDER]  Level report: ${Math.round(level * 100)}%`);

          if (device.hasCapability('dim')) {
            await device.safeSetCapabilityValue('dim', parseFloat(level)).catch(() => { });
          }

        } catch (err) {
          device.error('[DATA-COLLECTOR] Level report error:', err.message);
        }
      });
    }

    // v5.2.10: PATCH 6 - TUYA DP REPORTING
    // Register listeners for Tuya DP devices (cluster 0xEF00)
    if (device.tuyaEF00Manager || device.isTuyaDevice || device.usesTuyaDP) {
      device.log('[DATA-COLLECTOR] [PKG] Registering Tuya DP listeners...');
      await registerTuyaDPListeners(device);
    }

    device.log('[DATA-COLLECTOR] [OK] Report listeners registered');

  } catch (err) {
    device.error('[DATA-COLLECTOR] [ERR] Register listeners error:', err.message);
  }
}

/**
 * v5.2.10: PATCH 6 - Register Tuya DP report listeners for KPI
 * Handles data from Tuya TS0601 devices that don't use standard Zigbee clusters
 *
 * @param {Object} device - Homey device
 */
async function registerTuyaDPListeners(device) {
  try {
    const manager = device.tuyaEF00Manager;

    if (!manager) {
      device.log('[DATA-COLLECTOR] [WARN] No tuyaEF00Manager available');
      return;
    }

    // P3650: detach any prior dpReport listener on re-init so listeners never stack.
    if (device.__dcTuyaDpListener && device.__dcTuyaDpManager) {
      try {
        if (typeof device.__dcTuyaDpManager.removeListener === 'function') {
          device.__dcTuyaDpManager.removeListener('dpReport', device.__dcTuyaDpListener);
        } else if (typeof device.__dcTuyaDpManager.off === 'function') {
          device.__dcTuyaDpManager.off('dpReport', device.__dcTuyaDpListener);
        }
      } catch (_e) { /* soft */ }
      device.__dcTuyaDpListener = null;
      device.__dcTuyaDpManager = null;
    }

    // Track what Tuya DP sources are available for KPI
    const tuyaDPSources = {
      battery: false,
      climate: false,
      power: false,
      motion: false
    };

    // P3650: throttle store writes (>= 60s per key, first write immediate) & sample logs
    const STORE_THROTTLE_MS = 60000;
    const lastStoreWrite = new Map();
    const writtenKpiSources = new Map();
    let dpLogSampler = null;
    try { dpLogSampler = require('./dp-log-sampler'); } catch (_e) { dpLogSampler = null; }

    const throttledStore = async (key, val) => {
      const now = Date.now();
      const prev = lastStoreWrite.get(key) || 0;
      if (prev && (now - prev) < STORE_THROTTLE_MS) { return; }
      lastStoreWrite.set(key, now);
      await device.setStoreValue(key, val).catch(() => { });
    };

    const writeKpiSourceOnce = async (key, val, logMsg) => {
      if (writtenKpiSources.get(key) === val) { return; }
      writtenKpiSources.set(key, val);
      if (logMsg) { device.log(logMsg); }
      await device.setStoreValue(key, val).catch(() => { });
    };

    // Listen to dpReport for comprehensive data collection
    const dpHandler = async ({ dpId, value, dpType }) => {
      try {
        if (device._destroyed || device._deleted) { return; }
        const sig = typeof value === 'object' && value !== null ? typeof value : String(value);
        const canLog = dpLogSampler && typeof dpLogSampler.shouldLogChange === 'function'
          ? dpLogSampler.shouldLogChange(device, `dc_dp_${dpId}`, `${dpType}:${sig}`, dpLogSampler.isVerbose ? dpLogSampler.isVerbose(device) : false)
          : true;
        if (canLog) {
          device.log(`[DATA-COLLECTOR] [PKG] Tuya DP${dpId}: ${JSON.stringify(value === undefined ? null : value).slice(0, 200)} (type: ${dpType})`);
        }

        // Store last data timestamp for KPI (throttled >= 60s per key, first write immediate)
        await throttledStore('last_tuya_dp_received', Date.now());
        await throttledStore(`tuya_dp_${dpId}`, value);

        // Battery DPs (4, 14, 15, 33, 35)
        if ([4, 14, 15, 33, 35].includes(dpId)) {
          tuyaDPSources.battery = true;
          await writeKpiSourceOnce('kpi_battery_source', 'tuya_dp', '[DATA-COLLECTOR] [BAT] Tuya DP battery source enabled');
        }

        // Temperature DPs (1, 3, 18)
        if ([1, 3, 18].includes(dpId) && typeof value === 'number' && value > -400 && value < 1000) {
          // Check if it looks like temperature (could be scaled by 10)
          const temp = value > 100 ? value / 10 : value;
          if (temp > -40 && temp < 100) {
            tuyaDPSources.climate = true;
            await writeKpiSourceOnce('kpi_climate_source', 'tuya_dp', '[DATA-COLLECTOR] [TEMP] Tuya DP climate source enabled (temperature)');
          }
        }

        // Humidity DPs (2, 5, 19)
        if ([2, 5, 19].includes(dpId) && typeof value === 'number' && value >= 0 && value <= 1000) {
          tuyaDPSources.climate = true;
          await writeKpiSourceOnce('kpi_climate_source', 'tuya_dp', '[DATA-COLLECTOR] [WET] Tuya DP climate source enabled (humidity)');
        }

        // Motion/Presence DPs (1, 101, 102)
        if (dpId === 1 && (value === true || value === false || value === 0 || value === 1)) {
          tuyaDPSources.motion = true;
          await writeKpiSourceOnce('kpi_motion_source', 'tuya_dp', '[DATA-COLLECTOR] [WALK] Tuya DP motion source enabled');
        }

        // Power DPs (various depending on device)
        if ([6, 16, 17, 18].includes(dpId) && typeof value === 'number') {
          tuyaDPSources.power = true;
          await writeKpiSourceOnce('kpi_power_source', 'tuya_dp', '[DATA-COLLECTOR] [PWR] Tuya DP power source enabled');
        }

        // Store active sources summary (throttled >= 60s)
        await throttledStore('tuya_dp_sources', Object.assign({}, tuyaDPSources));

      } catch (err) {
        device.error('[DATA-COLLECTOR] Tuya DP report error:', err.message);
      }
    };

    device.__dcTuyaDpListener = dpHandler;
    device.__dcTuyaDpManager = manager;
    manager.on('dpReport', dpHandler);

    device.log('[DATA-COLLECTOR] [OK] Tuya DP listeners registered');
    await device.setStoreValue('tuya_dp_collector_active', true).catch(() => { });

  } catch (err) {
    device.error('[DATA-COLLECTOR] [ERR] Tuya DP listener registration error:', err.message);
  }
}

/**
 * Start periodic data polling (fallback when reports fail)
 *
 * @param {Object} device - Homey device
 * @param {Object} zclNode - ZCL node
 * @param {number} intervalMs - Poll interval in milliseconds
 * @returns {Object} - Interval handle
 */
function startPeriodicPolling(device, zclNode, intervalMs = 300000) {
  device.log(`[DATA-COLLECTOR] [SYNC] Starting periodic polling (${intervalMs / 1000}s)...`);
  // WHY(P2960): the handle was never cleared and a new 5-min interval was added on each re-init,
  // keeping deleted devices (and their zclNode) alive forever. One timer per device, self-stopping.
  if (device && device.__dcPollTimer) {
    stopPeriodicPolling(device.__dcPollTimer, device);
    device.__dcPollTimer = null;
  }

  let interval = null;
  const pollData = async () => {
    if (device && (device._destroyed || device._deleted)) {
      stopPeriodicPolling(interval, device);
      if (device.__dcPollTimer === interval) {device.__dcPollTimer = null;}
      return;
    }
    try {
      device.log('[DATA-COLLECTOR] [STAT] Polling data...');

      // Poll battery
      const batteryData = await readBattery(device, zclNode);
      if (batteryData.percent !== null) {
        if (device.hasCapability('measure_battery')) {
          await device.safeSetCapabilityValue('measure_battery', parseFloat(batteryData.percent)).catch(() => { });
        }
      }

      // Poll energy (mains devices)
      const deviceData = device.getData();
      const powerSource = device.getStoreValue('powerSource') || 'unknown';

      if (powerSource === 'mains') {
        const energyData = await readEnergy(device, zclNode);

        if (energyData.power !== null && device.hasCapability('measure_power')) {
          await device.safeSetCapabilityValue('measure_power', parseFloat(energyData.power)).catch(() => { });
        }

        if (energyData.voltage !== null && device.hasCapability('measure_voltage')) {
          await device.safeSetCapabilityValue('measure_voltage', parseFloat(energyData.voltage)).catch(() => { });
        }

        if (energyData.current !== null && device.hasCapability('measure_current')) {
          await device.safeSetCapabilityValue('measure_current', parseFloat(energyData.current)).catch(() => { });
        }

        // Push to KPI
        if (energyData.power !== null || energyData.voltage !== null || energyData.current !== null) {
          await pushEnergySample(device.homey, deviceData.id, energyData);
        }
      }

      device.log('[DATA-COLLECTOR] [OK] Polling complete');

    } catch (err) {
      device.error('[DATA-COLLECTOR] [ERR] Polling error:', err.message);
    }
  };

  // Initial poll
  pollData();
  if (device && (device._destroyed || device._deleted)) {return null;}

  const homey = device?.homey;
  const setIntervalFn = homey && typeof homey.setInterval === 'function'
    ? homey.setInterval.bind(homey)
    : globalThis.setInterval.bind(globalThis);
  interval = setIntervalFn(pollData, intervalMs);
  if (device) {device.__dcPollTimer = interval;}

  return interval;
}

/**
 * Stop periodic polling
 *
 * @param {Object} interval - Interval handle
 */
function stopPeriodicPolling(interval, device = null) {
  if (!interval) {return;}
  const homey = device?.homey;
  const clearIntervalFn = homey && typeof homey.clearInterval === 'function'
    ? homey.clearInterval.bind(homey)
    : globalThis.clearInterval.bind(globalThis);
  clearIntervalFn(interval);
}

/**
 * Voltage to percentage conversion (CR2032 curve)
 * @param {number} voltage - Voltage in V
 * @returns {number} - Percentage 0-100
 */
function voltageToPercent(voltage) {
  if (!voltage || voltage <= 0) {return 0;}
  // v10.6.0 (R7): delegate to the unified NON-LINEAR curve - the linear
  // vMin/vMax interpolation overstated mid-life charge on coin cells.
  try {
    const UBH = require('../battery/UnifiedBatteryHandler');
    const curved = UBH?.calculateFromVoltage?.(voltage, 'CR2032');
    if (Number.isFinite(curved)) {return curved;}
  } catch { /* fall through to legacy */ }
  const vMax = 3.0;
  const vMin = 2.0;
  return Math.min(100, Math.max(0, Math.round((voltage - vMin) * 100 / (vMax - vMin))));
}

/**
 * P2960: release everything this collector attached to a device (timer + listener marker).
 * @param {Object} device
 */
function stopDeviceCollection(device) {
  if (!device) {return;}
  if (device.__dcPollTimer) { stopPeriodicPolling(device.__dcPollTimer, device); device.__dcPollTimer = null; }
  // P3650: detach dpReport listener to prevent memory leaks on deleted devices
  if (device.__dcTuyaDpListener && device.__dcTuyaDpManager) {
    try {
      if (typeof device.__dcTuyaDpManager.removeListener === 'function') {
        device.__dcTuyaDpManager.removeListener('dpReport', device.__dcTuyaDpListener);
      } else if (typeof device.__dcTuyaDpManager.off === 'function') {
        device.__dcTuyaDpManager.off('dpReport', device.__dcTuyaDpListener);
      }
    } catch (_e) { /* soft */ }
    device.__dcTuyaDpListener = null;
    device.__dcTuyaDpManager = null;
  }
  device.__dcListenersNode = null;
  // P2961: persist the write-behind KPI window now (otherwise up to 60 s of samples lost on uninit).
  try {
    const kpi = require('./energy-kpi');
    if (device.homey && typeof kpi.flushKpi === 'function') {return kpi.flushKpi(device.homey).catch(() => {});}
  } catch (_e) { /* soft */ }
}

module.exports = {
  stopDeviceCollection,
  registerReportListeners,
  registerTuyaDPListeners,
  startPeriodicPolling,
  stopPeriodicPolling
};

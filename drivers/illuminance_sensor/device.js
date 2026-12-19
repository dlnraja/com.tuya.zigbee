'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const { UnifiedSensorBase } = require('../../lib/devices/UnifiedSensorBase');
const { isSleepyBattery } = require('../../lib/zigbee/sleepyBattery');

// P3608: phantom capabilities that pure illuminance+battery sensors (e.g. _TZ3000_7y90pany / ZG-106Z) do not have
const PHANTOM_CLIMATE_CAPS = Object.freeze([
  { cap: 'measure_temperature', clusters: ['temperatureMeasurement', 'msTemperatureMeasurement', 1026] },
  { cap: 'measure_humidity', clusters: ['relativeHumidityMeasurement', 'msRelativeHumidity', 1029] },
]);

class IlluminanceSensorDevice extends UnifiedSensorBase {
  // P3608: never inherit climate capabilities (measure_temperature / measure_humidity) from UnifiedSensorBase
  get sensorCapabilities() {
    return ['measure_luminance', 'measure_battery'];
  }

  // P3609: DP2 is illuminance (not humidity) and no DP1 temperature polling on pure illuminance sensors
  // P3620 (#767, diag 32f64fe8): ZG-106Z also answers EF00 DP101/DP102 with small
  // lux-like values (5 / 3 in a dim room). DP102 is lux; DP101 is undocumented
  // (Z2M/deCONZ expose this couple ZCL-only) and must stay internal so the
  // generic battery steal cannot write measure_battery=5 over the real 85-90%.
  get dpMappings() {
    return {
      2: { capability: 'measure_luminance', divisor: 1 },
      4: { capability: 'measure_battery', divisor: 1 },
      15: { capability: 'measure_battery', divisor: 1 },
      101: { cap: null, internal: 'zg106z_dp101_undocumented' }, // cap:null = internal DP (P3462 pattern, keeps P3135 C ratchet flat)
      102: { capability: 'measure_luminance', divisor: 1 }
    };
  }

  // P3620 (#767): TS0222/ZG-106Z measuredValue is spec log-encoded
  // (lux = 10^((raw-1)/10000); raw 3011 = 2 lux, diag 32f64fe8). Declaring
  // cluster handlers keeps UnifiedSensorBase generic ZCL setup (whose
  // _decodeIlluminanceRaw linear-lux heuristic for other Tuya firmwares
  // returns raw 3011 as 3011 lux) and the universal listener off this
  // cluster; this driver converts with the ZCL formula only.
  get clusterHandlers() {
    const onIlluminance = (data) => {
      if (data.measuredValue === undefined) {return;}
      const lux = this._convertToLux(data.measuredValue);
      this.log(`[ILLUMINANCE] Received: raw=${data.measuredValue}, lux=${lux}`);
      this.safeSetCapabilityValue('measure_luminance', lux).catch(() => {});
    };
    return {
      illuminanceMeasurement: { attributeReport: onIlluminance },
      msIlluminanceMeasurement: { attributeReport: onIlluminance }
    };
  }

  // P3609: disable UnifiedSensorBase 30-min Tuya dataQuery + mcuVersionRequest TX storm on sleepy ZCL sensors
  _startPeriodicDataQuery() {}

  async _sendTuyaDataQuery() {
    return false;
  }

  async onNodeInit({ zclNode }) {
    this.log('[ILLUMINANCE] Initializing illuminance sensor');

    if (!this.dpMappings || !this._hasTuyaEf00Cluster?.(zclNode)) {
      this.needsPolling = false;
    }

    await super.onNodeInit({ zclNode });
    await this._prunePhantomClimateCapabilities(zclNode);
    await this._setupIlluminanceCluster(zclNode);
  }

  _hasTuyaEf00Cluster(zclNode) {
    const c = zclNode?.endpoints?.[1]?.clusters;
    return Boolean(c && (c.tuya || c.manuSpecificTuya || c[61184] || c[0xEF00]));
  }

  async _prunePhantomClimateCapabilities(zclNode) {
    try {
      const clusters = zclNode?.endpoints?.[1]?.clusters || {};
      for (const entry of PHANTOM_CLIMATE_CAPS) {
        if (typeof this.hasCapability !== 'function' || !this.hasCapability(entry.cap)) {
          continue;
        }
        const hasCluster = entry.clusters.some((k) => Boolean(clusters[k]));
        if (!hasCluster && typeof this.removeCapability === 'function') {
          await this.removeCapability(entry.cap).catch(() => {});
          this.log(`[ILLUMINANCE] P3608 pruned phantom capability ${entry.cap} (no ZCL cluster)`);
        }
      }
    } catch (err) {
      this.log('[ILLUMINANCE] P3608 phantom capability prune skipped:', err.message);
    }
  }

  async _setupIlluminanceCluster(zclNode) {
    try {
      const endpoint = zclNode?.endpoints?.[1];
      if (!endpoint) {return;}

      const illuminanceCluster = endpoint.clusters?.illuminanceMeasurement ||
                                  endpoint.clusters?.msIlluminanceMeasurement ||
                                  endpoint.clusters?.[1024];

      if (illuminanceCluster) {
        this.log('[ILLUMINANCE] Found illuminance cluster');

        if (typeof illuminanceCluster.on === 'function') {
          illuminanceCluster.on('attr.measuredValue', async (value) => {
            const lux = this._convertToLux(value);
            this.log(`[ILLUMINANCE] Received: raw=${value}, lux=${lux}`);
            await this.safeSetCapabilityValue('measure_luminance', lux).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
          });
        }

        // P3609: configure reporting at most once per pair/store state to avoid 54% TX errors on sleepy end-devices
        const alreadyConfigured = Boolean(
          this._illuminanceReportingConfigured
          || (typeof this.getStoreValue === 'function' && this.getStoreValue('illuminance_reporting_configured'))
        );
        // WHY(P3638 / #767): on non-first boot, sleepy illuminance sensors are asleep;
        // retrying configureReporting on every app restart causes guaranteed TX errors.
        const skipSleepyBootCfg = isSleepyBattery(this) && typeof this.isFirstInit === 'function' && !this.isFirstInit();
        if (!alreadyConfigured && !skipSleepyBootCfg && typeof illuminanceCluster.configureReporting === 'function') {
          this._illuminanceReportingConfigured = true;
          await illuminanceCluster.configureReporting({
            measuredValue: {
              minInterval: 30,
              maxInterval: 3600,
              minChange: 100
            }
          }).then(() => {
            if (typeof this.setStoreValue === 'function') {
              return this.setStoreValue('illuminance_reporting_configured', true).catch(() => {});
            }
            return null;
          }).catch((e) => {
            this.log('[ILLUMINANCE] Reporting config deferred (sleepy device):', e.message);
          });
        }
      }
    } catch (err) {
      this.error('[ILLUMINANCE] Setup error:', err.message);
    }
  }

  _convertToLux(value) {
    if (value === 0 || value === 0xFFFF) {return 0;}
    return Math.round(Math.pow(10, (value - 1) / 10000));
  }

  async onDeleted() {
    this._destroyed = true;
    await super.onDeleted();
    this.log('Device deleted, cleaning up');
  }
}

module.exports = IlluminanceSensorDevice;
return module.exports;
});

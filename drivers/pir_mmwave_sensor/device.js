'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const ZclBatteryMonitor = require('../../lib/battery/ZclBatteryMonitor');
const { Cluster, CLUSTER } = require('zigbee-clusters');
const TuyaZigbeeDevice = require('../../lib/tuya/TuyaZigbeeDevice');
const TuyaSpecificCluster = require('../../lib/TuyaSpecificCluster');
const SleepyInit = require('../../lib/utils/SleepyDeviceInit');
const { safeSetInterval, safeClearInterval } = require('../../lib/utils/safe-timers');

Cluster.addCluster(TuyaSpecificCluster);

const dataTypes = {
  raw: 0,
  bool: 1,
  value: 2,
  string: 3,
  enum: 4,
  bitmap: 5,
};

const convertMultiByteNumberPayloadToSingleDecimalNumber = (chunks) => {
  let value = 0;
  for (let i = 0; i < chunks.length; i++) {
    value = value << 8;
    value += chunks[i];
  }
  return value;
};

const getDataValue = (dpValue) => {
  switch (dpValue.datatype) {
    case dataTypes.raw:
      return dpValue.data;
    case dataTypes.bool:
      return dpValue.data[0] === 1;
    case dataTypes.value:
      return convertMultiByteNumberPayloadToSingleDecimalNumber(dpValue.data);
    case dataTypes.string: {
      let dataString = '';
      for (let i = 0; i < dpValue.data.length; ++i) {
        dataString += String.fromCharCode(dpValue.data[i]);
      }
      return dataString;
    }
    case dataTypes.enum:
      return dpValue.data[0];
    case dataTypes.bitmap:
      return convertMultiByteNumberPayloadToSingleDecimalNumber(dpValue.data);
    default:
      return null;
  }
};

/**
 * PIR mmWave Sensor - P127: TuyaZigbeeDevice + safe-timers
 * Multi-path: IAS Zone + Tuya DP + ZCL illuminance/battery
 */
class pir_mmwave_sensor extends TuyaZigbeeDevice {

  async onNodeInit({ zclNode }) {
    await super.onNodeInit({ zclNode });
    ZclBatteryMonitor.attach(this, zclNode);
    this.transactionID = 0;
    this.printNode();

    // P3685: HYSYIOT HS208Z (_TZD200_sjjp9bti / TS0202) exposes temp/humidity/vibration via EF00
    // (zhc tuya.ts HS208Z PR#13363 olegos37; JohanBendz#1617 interview; ZHA#5350 MarcosPepe).
    if (this._isHs208z()) {
      await this._ensureHs208zCapabilities();
    }

    if (this.isFirstInit()) {
      const reportingPayload = [
        {
          endpointId: 1,
          cluster: CLUSTER.IAS_ZONE,
          attributeName: 'zoneStatus',
          minInterval: 5,
          maxInterval: 3600,
          minChange: 0,
        }, {
          endpointId: 1,
          cluster: CLUSTER.POWER_CONFIGURATION,
          attributeName: 'batteryPercentageRemaining',
          minInterval: 60,
          maxInterval: 21600,
          minChange: 1,
        }, {
          endpointId: 1,
          cluster: CLUSTER.ILLUMINANCE_MEASUREMENT,
          attributeName: 'measuredValue',
          minInterval: 60,
          maxInterval: 3600,
          minChange: 10,
        }
      ];
      SleepyInit.fireAndForget(this,
        this.configureAttributeReporting(reportingPayload),
        { name: 'configureAttributeReporting', timeoutMs: SleepyInit.ZCL_TIMEOUT_MS }
      ).then((res) => {
        if (res && res !== 'timeout') { this.log('Attribute reporting configured'); }
      });
    }

    const ep1 = zclNode.endpoints[1];
    // P3397: parallel RX (attr 0x0002 + IAS notification + occupancy 0x0406). The attribute
    // report alone missed PIRs that only send zoneStatusChangeNotification.
    require('../../lib/zigbee/ZoneStatusRx').attachMotionRx(this, zclNode);
    if (ep1?.clusters?.[CLUSTER.POWER_CONFIGURATION.NAME]) {
      ep1.clusters[CLUSTER.POWER_CONFIGURATION.NAME]
        .on('attr.batteryPercentageRemaining', this.handleBatteryPercentageReport.bind(this));
    }
    if (ep1?.clusters?.[CLUSTER.ILLUMINANCE_MEASUREMENT.NAME]) {
      ep1.clusters[CLUSTER.ILLUMINANCE_MEASUREMENT.NAME]
        .on('attr.measuredValue', this.onIlluminanceMeasuredAttributeReport.bind(this));
    }

    try {
      const tuya = ep1?.clusters?.tuya;
      if (tuya) {
        tuya.on('response', (value) => this.processResponse(value));
        tuya.on('reporting', (value) => this.processResponse(value));
        tuya.on('datapoint', (value) => this.processResponse(value));
      }
    } catch (e) {
      this.log('[PIR-MMWAVE] Tuya cluster optional:', e.message);
    }

    this.log('Reading battery level directly...');
    try {
      const batteryData = await ep1.clusters.powerConfiguration.readAttributes(['batteryPercentageRemaining', 'batteryVoltage']);
      this.log('Battery read result:', batteryData);
      if (batteryData && batteryData.batteryPercentageRemaining !== undefined) {
        this.handleBatteryPercentageReport(batteryData.batteryPercentageRemaining);
      }
      this.batteryInterval = safeSetInterval(this, async () => {
        if (this._destroyed) { return; }
        try {
          const battery = await ep1.clusters.powerConfiguration.readAttributes(['batteryPercentageRemaining']);
          if (battery && battery.batteryPercentageRemaining !== undefined) {
            this.handleBatteryPercentageReport(battery.batteryPercentageRemaining);
          }
        } catch (error) {
          this.log('Periodic battery read failed:', error.message);
        }
      }, 30 * 60 * 1000);
    } catch (error) {
      this.log('Initial battery read failed:', error.message);
      this.handleBatteryPercentageReport(200);
    }
  }

  _isHs208z() {
    const mfr = String(
      (typeof this.getData === 'function' && this.getData()?.manufacturerName)
      || (typeof this.getSetting === 'function' && this.getSetting('zb_manufacturer_name'))
      || (typeof this.getStoreValue === 'function' && this.getStoreValue('manufacturerName'))
      || ''
    ).toLowerCase();
    if (mfr === '_tzd200_sjjp9bti') { return true; }
    const model = String(
      (typeof this.getData === 'function' && this.getData()?.modelId)
      || (typeof this.getSetting === 'function' && this.getSetting('zb_product_id'))
      || ''
    ).toUpperCase();
    return model === 'HS208Z';
  }

  async _ensureHs208zCapabilities() {
    for (const cap of ['measure_temperature', 'measure_humidity', 'alarm_tamper']) {
      if (typeof this.hasCapability === 'function' && !this.hasCapability(cap) && typeof this.addCapability === 'function') {
        try { await this.addCapability(cap); } catch (eCap) { this.log(`[PIR-MMWAVE] addCapability ${cap} skipped:`, eCap.message); }
      }
    }
  }

  _setCapSafe(cap, val) {
    if (this.hasCapability && !this.hasCapability(cap)) { return; }
    const errHandler = this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } });
    this.safeSetCapabilityValue(cap, val).catch(errHandler);
  }

  _processHs208zDp(dp, measuredValue) {
    if (dp === 105 && typeof measuredValue === 'number') {
      // Z2M#33597 (emattias): DP105 motion_state (0=none, 1=move, 2=Micro-move, 3=static)
      this._setCapSafe('alarm_motion', measuredValue >= 1 && measuredValue <= 3);
      return;
    }
    if (dp === 110 && typeof measuredValue === 'number') {
      const signed = measuredValue > 0x7FFFFFFF ? measuredValue - 0x100000000 : measuredValue;
      const temp = Math.round((signed / 10) * 10) / 10;
      if (temp >= -40 && temp <= 85) { this._setCapSafe('measure_temperature', temp); }
      return;
    }
    if (dp === 111 && typeof measuredValue === 'number' && measuredValue >= 0 && measuredValue <= 100) {
      this._setCapSafe('measure_humidity', measuredValue);
      return;
    }
    if (dp === 11 && typeof measuredValue === 'number' && measuredValue >= 0) {
      this._setCapSafe('measure_luminance', measuredValue);
      return;
    }
    if (dp === 102) {
      this._setCapSafe('alarm_tamper', measuredValue === true || measuredValue === 1);
      return;
    }
    if (dp === 4 && typeof measuredValue === 'number' && measuredValue >= 0 && measuredValue <= 100) {
      this._setCapSafe('measure_battery', measuredValue);
      const batteryThreshold = this.getSetting('batteryThreshold') || 20;
      this._setCapSafe('alarm_battery', measuredValue < batteryThreshold);
      return;
    }
    if (dp === 3 && typeof measuredValue === 'number') {
      this._setCapSafe('alarm_battery', measuredValue === 0);
      return;
    }
    this.log(`[HS208Z] Tuya DP${dp} = ${measuredValue}`);
  }

  async _applyHs208zSetting(key, value) {
    const map = {
      fading_time: [12, dataTypes.value, Math.max(30, Math.min(120, Number(value) || 30))],
      motion_detection_sensitivity: [123, dataTypes.value, Math.max(1, Math.min(10, Number(value) || 5))],
      illuminance_interval: [101, dataTypes.value, Math.max(1, Math.min(60, Number(value) || 10))],
      indicator: [107, dataTypes.bool, value ? 1 : 0],
    };
    const entry = map[key];
    if (entry) { await this.writeTuyaData(entry[0], entry[1], entry[2]); }
  }

  onZoneStatusAttributeReport(status) {
    if (this._destroyed) { return; }
    this.log('Motion status: ', status.alarm1);
    this.safeSetCapabilityValue('alarm_motion', status.alarm1).catch(this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } }));
  }

  handleBatteryPercentageReport(batteryPercentageRemaining) {
    const UnifiedBatteryHandler = require('../../lib/battery/UnifiedBatteryHandler');
    const batteryThreshold = this.getSetting('batteryThreshold') || 20;
    const batteryLevel = UnifiedBatteryHandler.normalizeZigbeeValue(batteryPercentageRemaining, {
      manufacturer: this.getSetting?.('zb_manufacturer_name') || '',
      batteryType: 'CR2032',
    });
    if (batteryLevel == null) { return; }
    this.log('Battery raw:', batteryPercentageRemaining, '->', batteryLevel, '%');
    this.safeSetCapabilityValue('measure_battery', batteryLevel).catch(this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } }));
    this.safeSetCapabilityValue('alarm_battery', batteryLevel < batteryThreshold).catch(this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } }));
  }

  onIlluminanceMeasuredAttributeReport(measuredValue) {
    const luxValue = Math.round(Math.pow(10, (measuredValue - 1) / 10000));
    this.log('measure_luminance | Illuminance (lux):', luxValue);
    this.safeSetCapabilityValue('measure_luminance', luxValue).catch(this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } }));
  }

  async processResponse(data) {
    const dp = data.dp;
    const measuredValue = getDataValue(data);
    this.log('Tuya DP:', dp, 'Value:', measuredValue);
    if (this._isHs208z()) {
      this._processHs208zDp(dp, measuredValue);
      return;
    }

    switch (dp) {
      case 1:
        if (typeof measuredValue === 'boolean') {
          this.safeSetCapabilityValue('alarm_motion', measuredValue).catch(this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } }));
        } else if (typeof measuredValue === 'number') {
          this.safeSetCapabilityValue('alarm_motion', measuredValue === 1).catch(this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } }));
        }
        break;
      case 106:
        if (typeof measuredValue === 'number') {
          this.safeSetCapabilityValue('measure_luminance', measuredValue).catch(this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } }));
        }
        break;
      case 110:
        if (typeof measuredValue === 'number') {
          this.safeSetCapabilityValue('measure_battery', measuredValue).catch(this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } }));
          const batteryThreshold = this.getSetting('batteryThreshold') || 20;
          this.safeSetCapabilityValue('alarm_battery', measuredValue < batteryThreshold).catch(this._boundError || ((e) => { try { this.error(e); } catch (_e) { /* ignore */ } }));
        }
        break;
      default:
        this.log(`Unknown Tuya DP: ${dp} = ${measuredValue}`);
        break;
    }
  }

  async onSettings({ newSettings, changedKeys }) {
    this.log('Settings changed:', changedKeys);
    for (const key of changedKeys) {
      const value = newSettings[key];
      if (this._isHs208z()) {
        await this._applyHs208zSetting(key, value);
        continue;
      }
      switch (key) {
        case 'fading_time':
          await this.writeTuyaData(102, dataTypes.value, value);
          break;
        case 'motion_detection_sensitivity':
          await this.writeTuyaData(2, dataTypes.value, value);
          break;
        case 'illuminance_interval':
          await this.writeTuyaData(107, dataTypes.value, value);
          break;
        case 'indicator':
          await this.writeTuyaData(108, dataTypes.bool, value ? 1 : 0);
          break;
        default:
          break;
      }
    }
  }

  async writeTuyaData(dp, dataType, value) {
    try {
      let data;
      let length;
      switch (dataType) {
        case dataTypes.bool:
          data = Buffer.alloc(1);
          data.writeUInt8(value ? 0x01 : 0x00, 0);
          length = 1;
          break;
        case dataTypes.value:
          data = Buffer.alloc(4);
          data.writeUInt32BE(value, 0);
          length = 4;
          break;
        case dataTypes.enum:
          data = Buffer.alloc(1);
          data.writeUInt8(value, 0);
          length = 1;
          break;
        default:
          throw new Error(`Unsupported data type: ${dataType}`);
      }
      await this.zclNode.endpoints[1].clusters.tuya.datapoint({
        status: 0,
        transid: this.transactionID++,
        dp,
        datatype: dataType,
        length,
        data
      });
      this.log(`Sent Tuya DP${dp}:`, value);
    } catch (error) {
      this.error(`Failed Tuya DP${dp}:`, error);
      throw error;
    }
  }

  onDeleted() {
    this._destroyed = true;
    if (this.batteryInterval) {
      try { safeClearInterval(this, this.batteryInterval); } catch (_) {
        try { clearInterval(this.batteryInterval); } catch (_e2) { /* ignore */ }
      }
      this.batteryInterval = null;
    }
    super.onDeleted();
    this.log('PIR MMWave Sensor removed');
  }
}

module.exports = pir_mmwave_sensor;
return module.exports;
});

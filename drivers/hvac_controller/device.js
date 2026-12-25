'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const { safeDivide, safeMultiply, safeParse } = require('../../lib/utils/tuyaUtils.js');
const TuyaZigbeeDevice = require('../../lib/tuya/TuyaZigbeeDevice');

/**
 * HVAC Controller - TS0601
 * For (VRV / VRF) systems (Daikin compatible)
 * DPs: DP1=onoff, DP2=target_temp, DP3=current_temp,
 *       DP4=mode (0=cool,1=heat,2=auto), DP5=fan_speed
 */
// P3701: DP5 = fan_speed (device header above). Enum values follow the same Tuya AC layout
// DP1 onoff / DP2 setpoint / DP3 local temp / DP4 mode / DP5 fan, as mapped by
// zigbee-herdsman-converters tuya.ts AETZ01_AC (0=low, 1=medium, 2=high, 3=auto).
// UNCONFIRMED for _TZE200_cfczgbss / _TZE284_cfczgbss (not listed by Z2M/ZHA): safe fallback only.
const HVAC_FAN_DP = 5;
const HVAC_FAN_ENUM = { low: 0, medium: 1, high: 2, auto: 3 };
const HVAC_FAN_NAME = { 0: 'low', 1: 'medium', 2: 'high', 3: 'auto' };

function normalizeHvacFanSpeed(value) {
  if (value === null || value === undefined) { return null; }
  const key = String(value).trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(HVAC_FAN_ENUM, key)) { return key; }
  if (key === 'mid' || key === 'med') { return 'medium'; }
  if (/^[0-3]$/.test(key)) { return HVAC_FAN_NAME[Number(key)]; }
  return null;
}

class HVACControllerDevice extends TuyaZigbeeDevice {

  // v9.0.74: This device is mains-powered. Declare it so UnifiedBatteryHandler
  // does not add a false measure_battery capability (fixes false-battery reports).
  get mainsPowered() { return true; }

  async onNodeInit({ zclNode }) {
    await super.onNodeInit({ zclNode });
    // --- Homey Time Sync for TRV/LCD/Thermostat devices ---
    // Syncs the device clock with the Homey box time every 6 hours.
    // Uses ZCL Time Cluster (0x000A) or Tuya EF00 DP 0x24 as fallback.
    try {
      const ZigbeeTimeSync = require('../../lib/ZigbeeTimeSync');
      this._timeSync = new ZigbeeTimeSync(this, { throttleMs:6 * 60 * 60 * 1000 });
      
      // Initial sync after 10 seconds (let device settle)
      this.homey.setTimeout(async () => {
        if (this._destroyed) {return;}
        try {
          const result = await this._timeSync.sync({ force: true });
          if (result.success) {
            this.log('[TimeSync] Initial time sync successful');
          } else if (result.reason === 'no_rtc') {
            // Try Tuya EF00 DP 0x24 fallback for non-ZCL devices
            await this._tuyaTimeSyncFallback();
          }
        } catch (e) {
          this.log('[TimeSync] Initial sync failed (non-critical):', e.message);
        }
      }, 10000);
      
      // Periodic sync every 6 hours
      this._timeSyncInterval = this.homey.setInterval(async () => {
        if (this._destroyed) {return;}
        try {
          const result = await this._timeSync.sync();
          if (!result.success && result.reason === 'no_rtc') {
            await this._tuyaTimeSyncFallback();
          }
        } catch (e) {
          this.log('[TimeSync] Periodic sync failed:', e.message);
        }
      },6 * 60 * 60 * 1000);
    } catch (e) {
      this.log('[TimeSync] Time sync init failed (non-critical):', e.message);
    }

    // --- Attribute Reporting Configuration (auto-generated) ---
    try {
      await this.configureAttributeReporting([
        {
          cluster: 'msTemperatureMeasurement',
          attributeName: 'measuredValue',
          minInterval: 30,
          maxInterval: 600,
          minChange: 50,
        }
      ]);
      this.log('Attribute reporting configured successfully');
    } catch (err) {
      this.log('Attribute reporting config failed (device may not support it):', err.message);
    }


    const MODE_MAP = { 0: 'cool', 1: 'heat', 2: 'auto' };
    const MODE_MAP_REV = { 'cool': 0, 'heat': 1, 'auto': 2, 'off': 0 };

    // v5.13.20: Assign dpMappings directly to device for EF00Manager visibility
    this.dpMappings = {
      1: { capability: 'onoff', converter: v => !!v },
      2: { capability: 'target_temperature', smartDivisor: true },
      3: { capability: 'measure_temperature', smartDivisor: true },
      4: { capability: 'thermostat_mode', converter: v => MODE_MAP[v] || 'auto' },
    };

    this.registerCapabilityListener('onoff', async (value) => {
      this._markAppCommand?.();
      if (this.tuyaEF00Manager) {
        await this.tuyaEF00Manager.sendTuyaDP(1, 1 , value ? 1 : 0);
      }
    });

    this.registerCapabilityListener('target_temperature', async (value) => {
      this._markAppCommand?.();
      if (this.tuyaEF00Manager) {
        await this.tuyaEF00Manager.sendTuyaDP(2, 2, Math.round(value));
      }
    });

    this.registerCapabilityListener('thermostat_mode', async (value) => {
      this._markAppCommand?.();
      if 

      (value === 'off') {
        await this.tuyaEF00Manager?.sendTuyaDP(1, 1, 0);} else {
        await this.tuyaEF00Manager?.sendTuyaDP(1, 1, 1);
        await this.tuyaEF00Manager?.sendTuyaDP(4, 4, MODE_MAP_REV[value] ?? 2);
      }
    });

    this.log('[HVAC] \u2705 Ready' );

    // P3701: track DP5 fan speed reports for hvac_controller_fan_speed_changed.
    try {
      if (this.tuyaEF00Manager && typeof this.tuyaEF00Manager.on === 'function') {
        this._hvacFanListener = (evt) => {
          if (this._destroyed || !evt) { return; }
          const dp = Number(evt.dpId !== undefined ? evt.dpId : evt.dp);
          if (dp === HVAC_FAN_DP) { this._onHvacFanReport(evt.value); }
        };
        this.tuyaEF00Manager.on('dpReport', this._hvacFanListener);
      }
    } catch (e) {
      this.log('[HVAC] P3701 fan speed listener failed (non-critical):', e.message);
    }
  }


  /**
   * P3701: hvac_controller_set_fan_speed Flow action. The driver has no fan_speed capability,
   * so the speed is written straight to DP5 (enum). Returns false when nothing was sent.
   */
  async setHvacFanSpeed(value) {
    const speed = normalizeHvacFanSpeed(value);
    if (!speed) {
      this.log('[HVAC] P3701 unsupported fan speed:', String(value));
      return false;
    }
    const mgr = this.tuyaEF00Manager;
    if (!mgr || typeof mgr.sendTuyaDP !== 'function') {
      this.log('[HVAC] P3701 EF00 manager unavailable, fan speed not sent');
      return false;
    }
    await mgr.sendTuyaDP(HVAC_FAN_DP, 4, HVAC_FAN_ENUM[speed]);
    this._hvacFanSpeed = speed;
    await this._publishHvacFanSpeed(speed);
    return true;
  }

  /** P3701: remember the fan speed and fire hvac_controller_fan_speed_changed. */
  async _publishHvacFanSpeed(speed) {
    try { await this.setStoreValue('hvac_fan_speed', speed); } catch (e) { /* store optional */ }
    const fanCap = ['fan_mode', 'fan_speed'].find((c) => typeof this.hasCapability === 'function' && this.hasCapability(c));
    if (fanCap) {
      try {
        if (typeof this.safeSetCapabilityValue === 'function') { await this.safeSetCapabilityValue(fanCap, speed); }
        else { await this.setCapabilityValue(fanCap, speed); }
      } catch (e) { /* capability sync optional */ }
    }
    try {
      if (typeof this.triggerFlowCard === 'function') {
        await this.triggerFlowCard('hvac_controller_fan_speed_changed', { fan_speed: speed }, { fan_speed: speed });
      }
    } catch (e) { /* trigger optional */ }
  }

  /** P3701: RX DP5 fan speed report. */
  _onHvacFanReport(value) {
    let raw = value;
    if (Buffer.isBuffer(raw)) { raw = raw.length ? raw[raw.length - 1] : null; }
    const speed = normalizeHvacFanSpeed(raw);
    if (!speed || speed === this._hvacFanSpeed) { return; }
    this._hvacFanSpeed = speed;
    this._publishHvacFanSpeed(speed).catch(() => undefined);
  }


  async onDeleted() {
    this._destroyed = true;
    try {
      if (this._hvacFanListener && this.tuyaEF00Manager && typeof this.tuyaEF00Manager.removeListener === 'function') {
        this.tuyaEF00Manager.removeListener('dpReport', this._hvacFanListener);
      }
    } catch (e) { /* ignore */ }
    this._hvacFanListener = null;
    await super.onDeleted();
    this.log('Device deleted, cleaning up');
  }

  /**
   * Tuya EF00 time sync fallback (DP (0x24 / decimal) 36)
   * Sends current time with timezone offset for Tuya-native (thermostat / TRV) devices.
   */
  async _tuyaTimeSyncFallback() {
    try {
      const node = this.zclNode || this._zclNode;
      const tuyaCluster = node?.endpoints?.[1]?.clusters?.tuya;
      if (!tuyaCluster) {return;}

      const now = new Date();
      let utcOffset = 0;
      try {
        const tz = this.homey.clock.getTimezone();
        const tzDate = new Date(now.toLocaleString('en-US', { timeZone: tz }));
        utcOffset = Math.round((tzDate - now) / 3600000);
      } catch (e) { /* use UTC */ }

      // Tuya time format: [year-2000, month, day, hour, minute, second, weekday(0=Mon)]
      const payload = Buffer.from([
        now.getFullYear() - 2000,
        now.getMonth() + 1,
        now.getDate(),
        (((now.getHours() + utcOffset) % 24) + 24) % 24,
        now.getMinutes(),
        now.getSeconds(),
        now.getDay() === 0 ? 7 : now.getDay() // Sunday=7 in Tuya format
      ]);

      await tuyaCluster.datapoint({ dp: 36, datatype: 4, data: payload }); // Raw type
      this.log('[TimeSync] Tuya DP36 time sync sent:', payload.toString('hex'));
    } catch (e) {
      this.log('[TimeSync] Tuya fallback failed:', e.message);
    }
  }

}
module.exports = HVACControllerDevice;
return module.exports;
});

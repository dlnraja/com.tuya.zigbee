'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const UnifiedPlugBase = require('../../lib/devices/UnifiedPlugBase');

class PowerMeterDevice extends UnifiedPlugBase {
  // v9.7.3: Standardized Power Meter
  // Inherits hybrid ZCL/Tuya support from UnifiedPlugBase.

  get plugCapabilities() {
    return ['measure_power', 'meter_power', 'measure_voltage', 'measure_current'];
  }

  // P3523 (P3190 port from master): Tuya SPM01V2.5 1P+N meter (_TZE200/_TZE204/_TZE284_iwn0gpzz|TS0601).
  // Z2M/ZHC tuya.ts SPM01V2.5, deCONZ _TZE284_iwn0gpzz_energy_meter.json: DP1 energy /100 kWh, DP102 V /10,
  // DP103 A /1000, DP104 W raw. The meter stops reporting unless polled (Z2M #30506); _TZE200_ needs DP35 enum 1.
  _isSpm01v25() {
    return /^_tze(200|204|284)_iwn0gpzz$/.test(String(this.getSetting('zb_manufacturer_name') || '').toLowerCase());
  }

  // P3440 (P3447 port): Tuya bidirectional energy meter with 150 A clamp (_TZE204/_TZE284_ac0fhfiq|TS0601,
  // Z2M tuya.ts "TS0601_bidirectional_energy meter"): DP1 energy /100 kWh, DP2 produced energy /100 kWh,
  // DP6 phaseVariant3 (V/10, A/1000, W in one raw frame), DP102 energy_flow 0 consuming / 1 producing.
  // It paired as climate_sensor before, so produced (exported) energy never showed.
  _isAc0fhfiq() {
    return /^_tze(204|284|28c1000000|200)_ac0fhfiq$/.test(String(this.getSetting('zb_manufacturer_name') || '').toLowerCase());
  }

  static decodePhaseVariant3(raw) {
    let buf = null;
    if (Buffer.isBuffer(raw)) { buf = raw; }
    else if (typeof raw === 'string' && /^hex:[0-9a-f]+$/i.test(raw.trim())) { buf = Buffer.from(raw.trim().slice(4), 'hex'); }
    else if (typeof raw === 'string' && raw.length >= 8) { try { buf = Buffer.from(raw, 'base64'); } catch (_e) { buf = null; } }
    if (!buf || buf.length < 8) { return null; }
    return {
      voltage: ((buf[0] << 8) | buf[1]) / 10,
      current: ((buf[2] << 16) | (buf[3] << 8) | buf[4]) / 1000,
      power: (buf[5] << 16) | (buf[6] << 8) | buf[7],
    };
  }

  _handleDP(dpId, rawValue) {
    if (this._isAc0fhfiq()) {
      const n = Number(dpId);
      if (n === 6) {
        const r = PowerMeterDevice.decodePhaseVariant3(rawValue);
        if (!r) { this.log('[POWER-METER] P3440 DP6 not a phaseVariant3 frame, skipped'); return; }
        for (const [cap, v] of [['measure_voltage', r.voltage], ['measure_current', r.current], ['measure_power', r.power]]) {
          if (Number.isFinite(v) && this.hasCapability(cap)) { this.safeSetCapabilityValue(cap, v); }
        }
        return;
      }
      if (n === 2) {
        const kwh = Number(Buffer.isBuffer(rawValue) ? rawValue.readUIntBE(0, Math.min(6, rawValue.length)) : rawValue) / 100;
        if (!Number.isFinite(kwh) || kwh < 0) { return; }
        const set = () => {
          if (this.hasCapability('meter_power.exported')) { this.safeSetCapabilityValue('meter_power.exported', kwh); }
        };
        if (!this.hasCapability('meter_power.exported') && typeof this.addCapability === 'function') {
          Promise.resolve(this.addCapability('meter_power.exported'))
            .then(() => require('../../lib/energy/ExportEnergyConfig').ensureExportEnergy(this))
            .then(set).catch(() => {});
        } else { set(); }
        return;
      }
      if (n === 102) {
        this.setStoreValue('p3440_energy_flow', Number(rawValue) === 1 ? 'producing' : 'consuming').catch(() => {});
        return;
      }
    }
    return super._handleDP(dpId, rawValue);
  }

  get dpMappings() {
    if (this._isSpm01v25()) {
      return {
        1: { capability: 'meter_power', divisor: 100 },
        102: { capability: 'measure_voltage', divisor: 10 },
        103: { capability: 'measure_current', divisor: 1000 },
        104: { capability: 'measure_power', divisor: 1 }
      };
    }
    if (this._isAc0fhfiq()) {
      return { 1: { capability: 'meter_power', divisor: 100 } };
    }
    return {
      17: { capability: 'measure_current', smartDivisor: true },
      18: { capability: 'measure_power', smartDivisor: true },
      19: { capability: 'measure_voltage', smartDivisor: true },
      20: { capability: 'meter_power', smartDivisor: true }
    };
  }

  async onNodeInit({ zclNode }) {
    await this._safeInvoke(async () => { // v9.7.3: Unified initialization
      await super.onNodeInit({ zclNode  });
      this.log('[POWER-METER] [OK] v9.7.3 Standardized initialization complete');
      if (this._isSpm01v25()) {this._startSpm01Poll();}
    }, 'onNodeInit');
  }

  async _spm01Query() {
    const mfr = String(this.getSetting('zb_manufacturer_name') || '').toLowerCase();
    try {
      if (mfr.startsWith('_tze200_') && typeof this.sendTuyaCommand === 'function') {
        await this.sendTuyaCommand(35, 1, 'enum');
      } else if (typeof this._sendInitialDataQuery === 'function') {
        await this._sendInitialDataQuery();
      }
    } catch (e) { this.log('[POWER-METER] SPM01 poll failed:', e && e.message); }
  }

  _startSpm01Poll() {
    if (this._spm01Timer) {return;}
    const sec = Math.max(30, Math.min(3600, Number(this.getSetting('spm01_poll_s')) || 60));
    this._spm01Timer = this.homey.setInterval(() => { if (!this._destroyed) {this._spm01Query();} }, sec * 1000);
  }

  _stopSpm01Poll() {
    if (this._spm01Timer) { this.homey.clearInterval(this._spm01Timer); this._spm01Timer = null; }
  }

  async onUninit() {
    this._stopSpm01Poll();
    if (super.onUninit) {await super.onUninit();}
  }

  onDeleted() {
    this._stopSpm01Poll();
    super.onDeleted();
    this.log('Device deleted, cleaning up');
  }
}

module.exports = PowerMeterDevice;
return module.exports;
});

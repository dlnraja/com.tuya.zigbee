'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const { ZigBeeDevice } = require('homey-zigbeedriver');
const { Cluster, ZCLDataTypes } = require('zigbee-clusters');

/**
 * P3594 - NodOn SIN-4-FP-21 pilot-wire heating module (exact couple NodOn|SIN-4-FP-21, read on Bastien's Homey).
 * BEST-EVIDENCE / UNCONFIRMED ON DEVICE. Sources (own implementation, ids only):
 *  - zigbee-herdsman-converters src/lib/nodon.ts + src/devices/nodon.ts (Koenkk, NodOn contributors):
 *    m.onOff({powerOnBehavior: true}), m.electricityMeter({cluster: "metering"}), nodonPilotWire(true):
 *    cluster 0xFC00, manufacturerCode NodOn 0x128B (4747), attribute 0x0000 "mode" uint8 (write), command 0x00
 *    setMode(mode uint8); reporting min 0 / max 120 s; modes off 0, comfort 1, eco 2, frost_protection 3,
 *    comfort_-1 4, comfort_-2 5.
 *  - ZHA zhaquirks/nodon/pilot_wire.py (zigpy): NodOnPilotWireCluster 0xFC00, pilot_wire_mode 0x0000 uint8,
 *    manufacturer id 4747, same enum.
 *  - NodOn official Homey app (com.nodon.app) on Bastien's Homey: fil_pilote (enum), meter_power, measure_power,
 *    button.reset_meter, class heater.
 */
const NODON_MFR = 0x128B;
// WHY: ZCL seMetering scaling; used only when multiplier / divisor cannot be read from the module
const METER_DEFAULTS = { multiplier: 1, divisor: 1000 };
const MODES = ['off', 'comfort', 'eco', 'frost_protection', 'comfort_-1', 'comfort_-2'];
const modeToCode = (m) => { const i = MODES.indexOf(String(m)); return i < 0 ? null : i; };
const codeToMode = (c) => Number.isInteger(c) && c >= 0 && c < MODES.length ? MODES[c] : null;

class NodOnPilotWireCluster extends Cluster {
  static get ID() { return 0xFC00; }
  static get NAME() { return 'nodonPilotWire'; }
  static get ATTRIBUTES() {
    return { mode: { id: 0x0000, type: ZCLDataTypes.uint8, manufacturerId: NODON_MFR } };
  }
  static get COMMANDS() {
    return { setMode: { id: 0x00, manufacturerId: NODON_MFR, args: { mode: ZCLDataTypes.uint8 } } };
  }
}
try { Cluster.addCluster(NodOnPilotWireCluster); } catch (_e) { /* registry merge-by-id (P2931) */ }

class PilotWireNodOnDevice extends ZigBeeDevice {
  // P3594(a): 0xFC00 is not a required manifest cluster (spec 002 native-matrix gate, like P3591 ensureClusters): the
  // instance is found on EP1, or created there at runtime (manufacturer cluster bound to the endpoint, frames routed by NAME).
  _pw() {
    const ep = this.zclNode && this.zclNode.endpoints && this.zclNode.endpoints[1];
    if (!ep) {return null;}
    if (!ep.clusters) {ep.clusters = {};}
    let pw = ep.clusters.nodonPilotWire
      || Object.values(ep.clusters).find((c) => c && c.constructor && c.constructor.ID === 0xFC00) || null;
    if (!pw) {
      try { pw = new NodOnPilotWireCluster(ep); ep.clusters.nodonPilotWire = pw; } catch (_e) { pw = null; }
    }
    return pw;
  }

  _meterFactor() {
    const m = Number(this.getStoreValue('p3594_mult')) || METER_DEFAULTS.multiplier;
    const d = Number(this.getStoreValue('p3594_div')) || METER_DEFAULTS.divisor;
    return m / d;
  }

  async onNodeInit({ zclNode }) {
    // onoff: standard genOnOff (zhc m.onOff), the module relay
    if (this.hasCapability('onoff')) {
      try { this.registerCapability('onoff', 'onOff'); } catch (e) { this.log('[P3594] onoff register soft-fail:', e.message); }
    }
    this.registerCapabilityListener('pilot_wire_mode', async (value) => this.setPilotWireMode(value));
    if (this.hasCapability('button.reset_meter')) {
      this.registerCapabilityListener('button.reset_meter', async () => this.resetMeter());
    }
    const pw = this._pw();
    if (pw && typeof pw.on === 'function') {
      pw.on('attr.mode', (v) => this._onMode(v, 'report'));
    }
    const ep = zclNode && zclNode.endpoints && zclNode.endpoints[1];
    const metering = ep && ep.clusters && ep.clusters.metering;
    if (metering && typeof metering.on === 'function') {
      metering.on('attr.currentSummationDelivered', (v) => this._onEnergy(v));
      metering.on('attr.instantaneousDemand', (v) => this._onPower(v));
    }
    // First init only: bind + reporting (zhc configure), then read back. Bounded, never repeated per boot.
    if (!this.getStoreValue('p3594_configured')) {
      await this._configureOnce(ep).catch((e) => this.log('[P3594] configure soft-fail:', e.message));
    }
    await this._readBack().catch(() => {});
  }

  async _configureOnce(ep) {
    const pw = this._pw();
    try { if (pw && typeof pw.bind === 'function') {await pw.bind();} } catch (_e) { /* soft */ }
    try {
      if (pw && typeof pw.configureReporting === 'function') {
        await pw.configureReporting({ mode: { minInterval: 0, maxInterval: 120, minChange: 0 } });
      }
    } catch (e) { this.log('[P3594] pilot-wire reporting soft-fail:', e.message); }
    const metering = ep && ep.clusters && ep.clusters.metering;
    try {
      if (metering && typeof metering.readAttributes === 'function') {
        const r = await metering.readAttributes(['multiplier', 'divisor']).catch(() => null);
        if (r && Number(r.multiplier) > 0) {await this.setStoreValue('p3594_mult', Number(r.multiplier));}
        if (r && Number(r.divisor) > 0) {await this.setStoreValue('p3594_div', Number(r.divisor));}
      }
      if (metering && typeof metering.configureReporting === 'function') {
        await metering.configureReporting({
          currentSummationDelivered: { minInterval: 60, maxInterval: 3600, minChange: 1 },
          instantaneousDemand: { minInterval: 10, maxInterval: 600, minChange: 1 },
        }).catch((e) => this.log('[P3594] metering reporting soft-fail:', e.message));
      }
    } catch (_e) { /* soft */ }
    await this.setStoreValue('p3594_configured', true).catch(() => {});
  }

  async _readBack() {
    const pw = this._pw();
    if (pw && typeof pw.readAttributes === 'function') {
      const r = await pw.readAttributes(['mode']).catch(() => null);
      if (r && r.mode !== undefined) {this._onMode(r.mode, 'read');}
    }
  }

  _onMode(code, how) {
    const mode = codeToMode(Number(code));
    if (!mode) { this.log('[P3594] unknown pilot-wire code ' + code + ' (' + how + ')'); return; }
    const prev = this.getCapabilityValue('pilot_wire_mode');
    this.setCapabilityValue('pilot_wire_mode', mode).catch(() => {});
    if (prev !== mode && this.driver && typeof this.driver.triggerModeChanged === 'function') {
      this.driver.triggerModeChanged(this, mode, prev);
    }
  }

  _onEnergy(raw) {
    const kwh = Number(raw) * this._meterFactor();
    if (!Number.isFinite(kwh) || kwh < 0) {return;}
    const offset = Number(this.getStoreValue('p3594_meter_offset')) || 0;
    this.setCapabilityValue('meter_power', Math.max(0, Math.round((kwh - offset) * 1000) / 1000)).catch(() => {});
  }

  _onPower(raw) {
    // ZCL instantaneousDemand is kW x multiplier / divisor (zhc fz.metering: x 1000 -> W)
    const w = Number(raw) * this._meterFactor() * 1000;
    if (!Number.isFinite(w) || w < 0 || w > 10000) {return;}
    this.setCapabilityValue('measure_power', Math.round(w * 10) / 10).catch(() => {});
  }

  /** Pilot-wire mode: zhc toZigbee sends command setMode; attribute 0x0000 write is the fallback (declared write: true). */
  async setPilotWireMode(mode) {
    const code = modeToCode(mode);
    if (code === null) {throw new Error('Unknown pilot-wire mode: ' + mode);}
    const pw = this._pw();
    if (!pw) {throw new Error('Pilot-wire cluster 0xFC00 not available on endpoint 1');}
    let ok = false;
    try { if (typeof pw.setMode === 'function') { await pw.setMode({ mode: code }); ok = true; } } catch (e) { this.log('[P3594] setMode failed:', e.message); }
    if (!ok) {
      await pw.writeAttributes({ mode: code });
    }
    this.log('[P3594] pilot-wire mode -> ' + mode + ' (' + code + ')');
    await this.setCapabilityValue('pilot_wire_mode', mode).catch(() => {});
    return true;
  }

  /** WHY: neither ZCL nor zhc has a reset for the metering summation; NodOn's app shows button.reset_meter. App-side offset, no radio write. */
  async resetMeter() {
    const factor = this._meterFactor();
    const ep = this.zclNode && this.zclNode.endpoints && this.zclNode.endpoints[1];
    const metering = ep && ep.clusters && ep.clusters.metering;
    let raw = null;
    try {
      const r = metering && typeof metering.readAttributes === 'function' ? await metering.readAttributes(['currentSummationDelivered']) : null;
      raw = r ? Number(r.currentSummationDelivered) : null;
    } catch (_e) { /* soft */ }
    const absKwh = raw !== null && Number.isFinite(raw) ? raw * factor
      : (Number(this.getCapabilityValue('meter_power')) || 0) + (Number(this.getStoreValue('p3594_meter_offset')) || 0);
    await this.setStoreValue('p3594_meter_offset', absKwh);
    await this.setCapabilityValue('meter_power', 0).catch(() => {});
    this.log('[P3594] meter reset (app-side offset, device counter untouched)');
    return true;
  }
}

PilotWireNodOnDevice.MODES = MODES;
PilotWireNodOnDevice.modeToCode = modeToCode;
PilotWireNodOnDevice.codeToMode = codeToMode;
PilotWireNodOnDevice.NodOnPilotWireCluster = NodOnPilotWireCluster;
module.exports = PilotWireNodOnDevice;
return module.exports;
});

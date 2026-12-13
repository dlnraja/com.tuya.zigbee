'use strict';
// P3593 (dlnraja t1185u/t1186u, 13/12/2026): every metering driver of every app falls back to an
// intelligent [EST] estimate when the real power stays at 0 / absent while a channel is ON.
// Module: lib/metering/EstimatedMeteringFleet.js. Fake device only (no IEEE, no network).
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const F = require('../../lib/metering/EstimatedMeteringFleet');

function fakeDevice({ caps, cls = 'socket', driverId = 'plug_smart', settings = {}, values = {}, store = {} }) {
  const d = {
    log: () => {}, error: () => {}, mainsPowered: true, homey: null,
    driver: { id: driverId }, written: [], settings: Object.assign({ tuya_energy_source: 'default' }, settings),
    values: Object.assign({}, values), store: Object.assign({}, store),
    getCapabilities() { return caps.slice(); },
    hasCapability(c) { return caps.includes(c); },
    getCapabilityValue(c) { return this.values[c]; },
    getClass() { return cls; },
    getSetting(k) { return this.settings[k]; },
    async setSettings(o) { Object.assign(this.settings, o); },
    getStoreValue(k) { return this.store[k]; },
    async setStoreValue(k, v) { this.store[k] = v; },
    async setCapabilityValue(c, v) { this.values[c] = v; this.written.push([c, v]); return true; },
  };
  d.safeSetCapabilityValue = async function (c, v) { return this.setCapabilityValue(c, v); };
  return d;
}
const flush = () => new Promise((r) => setImmediate(r));
async function real(d, cap, v) { await d.safeSetCapabilityValue(cap, v); await flush(); await flush(); }
const PLUG = ['onoff', 'measure_power', 'measure_voltage', 'measure_current', 'meter_power'];

describe('P3593 estimated metering fleet fallback', () => {
  it('zero while ON -> estimate after the hysteresis (3 reports), marked [EST]', async () => {
    let t = 0;
    const d = fakeDevice({ caps: PLUG, values: { onoff: true } });
    const m = F.install(d, { noTimer: true, now: () => t });
    assert.ok(m);
    await real(d, 'measure_power', 0);
    await real(d, 'measure_power', 0);
    assert.strictEqual(m.estimating, false, 'no estimate before the 3rd zero');
    assert.strictEqual(d.values.measure_power, 0);
    await real(d, 'measure_power', 0);
    assert.strictEqual(m.estimating, true);
    assert.strictEqual(d.values.measure_power, 40, 'socket default 40 W (P3067 table)');
    assert.strictEqual(d.values.measure_voltage, 230);
    assert.strictEqual(d.values.measure_current, Math.round(40 / 230 * 1000) / 1000);
    assert.ok(/\[EST\]/.test(d.settings.tuya_energy_source));
    await real(d, 'measure_power', 0);
    assert.strictEqual(d.values.measure_power, 40, 'a real 0 under an active estimate is swallowed (no flicker)');
  });

  it('a real non-zero reading wins immediately', async () => {
    const d = fakeDevice({ caps: PLUG, values: { onoff: true } });
    const m = F.install(d, { noTimer: true });
    for (let i = 0; i < 3; i++) { await real(d, 'measure_power', 0); }
    assert.strictEqual(m.estimating, true);
    await real(d, 'measure_power', 12.5);
    assert.strictEqual(m.estimating, false);
    assert.strictEqual(d.values.measure_power, 12.5);
    assert.strictEqual(d.settings.tuya_energy_source, 'measured');
  });

  it('a proven meter (real W seen once) keeps a real 0 W while ON (nothing plugged in)', async () => {
    const d = fakeDevice({ caps: PLUG, values: { onoff: true }, store: { p3593_real_power_seen: true } });
    const m = F.install(d, { noTimer: true });
    for (let i = 0; i < 6; i++) { await real(d, 'measure_power', 0); }
    assert.strictEqual(m.estimating, false);
    assert.strictEqual(d.values.measure_power, 0);
  });

  it('OFF never gets a fake load; switching OFF leaves the estimate', async () => {
    const d = fakeDevice({ caps: PLUG, values: { onoff: false } });
    const m = F.install(d, { noTimer: true });
    for (let i = 0; i < 5; i++) { await real(d, 'measure_power', 0); }
    assert.strictEqual(m.estimating, false);
    assert.strictEqual(m.estimatedPowerW(), 0);
    d.values.onoff = true;
    for (let i = 0; i < 3; i++) { await real(d, 'measure_power', 0); }
    assert.strictEqual(m.estimating, true);
    await real(d, 'onoff', false);
    assert.strictEqual(d.values.measure_power, 0, 'all channels OFF -> 0 W');
    await real(d, 'measure_power', 0);
    assert.strictEqual(m.estimating, false);
  });

  it('silent ticks while ON count as absent readings (same hysteresis); multi-gang sum', async () => {
    const caps = ['onoff', 'onoff.gang2', 'onoff.gang3', 'onoff.backlight', 'measure_power', 'meter_power'];
    const d = fakeDevice({ caps, driverId: 'switch_3gang', values: { onoff: true, 'onoff.gang2': true, 'onoff.gang3': false, 'onoff.backlight': true } });
    const m = F.install(d, { noTimer: true });
    await m.tick(); await m.tick();
    assert.strictEqual(m.estimating, false);
    await m.tick();
    assert.strictEqual(m.estimating, true);
    assert.strictEqual(d.values.measure_power, 20, '2 gangs ON x 10 W, backlight is not a load');
    d.settings.est_load_gang2 = 60;
    await m.tick();
    assert.strictEqual(d.values.measure_power, 70, 'per-channel load setting');
  });

  it('dimmer / bulb scale by dim level', async () => {
    const d = fakeDevice({ caps: ['onoff', 'dim', 'measure_power'], cls: 'light', driverId: 'bulb_dimmable', values: { onoff: true, dim: 0.5 } });
    const m = F.install(d, { noTimer: true });
    assert.strictEqual(m.estimatedPowerW(), 4, '8 W LED x 0.5');
    const dm = fakeDevice({ caps: ['onoff', 'dim', 'measure_power'], cls: 'light', driverId: 'dimmer_wall_1gang', values: { onoff: true, dim: 0.25 } });
    assert.strictEqual(F.install(dm, { noTimer: true }).estimatedPowerW(), 10, '40 W dimmer x 0.25');
  });

  it('energy integrates the estimated power over time and survives a restart', async () => {
    let t = 0;
    const d = fakeDevice({ caps: PLUG, values: { onoff: true }, settings: { est_load_w: 1000 } });
    const m = F.install(d, { noTimer: true, now: () => t });
    for (let i = 0; i < 3; i++) { await real(d, 'measure_power', 0); }
    assert.strictEqual(d.values.measure_power, 1000);
    for (let i = 0; i < 6; i++) { t += 10 * 60 * 1000; await m.tick(); } // 1 h
    assert.ok(Math.abs(m.kwh - 1) < 1e-6, 'kWh=' + m.kwh);
    assert.strictEqual(d.values.meter_power, 1);
    m.stop(true); await flush();
    assert.ok(Math.abs(d.store.estimated_metering_kwh - 1) < 1e-6);
    const d2 = fakeDevice({ caps: PLUG, values: { onoff: true }, store: d.store });
    const m2 = F.install(d2, { noTimer: true });
    m2.load();
    assert.ok(Math.abs(m2.kwh - 1) < 1e-6, 'kWh restored from store');
    t += 5 * 3600 * 1000; // long gap is capped (no phantom energy)
    await m.tick();
    assert.ok(m.kwh < 1.26, 'gap capped at 15 min');
  });

  it('a real energy counter is never overwritten', async () => {
    const d = fakeDevice({ caps: PLUG, values: { onoff: true } });
    const m = F.install(d, { noTimer: true });
    await real(d, 'meter_power', 3.2);
    for (let i = 0; i < 3; i++) { await real(d, 'measure_power', 0); }
    assert.strictEqual(m.estimating, true);
    assert.strictEqual(d.values.meter_power, 3.2);
  });

  it('per-device disable: enable_power_estimation=false or est_load_w=-1', async () => {
    for (const settings of [{ enable_power_estimation: false }, { est_load_w: -1 }]) {
      const d = fakeDevice({ caps: PLUG, values: { onoff: true }, settings });
      const m = F.install(d, { noTimer: true });
      for (let i = 0; i < 5; i++) { await real(d, 'measure_power', 0); await m.tick(); }
      assert.strictEqual(m.estimating, false);
      assert.strictEqual(d.values.measure_power, 0);
    }
  });

  it('battery devices, sensors and devices without a switchable channel are never estimated', () => {
    assert.strictEqual(F.install(fakeDevice({ caps: ['onoff', 'measure_power', 'measure_battery'] }), { noTimer: true }), null);
    assert.strictEqual(F.install(fakeDevice({ caps: ['measure_voltage', 'measure_temperature'], cls: 'sensor', driverId: 'climate_sensor_2' }), { noTimer: true }), null);
    assert.strictEqual(F.install(fakeDevice({ caps: ['measure_power', 'meter_power'], driverId: 'power_clamp_meter' }), { noTimer: true }), null);
    const d = fakeDevice({ caps: PLUG });
    d._estimatedMetering = {};
    assert.strictEqual(F.install(d, { noTimer: true }), null, 'P3591 estimator owns the device');
  });

  it('thermostat counts as ON only with heating demand', () => {
    const d = fakeDevice({ caps: ['onoff', 'target_temperature', 'measure_temperature', 'measure_power'], cls: 'thermostat', driverId: 'thermostat_tuya_dp', values: { onoff: true, target_temperature: 21, measure_temperature: 22 } });
    const m = F.install(d, { noTimer: true });
    assert.strictEqual(m.estimatedPowerW(), 0);
    d.values.measure_temperature = 19;
    assert.strictEqual(m.estimatedPowerW(), 1000);
  });

  it('coverage: every metering driver with a switchable mains channel reaches a hooked base and has the settings', () => {
    const HOOKED = ['lib/tuya/TuyaZigbeeDevice.js', 'lib/UniversalZigbeeDevice.js', 'lib/tuya-local/TuyaLocalDevice.js', 'lib/ewelink-local/EweLinkLocalDevice.js'];
    // P3593b: bare ZigBeeDevice drivers are covered by the app.js prototype hook (ZigBeeDevice.onInit)
    const protoHook = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8').includes("EstimatedMeteringFleet').installZigBeePrototypeHook()");
    for (const h of HOOKED) {
      const s = fs.readFileSync(path.join(ROOT, h), 'utf8');
      assert.ok(s.includes("EstimatedMeteringFleet').installLater(this)"), h + ' installs the fallback');
      assert.ok(s.includes("EstimatedMeteringFleet').uninstall(this)"), h + ' uninstalls the fallback');
    }
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const byId = new Map(app.drivers.map((d) => [d.id, d]));
    const flat = (st, out = []) => { for (const s of st || []) { if (s && s.children) { flat(s.children, out); } else if (s) { out.push(s.id); } } return out; };
    function reaches(file, seen = new Set(), depth = 0) {
      if (seen.has(file) || depth > 8 || !fs.existsSync(file)) { return false; }
      seen.add(file);
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      if (HOOKED.includes(rel)) { return true; }
      if (protoHook && rel === 'node_modules/homey-zigbeedriver/lib/ZigBeeDevice.js') { return true; }
      const src = fs.readFileSync(file, 'utf8');
      // bare ZigBeeDevice / Homey.Device subclasses: covered when app.js installs the prototype hook
      if (protoHook && /require\(\s*'homey-zigbeedriver'\s*\)/.test(src) && /extends\s+(ZigBeeDevice|ZigBeeLightDevice)\b/.test(src)) { return true; }
      const re = /require\(\s*'(\.{1,2}\/[^']+)'\s*\)/g;
      let mm;
      while ((mm = re.exec(src))) {
        let p = path.resolve(path.dirname(file), mm[1]);
        if (!p.endsWith('.js')) { p = fs.existsSync(p + '.js') ? p + '.js' : path.join(p, 'index.js'); }
        if (!/[\\/](lib|drivers)[\\/]/.test(p)) { continue; }
        if (reaches(p, seen, depth + 1)) { return true; }
      }
      return false;
    }
    let covered = 0;
    for (const id of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      const cp = path.join(ROOT, 'drivers', id, 'driver.compose.json');
      if (!fs.existsSync(cp)) { continue; }
      const j = JSON.parse(fs.readFileSync(cp, 'utf8'));
      const caps = (j.capabilities || []).filter((c) => typeof c === 'string');
      if (!F.METER_CAPS.some((c) => caps.includes(c))) { continue; }
      if (!F.channelsOf(caps).length || caps.includes('measure_battery') || F.defaultLoad(id, j.class).w === null) { continue; }
      assert.ok(reaches(path.join(ROOT, 'drivers', id, 'device.js')), id + ' device class reaches a hooked base');
      // P3080: Wi-Fi TuyaLocalDevice settings come only from the shared localtuya template (defaults apply)
      if (/\bTuyaLocalDevice\)*\s*\{/.test(fs.readFileSync(path.join(ROOT, 'drivers', id, 'device.js'), 'utf8'))) { covered++; continue; }
      const ids = flat((byId.get(id) || {}).settings);
      // stable-v5 (manifest budget 2648768, no slack): no settings UI added; defaults +
      // enable_power_estimation where it already exists. Other branches keep the load setting.
      const stable = app.id === 'com.dlnraja.tuya.zigbee.stable';
      if (!stable) { assert.ok(ids.includes('est_load_w') || ids.includes('est_load_gang1'), id + ' has a load setting'); }
      else { assert.ok(!ids.includes('est_load_w'), id + ' stable: no est_load_w added (budget)'); }
      covered++;
    }
    assert.ok(covered >= 40, 'covered ' + covered);
  });
});

describe('P3593b bare ZigBeeDevice prototype hook', () => {
  it('installZigBeePrototypeHook is exported and app.js installs it', () => {
    assert.strictEqual(typeof F.installZigBeePrototypeHook, 'function');
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    assert.ok(src.includes("EstimatedMeteringFleet').installZigBeePrototypeHook()"));
  });
});

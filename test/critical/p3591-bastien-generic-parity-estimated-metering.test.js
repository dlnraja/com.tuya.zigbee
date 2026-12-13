'use strict';
// P3591 - Bastien Homey (13/12/2026): devices on Homey's generic Zigbee driver
//   eWeLink + CK-TLSR8656-SS5-01(7014) (salon/cuisine TH sensor), _TZ3000_fllyghyj + SNZB-02,
//   _TZ3000_ltt60asa + TS0004 (3x). After re-pairing into our apps each must land on exactly one
//   driver and expose at least what the generic driver showed:
//   TS0004 generic: onoff, measure_power, measure_voltage, measure_current, meter_power (class socket)
//   TH sensors generic: measure_temperature, measure_humidity, measure_battery
// Plus the shared estimate fallback lib/metering/EstimatedMetering.js.
// Sources: Z2M sonoff.ts SNZB-02 (eWeLink CK-TLSR8656-SS5-01(7014) white label), Z2M tuya.ts WSD500A
// (_TZ3000_fllyghyj) and TS0004_switch_module, ZHA ts000x.py Switch_4G_Metering, ZHA issue #1982.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
const { EstimatedMetering, attach } = require(path.join(ROOT, 'lib', 'metering', 'EstimatedMetering.js'));

// Homey-style candidate set: exact byte match on manufacturerName + productId, plus drivers with an
// EMPTY manufacturerName that list the productId (wildcard, repo P2905/P3038 finding).
function candidates(mfr, pid) {
  const out = [];
  for (const d of app.drivers || []) {
    const z = d.zigbee;
    if (!z) { continue; }
    const p = z.productId || [];
    const m = z.manufacturerName || [];
    if (!p.includes(pid)) { continue; }
    if (m.length === 0 || m.includes(mfr)) { out.push({ id: d.id, wildcard: m.length === 0 }); }
  }
  return out;
}
function driver(id) {
  return (app.drivers || []).find((d) => d.id === id);
}

describe('P3591 couple routing (exact couple, one driver)', () => {
  it('eWeLink + CK-TLSR8656-SS5-01(7014) -> climate_sensor only (parentheses included, exact case)', () => {
    const c = candidates('eWeLink', 'CK-TLSR8656-SS5-01(7014)');
    assert.deepStrictEqual(c.map((x) => x.id), ['climate_sensor'], JSON.stringify(c));
  });
  it('_TZ3000_fllyghyj + SNZB-02 -> climate_sensor only', () => {
    const c = candidates('_TZ3000_fllyghyj', 'SNZB-02');
    assert.deepStrictEqual(c.map((x) => x.id), ['climate_sensor'], JSON.stringify(c));
  });
  it('_TZ3000_ltt60asa + TS0004 is claimed exactly by switch_4gang', () => {
    const c = candidates('_TZ3000_ltt60asa', 'TS0004');
    assert.ok(c.some((x) => x.id === 'switch_4gang' && !x.wildcard), JSON.stringify(c));
    assert.deepStrictEqual(c.filter((x) => !x.wildcard).map((x) => x.id), ['switch_4gang']);
  });
  it('no socket/plug wildcard offers the eWeLink TH sensor', () => {
    const c = candidates('eWeLink', 'CK-TLSR8656-SS5-01(7014)');
    assert.ok(!c.some((x) => /plug|socket/.test(x.id)), JSON.stringify(c));
  });
});

describe('P3591 capability parity with Homey generic driver', () => {
  it('climate_sensor exposes temperature, humidity and battery', () => {
    const caps = driver('climate_sensor').capabilities || [];
    for (const c of ['measure_temperature', 'measure_humidity', 'measure_battery']) {
      assert.ok(caps.includes(c), 'climate_sensor missing ' + c);
    }
  });
  it('climate_sensor endpoint exposes 0x0001, 0x0402, 0x0405', () => {
    const cl = driver('climate_sensor').zigbee.endpoints['1'].clusters;
    for (const c of [1, 1026, 1029]) { assert.ok(cl.includes(c), 'cluster ' + c); }
  });
  it('switch_4gang keeps 4 gangs and exposes power, voltage, current, energy', () => {
    const caps = driver('switch_4gang').capabilities || [];
    for (const c of ['onoff', 'onoff.gang2', 'onoff.gang3', 'onoff.gang4',
      'measure_power', 'measure_voltage', 'measure_current', 'meter_power']) {
      assert.ok(caps.includes(c), 'switch_4gang missing ' + c);
    }
  });
  it('switch_4gang endpoint 1 exposes metering 0x0702 and electrical measurement 0x0B04', () => {
    const cl = driver('switch_4gang').zigbee.endpoints['1'].clusters;
    assert.ok(cl.includes(1794), '0x0702');
    assert.ok(cl.includes(2820), '0x0B04');
  });
  it('switch_4gang declares the per-gang estimate settings', () => {
    const ids = [];
    for (const g of driver('switch_4gang').settings || []) {
      if (g.children) { for (const ch of g.children) { ids.push(ch.id); } } else { ids.push(g.id); }
    }
    for (const s of ['est_load_gang1', 'est_load_gang2', 'est_load_gang3', 'est_load_gang4',
      'virtual_voltage', 'enable_power_estimation']) {
      assert.ok(ids.includes(s), 'setting ' + s);
    }
  });
});

function fakeDevice(opts = {}) {
  const caps = opts.caps || ['onoff', 'onoff.gang2', 'onoff.gang3', 'onoff.gang4',
    'measure_power', 'measure_voltage', 'measure_current', 'meter_power'];
  const values = Object.assign({ onoff: false, 'onoff.gang2': false, 'onoff.gang3': false, 'onoff.gang4': false }, opts.values || {});
  const settings = Object.assign({ est_load_gang1: 10, est_load_gang2: 20, est_load_gang3: 30, est_load_gang4: 40 }, opts.settings || {});
  const store = Object.assign({}, opts.store || {});
  const writes = [];
  const clock = { t: 1000000 };
  const d = {
    clock,
    values,
    store,
    writes,
    settings,
    logs: [],
    getCapabilities: () => caps.slice(),
    hasCapability: (c) => caps.includes(c),
    getCapabilityValue: (c) => (c in values ? values[c] : null),
    setCapabilityValue: async (c, v) => { values[c] = v; writes.push([c, v, null]); },
    safeSetCapabilityValue: async (c, v, meta) => { values[c] = v; writes.push([c, v, meta && meta.source]); return true; },
    getSetting: (k) => (k in settings ? settings[k] : undefined),
    getStoreValue: (k) => store[k],
    setStoreValue: async (k, v) => { store[k] = v; },
    log: (...a) => { d.logs.push(a.join(' ')); },
  };
  return d;
}

const HOUR = 3600 * 1000;

describe('P3591 EstimatedMetering (shared estimate fallback)', () => {
  it('zero real power while ON -> estimate = sum of ON gang loads, V nominal, I = P/V', async () => {
    const d = fakeDevice({ values: { onoff: true, 'onoff.gang3': true } });
    const m = new EstimatedMetering(d, { now: () => d.clock.t });
    const mode = await m.reportReal({ power: 0 });
    assert.strictEqual(mode, 'estimated');
    assert.strictEqual(d.values.measure_power, 40);
    assert.strictEqual(d.values.measure_voltage, 230);
    assert.strictEqual(d.values.measure_current, Math.round((40 / 230) * 1000) / 1000);
    assert.ok(d.logs.some((l) => l.includes('[EST]')));
  });

  it('absent readings while ON -> estimate; all OFF -> 0 is kept', async () => {
    const d = fakeDevice({ values: { 'onoff.gang2': true } });
    const m = new EstimatedMetering(d, { now: () => d.clock.t });
    await m.reportReal({ absent: true });
    assert.strictEqual(d.values.measure_power, 20);
    const d2 = fakeDevice();
    const m2 = new EstimatedMetering(d2, { now: () => d2.clock.t });
    await m2.reportReal({ power: 0 });
    assert.strictEqual(d2.values.measure_power, 0, "all OFF: 0 W is the truth");
    assert.ok(d2.writes.filter((w) => w[0] === 'measure_power').every((w) => w[1] === 0));
  });

  it('real non-zero data overrides the estimate immediately; 3 consecutive zeros while ON needed to go back', async () => {
    const d = fakeDevice({ values: { onoff: true } });
    const m = new EstimatedMetering(d, { now: () => d.clock.t });
    await m.reportReal({ power: 0 });
    assert.strictEqual(m.estimating, true);
    assert.strictEqual(await m.reportReal({ power: 57, voltage: 231, current: 0.25 }), 'real');
    assert.strictEqual(m.estimating, false);
    assert.strictEqual(d.values.measure_power, 57);
    assert.strictEqual(d.values.measure_voltage, 231);
    assert.strictEqual(d.values.measure_current, 0.25);
    await m.reportReal({ power: 0 });
    await m.reportReal({ power: 0 });
    assert.strictEqual(m.realActive, true, 'two zeros must not flap back to estimate');
    assert.strictEqual(d.values.measure_power, 0);
    await m.reportReal({ power: 0 });
    assert.strictEqual(m.estimating, true);
    assert.strictEqual(d.values.measure_power, 10);
  });

  it('energy integration over time uses the loads of the interval before a gang change', async () => {
    const d = fakeDevice({ values: { onoff: true, 'onoff.gang4': true } }); // 10 + 40 = 50 W
    const m = new EstimatedMetering(d, { now: () => d.clock.t });
    await m.load();
    m.lastTick = d.clock.t;
    await m.reportReal({ power: 0 });
    d.clock.t += 2 * HOUR; // 50 W * 2 h = 0.1 kWh
    d.values['onoff.gang4'] = false;
    await m.onChannelsChanged();
    assert.ok(Math.abs(m.kwh - 0.1) < 1e-9, 'kwh=' + m.kwh);
    assert.strictEqual(d.values.measure_power, 10);
    d.clock.t += 1 * HOUR; // 10 W * 1 h = 0.01 kWh
    await m.tick();
    assert.ok(Math.abs(m.kwh - 0.11) < 1e-9, 'kwh=' + m.kwh);
    assert.strictEqual(d.values.meter_power, 0.11);
  });

  it('persistence across restarts (store)', async () => {
    const d = fakeDevice({ values: { onoff: true } });
    const m = new EstimatedMetering(d, { now: () => d.clock.t });
    await m.load();
    m.lastTick = d.clock.t;
    await m.reportReal({ power: 0 });
    d.clock.t += 5 * HOUR;
    await m.stop();
    assert.ok(Math.abs(d.store.estimated_metering_kwh - 0.05) < 1e-9, JSON.stringify(d.store));
    const d2 = fakeDevice({ values: { onoff: true }, store: Object.assign({}, d.store) });
    const m2 = new EstimatedMetering(d2, { now: () => d2.clock.t });
    await m2.load();
    assert.ok(Math.abs(m2.kwh - 0.05) < 1e-9);
  });

  it('disable setting enable_power_estimation=false -> no estimate written', async () => {
    const d = fakeDevice({ values: { onoff: true }, settings: { enable_power_estimation: false } });
    const m = new EstimatedMetering(d, { now: () => d.clock.t });
    await m.reportReal({ power: 0 });
    await m.tick();
    assert.strictEqual(m.estimating, false);
    assert.ok(!d.writes.some((w) => w[2] === 'estimated'));
  });

  it('custom per-gang load settings and nominal voltage are honoured', async () => {
    const d = fakeDevice({ values: { onoff: true, 'onoff.gang2': true }, settings: { est_load_gang1: 5, est_load_gang2: 7, virtual_voltage: 120 } });
    const m = new EstimatedMetering(d, { now: () => d.clock.t });
    await m.reportReal({ absent: true });
    assert.strictEqual(d.values.measure_power, 12);
    assert.strictEqual(d.values.measure_voltage, 120);
    assert.strictEqual(d.values.measure_current, 0.1);
  });

  it('attach is idempotent and never adds or removes capabilities', async () => {
    const d = fakeDevice({ caps: ['onoff'] , values: { onoff: true } });
    let added = 0; let removed = 0;
    d.addCapability = async () => { added++; };
    d.removeCapability = async () => { removed++; };
    const a = attach(d);
    assert.strictEqual(attach(d), a);
    await a.reportReal({ power: 0 });
    assert.strictEqual(added, 0);
    assert.strictEqual(removed, 0);
    assert.deepStrictEqual(a.channels.map((c) => c.capability), ['onoff']);
  });
});

describe('P3591 switch_4gang optional metering wiring', () => {
  const M = require(path.join(ROOT, 'lib', 'energy', 'Switch4GangOptionalMetering.js'));
  it('targets only the TS0004 switch-module family', () => {
    const mk = (mfr, pid) => ({ getSetting: (k) => ({ zb_manufacturer_name: mfr, zb_model_id: pid })[k], getData: () => ({}) });
    assert.strictEqual(M.isTarget(mk('_TZ3000_ltt60asa', 'TS0004')), true);
    assert.strictEqual(M.isTarget(mk('_TZ3000_other', 'TS0004')), false);
  });
  it('creates 0x0B04 / 0x0702 cluster instances on EP1 when missing', () => {
    const z = { endpoints: { 1: { clusters: {} } } };
    const c = M.ensureClusters(z);
    assert.ok(c.elec, 'electrical cluster');
    assert.ok(c.meter, 'metering cluster');
  });
  it('start() is a no-op for other couples', async () => {
    const d = fakeDevice();
    d.getSetting = (k) => ({ zb_manufacturer_name: '_TZ3000_other', zb_model_id: 'TS0004' })[k];
    d.getData = () => ({});
    assert.strictEqual(await M.start(d, { endpoints: { 1: { clusters: {} } } }), null);
  });
});

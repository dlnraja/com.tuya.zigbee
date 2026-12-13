'use strict';
// P3594 - Bastien capability floor (dlnraja 13/12/2026 21:57): after re-pairing, our app must expose AT LEAST every
// capability Bastien's paired devices show in other apps / Homey's generic Zigbee driver (live read-only capture of his
// Homey, 13/12 ~21:59), in addition to what our app already does. Somfy TaHoma (io-homecontrol, cloud) is not Zigbee.
// NodOn SIN-4-FP-21 sources: zhc src/lib/nodon.ts + src/devices/nodon.ts (Koenkk), ZHA zhaquirks/nodon/pilot_wire.py (zigpy).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

// couple -> [our driver, floor capabilities (generic driver / other app), class or null]
const FLOOR = [
  ['_TZ3000_ltt60asa', 'TS0004', 'switch_4gang', ['onoff', 'meter_power', 'measure_power', 'measure_voltage', 'measure_current'], null],
  ['_TZ3000_fllyghyj', 'SNZB-02', 'climate_sensor', ['measure_temperature', 'measure_humidity', 'measure_battery'], 'sensor'],
  ['eWeLink', 'CK-TLSR8656-SS5-01(7014)', 'climate_sensor', ['measure_temperature', 'measure_humidity', 'measure_battery'], 'sensor'],
  ['HOBEIAN', 'ZG-301Z', 'switch_1gang', ['onoff', 'power_on_behavior'], null],
  ['_TZ3000_vsxvaj9i', 'TS0043', 'button_wireless_3', ['button.1', 'button.2', 'button.3', 'measure_battery'], 'button'],
  ['NodOn', 'SIN-4-FP-21', 'pilot_wire_nodon', ['pilot_wire_mode', 'meter_power', 'measure_power', 'button.reset_meter', 'onoff'], 'heater'],
];
const MODES = ['off', 'comfort', 'eco', 'frost_protection', 'comfort_-1', 'comfort_-2'];

const fromCompose = () => fs.readdirSync(path.join(ROOT, 'drivers')).map((id) => {
  const f = path.join(ROOT, 'drivers', id, 'driver.compose.json');
  if (!fs.existsSync(f)) { return null; }
  const c = JSON.parse(fs.readFileSync(f, 'utf8'));
  return c.zigbee ? { id, cls: c.class, caps: c.capabilities || [], mfr: c.zigbee.manufacturerName || [], pid: c.zigbee.productId || [] } : null;
}).filter(Boolean);
const fromApp = () => (readJson('app.json').drivers || []).filter((d) => d.zigbee)
  .map((d) => ({ id: d.id, cls: d.class, caps: d.capabilities || [], mfr: d.zigbee.manufacturerName || [], pid: d.zigbee.productId || [] }));
const cands = (list, m, p) => list.filter((d) => d.pid.includes(p)
  && (d.mfr.length === 0 || d.mfr.map((x) => String(x).toLowerCase()).includes(m.toLowerCase())));

describe('P3594 Bastien capability floor per couple (compose + app.json)', () => {
  for (const [label, load] of [['compose', fromCompose], ['app.json', fromApp]]) {
    it(label + ': each couple resolves to exactly its driver, wildcards included', () => {
      const list = load();
      for (const [m, p, want] of FLOOR) { assert.deepStrictEqual(cands(list, m, p).map((d) => d.id), [want], m + '|' + p); }
    });
    it(label + ': the driver declares every floor capability and the right class', () => {
      const list = load();
      for (const [m, p, want, caps, cls] of FLOOR) {
        const d = list.find((x) => x.id === want);
        for (const c of caps) { assert.ok(d.caps.includes(c), m + '|' + p + ' -> ' + want + ' missing ' + c); }
        if (cls) { assert.strictEqual(d.cls, cls, want + ' class'); }
      }
    });
  }
  it('switch_4gang keeps one onoff per gang next to the metering floor (generic shows 1 onoff, ours 4)', () => {
    const c = readJson('drivers/switch_4gang/driver.compose.json');
    for (const k of ['onoff', 'onoff.gang2', 'onoff.gang3', 'onoff.gang4']) { assert.ok(c.capabilities.includes(k), k); }
  });
});

describe('P3594 NodOn SIN-4-FP-21 pilot-wire driver (best-evidence, unconfirmed on device)', () => {
  it('pilot_wire_mode capability: 6 values in zhc / ZHA code order, setable enum, in compose and app.json', () => {
    const c = readJson('.homeycompose/capabilities/pilot_wire_mode.json');
    const a = readJson('app.json').capabilities.pilot_wire_mode;
    for (const x of [c, a]) {
      assert.strictEqual(x.type, 'enum'); assert.strictEqual(x.setable, true); assert.strictEqual(x.getable, true);
      assert.deepStrictEqual(x.values.map((v) => v.id), MODES);
      assert.ok(x.title.en && x.title.fr);
    }
  });
  it('zigbee manifest: exact couple, metering + onOff on EP1, 0xFC00 bound but not required (runtime), reset meter is a maintenance action', () => {
    const c = readJson('drivers/pilot_wire_nodon/driver.compose.json');
    assert.deepStrictEqual(c.zigbee.manufacturerName, ['NodOn']);
    assert.deepStrictEqual(c.zigbee.productId, ['SIN-4-FP-21']);
    for (const id of [6, 1794]) { assert.ok(c.zigbee.endpoints['1'].clusters.includes(id), String(id)); }
    const a = readJson('app.json').drivers.find((d) => d.id === 'pilot_wire_nodon');
    for (const z of [c.zigbee, a.zigbee]) {
      assert.ok(!z.endpoints['1'].clusters.includes(64512), 'non-native 0xFC00 must not be a required pairing cluster');
      assert.ok(z.endpoints['1'].bindings.includes(64512));
    }
    assert.strictEqual(c.capabilitiesOptions['button.reset_meter'].maintenanceAction, true);
  });
  it('flow cards: mode changed trigger, mode is condition, set mode + reset meter actions', () => {
    const f = readJson('drivers/pilot_wire_nodon/driver.flow.compose.json');
    assert.ok(f.triggers.some((x) => x.id === 'pilot_wire_nodon_mode_changed'));
    const cond = f.conditions.find((x) => x.id === 'pilot_wire_nodon_mode_is');
    assert.deepStrictEqual(cond.args[0].values.map((v) => v.id), MODES);
    const set = f.actions.find((x) => x.id === 'pilot_wire_nodon_set_mode');
    assert.deepStrictEqual(set.args[0].values.map((v) => v.id), MODES);
    assert.ok(f.actions.some((x) => x.id === 'pilot_wire_nodon_reset_meter'));
  });

  const Dev = require(path.join(ROOT, 'drivers', 'pilot_wire_nodon', 'device.js'));
  const proto = Dev.prototype;
  function fake({ setModeThrows = false, summation = 5000, store = {} } = {}) {
    const sent = []; const caps = {};
    const pw = {
      constructor: { ID: 0xFC00 },
      setMode: async (a) => { if (setModeThrows) { throw new Error('UNSUP_MANUF_CLUSTER_COMMAND'); } sent.push(['setMode', a.mode]); },
      writeAttributes: async (a) => { sent.push(['write', a.mode]); },
    };
    const d = {
      zclNode: { endpoints: { 1: { clusters: { nodonPilotWire: pw, metering: { readAttributes: async () => ({ currentSummationDelivered: summation }) } } } } },
      getStoreValue: (k) => store[k], setStoreValue: async (k, v) => { store[k] = v; },
      getCapabilityValue: (k) => (k in caps ? caps[k] : null), setCapabilityValue: async (k, v) => { caps[k] = v; },
      log: () => {}, sent, caps, store,
    };
    for (const k of ['_pw', '_meterFactor', 'setPilotWireMode', 'resetMeter', '_onMode', '_onEnergy', '_onPower']) { d[k] = proto[k]; }
    return d;
  }
  it('0xFC00 runtime access: found on EP1 when exposed, created on an EP1 without it, mode still sent through it', async () => {
    const shown = fake();
    const pre = shown.zclNode.endpoints[1].clusters.nodonPilotWire;
    assert.strictEqual(shown._pw(), pre);
    const ep = { clusters: {} };
    const d = fake(); d.zclNode = { endpoints: { 1: ep } };
    const pw = d._pw();
    assert.ok(pw instanceof Dev.NodOnPilotWireCluster);
    assert.strictEqual(pw.constructor.ID, 0xFC00);
    assert.strictEqual(ep.clusters.nodonPilotWire, pw);
    assert.strictEqual(d._pw(), pw, 'created once, then reused');
    assert.strictEqual(typeof pw.setMode, 'function');
    assert.strictEqual(typeof pw.readAttributes, 'function');
    const sent = [];
    Object.defineProperty(pw, 'setMode', { value: async (x) => { sent.push(x.mode); }, configurable: true });
    await d.setPilotWireMode('comfort');
    assert.deepStrictEqual(sent, [1]);
    assert.strictEqual(d.caps.pilot_wire_mode, 'comfort');
    const none = fake(); none.zclNode = { endpoints: {} };
    assert.strictEqual(none._pw(), null);
  });
  it('mode codec matches zhc / ZHA exactly (off 0 .. comfort_-2 5), unknown codes ignored', () => {
    MODES.forEach((m, i) => { assert.strictEqual(Dev.modeToCode(m), i); assert.strictEqual(Dev.codeToMode(i), m); });
    assert.strictEqual(Dev.codeToMode(6), null); assert.strictEqual(Dev.modeToCode('boost'), null);
    assert.strictEqual(Dev.NodOnPilotWireCluster.ID, 0xFC00);
    assert.strictEqual(Dev.NodOnPilotWireCluster.ATTRIBUTES.mode.manufacturerId, 4747);
    assert.strictEqual(Dev.NodOnPilotWireCluster.COMMANDS.setMode.manufacturerId, 4747);
    assert.strictEqual(Dev.NodOnPilotWireCluster.COMMANDS.setMode.id, 0);
  });
  it('set mode sends command setMode (zhc toZigbee), attribute write only as fallback', async () => {
    const d = fake();
    await d.setPilotWireMode('eco');
    assert.deepStrictEqual(d.sent, [['setMode', 2]]); assert.strictEqual(d.caps.pilot_wire_mode, 'eco');
    const e = fake({ setModeThrows: true });
    await e.setPilotWireMode('frost_protection');
    assert.deepStrictEqual(e.sent, [['write', 3]]);
    await assert.rejects(() => d.setPilotWireMode('boost'));
  });
  it('metering: kWh = summation x mult / div, W = demand x mult / div x 1000, reset is an app-side offset', async () => {
    const d = fake({ store: { p3594_mult: 1, p3594_div: 1000 } });
    d._onEnergy(443366); assert.strictEqual(d.caps.meter_power, 443.366);
    d._onPower(1500); assert.strictEqual(d.caps.measure_power, 1500);
    d._onPower(0); assert.strictEqual(d.caps.measure_power, 0);
    const r = fake({ summation: 443366, store: { p3594_mult: 1, p3594_div: 1000 } });
    await r.resetMeter();
    assert.strictEqual(r.caps.meter_power, 0);
    r._onEnergy(444366); assert.strictEqual(r.caps.meter_power, 1);
  });
});

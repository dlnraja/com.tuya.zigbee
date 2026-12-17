'use strict';
/**
 * P3438 - forum 140352 sweep #2275-#2286.
 *  - #2277 TFD_Home: TS020C PIR, manufacturer typed "TZ33500n8vj4qkh" in the post. The published
 *    TS020C couple with that suffix is _TZ3250_n8vj4qkh (ZHA quirks issue #5709, 2026-11-21: custom
 *    EnchantedDevice quirk confirmed working). It was in no driver, so it could not pair as a PIR.
 *    TS020C only reports after the Tuya magic packet (Z2M tuyaBase configureMagicPacket, ZHA
 *    EnchantedDevice): sent once on wake, never on a timer.
 *  - #2270 Arve_Vang1: FrankEver FK_V02 read-only status. The `maintenanceActions` manifest key is
 *    not an SDK feature (stripped at publish by P3342), so "refresh_status" was unreachable. A flow
 *    action now calls refreshValveStatus (dataQuery only, no DP1).
 */
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const flush = () => new Promise((r) => setImmediate(r));

describe('P3438 TS020C _TZ3250_n8vj4qkh (forum 140352 #2277)', () => {
  it('pir_sensor_2 lists the couple with its case forms, TS020C kept, int1a7ht untouched', () => {
    const z = readJson('drivers/pir_sensor_2/driver.compose.json').zigbee;
    for (const m of ['_TZ3250_n8vj4qkh', '_tz3250_n8vj4qkh', '_TZ3250_int1a7ht']) {
      assert.ok(z.manufacturerName.includes(m), m);
    }
    assert.ok(z.productId.includes('TS020C'));
  });

  it('no other driver claims the new manufacturer', () => {
    const drivers = fs.readdirSync(path.join(ROOT, 'drivers'));
    const owners = drivers.filter((id) => {
      const f = path.join(ROOT, 'drivers', id, 'driver.compose.json');
      if (!fs.existsSync(f)) { return false; }
      const m = (JSON.parse(fs.readFileSync(f, 'utf8')).zigbee || {}).manufacturerName || [];
      return m.some((x) => String(x).toLowerCase() === '_tz3250_n8vj4qkh');
    });
    assert.deepStrictEqual(owners, ['pir_sensor_2']);
  });

  it('both TS020C couples are sacred-pinned on pir_sensor_2 so publish compaction keeps them', () => {
    const pins = readJson('config/architecture/publish-sacred-keep-couples.json').couples;
    for (const mfr of ['_TZ3250_n8vj4qkh', '_TZ3250_int1a7ht']) {
      const p = pins.find((c) => c.mfr === mfr && c.pid === 'TS020C');
      assert.ok(p, mfr);
      assert.strictEqual(p.driverId, 'pir_sensor_2');
    }
  });

  it('the new couple carries its external source in the SSOT', () => {
    const c = readJson('data/ssot/couple-sources.json').couples['_tz3250_n8vj4qkh|TS020C'];
    assert.ok(c);
    assert.ok(c.sources.some((s) => /zha-device-handlers\/issues\/5709/.test(s.url)));
  });

  it('magic packet goes out once on wake for TS020C only, never for other pids', async () => {
    const Rx = require('../../lib/zigbee/Ts020cRx');
    const reads = [];
    const basic = { readAttributes: async (a) => { reads.push(a); return { manufacturerName: 'x', modelId: 'TS020C' }; }, writeAttributes: async () => ({}) };
    const mk = (pid) => ({
      log: () => {}, getData: () => ({ productId: pid }), getSetting: () => undefined,
      getStoreValue: () => undefined, setStoreValue: async () => {},
      zclNode: { endpoints: { 1: { clusters: { basic } } } },
    });
    const d = mk('TS020C');
    assert.strictEqual(Rx.noteWake(d, d.zclNode, 'ias'), true);
    await flush(); await flush();
    assert.strictEqual(reads.length, 1, 'one genBasic magic read');
    assert.ok(reads[0].includes(0xfffe));
    assert.strictEqual(Rx.noteWake(d, d.zclNode, 'dp'), false, 'no second handshake in the same run');
    const other = mk('TS0202');
    assert.strictEqual(Rx.noteWake(other, other.zclNode, 'ias'), false);
    await flush();
    assert.strictEqual(reads.length, 1);
  });
});

describe('P3438 water_valve_smart read-only refresh flow action (forum 140352 #2270)', () => {
  it('flow action exists and the driver registers it to refreshValveStatus', async () => {
    const flow = readJson('drivers/water_valve_smart/driver.flow.compose.json');
    const card = flow.actions.find((a) => a.id === 'water_valve_smart_refresh_status');
    assert.ok(card);
    assert.deepStrictEqual(card.args, []);
    const Module = require('module');
    const orig = Module._load;
    Module._load = function load(req, parent, isMain) {
      if (req === 'homey-zigbeedriver') { return { ZigBeeDriver: class {} }; }
      return orig.call(this, req, parent, isMain);
    };
    let Driver;
    try { Driver = require('../../drivers/water_valve_smart/driver'); } finally { Module._load = orig; }
    const listeners = {};
    const drv = Object.create(Driver.prototype);
    drv.log = () => {}; drv.error = () => {};
    drv.homey = { flow: { getActionCard: (id) => ({ registerRunListener: (fn) => { listeners[id] = fn; } }) } };
    drv._registerFlowCards();
    assert.strictEqual(typeof listeners.water_valve_smart_refresh_status, 'function');
    let called = 0;
    const ok = await listeners.water_valve_smart_refresh_status({ device: { refreshValveStatus: async () => { called++; return true; } } });
    assert.strictEqual(ok, true);
    assert.strictEqual(called, 1);
  });

  it('refreshValveStatus sends a dataQuery only (no DP1 open/close)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/water_valve_smart/device.js'), 'utf8');
    const start = src.indexOf('async refreshValveStatus()');
    assert.ok(start > 0);
    const body = src.slice(start, src.indexOf('\n  }\n', start));
    assert.ok(/requestAllDPs\(\{ readOnly: true, awake: true \}\)/.test(body));
    assert.ok(!/sendDP|sendEf00DpMaxFallback|setValve/.test(body));
  });
});

describe('P3438 ir_remote connectivity survives the P2487 re-inject', () => {
  it('re-inject keeps connectivity as an array (P3415 gate) and the compose declares it', () => {
    const src = fs.readFileSync(path.join(ROOT, 'tools/ci/re-inject-manual-fixes.js'), 'utf8');
    assert.ok(!/delete j\.connectivity/.test(src), 'connectivity must not be deleted');
    const j = readJson('drivers/ir_remote/driver.compose.json');
    assert.ok(Array.isArray(j.connectivity));
    assert.ok(!j.connectivity.includes('zigbee'));
    assert.strictEqual(j.zigbee, undefined);
  });
});

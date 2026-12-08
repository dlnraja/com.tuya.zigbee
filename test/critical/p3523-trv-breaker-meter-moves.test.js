'use strict';
// P3523 - exact couples leave climate_sensor for the driver master already uses, with master's DP maps ported:
//  - ME168 TRV  _TZE200_4aijvczq / _r5ksy7qo / _ybsqljjg |TS0601 -> device_radiator_valve (zhc avatto.ts ME168_AVATTO)
//  - SUTON STB3L-125-ZJ breaker _TZE200/_TZE204/_TZE284_wbhaespm |TS0601 -> smart_breaker (zhc tuya.ts)
//  - SPM01V2.5 meter _TZE200/_TZE204/_TZE284_iwn0gpzz |TS0601 -> power_meter (zhc tuya.ts)
// Standard Homey classes / capabilities are kept (HomeKit / Siri compatible).
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const rd = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const lc = (a) => new Set((a || []).map((x) => String(x).toLowerCase()));
const MOVES = {
  device_radiator_valve: ['_tze200_4aijvczq', '_tze200_r5ksy7qo', '_tze200_ybsqljjg'],
  smart_breaker: ['_tze200_wbhaespm', '_tze204_wbhaespm', '_tze284_wbhaespm'],
  power_meter: ['_tze200_iwn0gpzz', '_tze204_iwn0gpzz', '_tze284_iwn0gpzz'],
};
const STD_CLASSES = ['thermostat', 'socket', 'sensor', 'other', 'light', 'heater', 'airconditioning'];

describe('P3523 climate_sensor -> TRV / breaker / meter (exact makers, |TS0601)', () => {
  it('each maker sits on its driver (compose + app.json) and not on climate_sensor', () => {
    const app = rd('app.json');
    const drv = (id) => app.drivers.find((d) => d.id === id);
    for (const [target, ids] of Object.entries(MOVES)) {
      for (const [t, c] of [
        [rd(`drivers/${target}/driver.compose.json`), rd('drivers/climate_sensor/driver.compose.json')],
        [drv(target), drv('climate_sensor')],
      ]) {
        assert.ok(t.zigbee.productId.includes('TS0601'), `${target} lacks TS0601`);
        const tm = lc(t.zigbee.manufacturerName); const cm = lc(c.zigbee.manufacturerName);
        for (const m of ids) { assert.ok(tm.has(m), `${m} missing on ${target}`); assert.ok(!cm.has(m), `${m} still on climate_sensor`); }
      }
    }
  });

  it('standard Homey classes and capabilities are untouched', () => {
    for (const target of Object.keys(MOVES)) {
      const z = rd(`drivers/${target}/driver.compose.json`);
      assert.ok(STD_CLASSES.includes(z.class), `${target} class ${z.class}`);
      assert.ok(Array.isArray(z.capabilities) && z.capabilities.length > 0);
    }
    assert.ok(rd('drivers/power_meter/driver.compose.json').capabilities.includes('measure_power'));
    assert.ok(rd('drivers/device_radiator_valve/driver.compose.json').capabilities.includes('target_temperature'));
  });

  it('curated removal + evidence exist for every exact couple', () => {
    const rem = rd('config/architecture/curated-couple-removals.json').removals.filter((r) => r.driver === 'climate_sensor');
    const removed = lc(rem.flatMap((r) => r.mfr || []));
    const ev = new Set(rd('data/couple-removal-evidence.json').entries.map((e) => e.couple.toLowerCase()));
    for (const ids of Object.values(MOVES)) {
      for (const m of ids) { assert.ok(removed.has(m), `${m} not in curated removals`); assert.ok(ev.has(`${m}|ts0601`), `${m}|TS0601 evidence`); }
    }
  });

  const SCRIPT = `
const Module = require('module');
const orig = Module._load;
Module._load = function (r, ...a) {
  if (r === 'homey') { class B {} return { Device: B, Driver: B, App: B, SimpleClass: B, __: (k) => k }; }
  return orig.call(this, r, ...a);
};
const T = require(require('path').resolve('drivers/device_radiator_valve/device.js'));
const d = (C, n) => Object.getOwnPropertyDescriptor(C.prototype, n).get;
const run = (mfr) => {
  const self = { _resolveMfr: () => mfr };
  self.dpProfile = d(T, 'dpProfile').call(self);
  Object.defineProperty(self, 'dpProfile', { value: self.dpProfile });
  const m = d(T, 'dpMappings').call(self);
  const g = (k) => m[k] || {};
  return [self.dpProfile, g(4).capability, g(4).divisor || null, g(5).capability || null, g(5).divisor || null, g(6).capability || null,
    g(15).capability || g(15).type, g(15).transform ? g(15).transform(0) : null, g(101).type || g(101).capability];
};
console.log(JSON.stringify({ me168: ['_TZE200_4aijvczq', '_TZE200_YBSQLJJG', '_tze200_r5ksy7qo'].map(run),
  me167: run('_TZE200_rxq4iti9'), std: run('_TZE200_abcdefgh') }));
`;
  const r = spawnSync(process.execPath, ['-e', SCRIPT], { cwd: ROOT, encoding: 'utf8' });
  it('ME168 rides the ME167 core and reads DP15 as window state; other TRVs keep their maps', () => {
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}');
    for (const row of out.me168) {
      assert.deepStrictEqual(row, ['me167', 'target_temperature', 10, 'measure_temperature', 10, 'measure_battery', 'window_open', true, 'comfort_temp']);
    }
    assert.deepStrictEqual(out.me167.slice(0, 7), ['me167', 'target_temperature', 10, 'measure_temperature', 10, 'measure_battery', 'measure_battery']);
    assert.strictEqual(out.me167[8], 'eco_mode');
    assert.strictEqual(out.std[0], 'standard');
  });

  it('routing hints name device_radiator_valve / TS0601 for ME168', () => {
    const fp = rd('lib/tuya/fingerprints.json');
    const mfs = rd('data/mfs_db.json').devices || rd('data/mfs_db.json');
    for (const t of ['4aijvczq', 'r5ksy7qo', 'ybsqljjg']) {
      const k = `_TZE200_${t.toUpperCase()}`;
      assert.strictEqual(fp[k].driverId, 'device_radiator_valve', k);
      assert.deepStrictEqual(fp[k].modelIds, ['TS0601']);
      assert.strictEqual(rd(`lib/tuya/fp-shards/TZE200_${t[0]}.json`)[k].driverId, 'device_radiator_valve', k);
      assert.strictEqual(mfs[`_tze200_${t}`].driverHint, 'device_radiator_valve');
    }
  });

  it('smart_breaker maps DP1 energy, DP9 fault, DP16 switch and phase structs for the exact wbhaespm makers only', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/smart_breaker/device.js'), 'utf8');
    const re = /_isSutonStb3l\(\) \{\s*return (\/.*\/)\.test/.exec(src);
    assert.ok(re, '_isSutonStb3l missing');
    const rx = new RegExp(re[1].slice(1, -1));
    assert.ok(rx.test('_tze204_wbhaespm') && rx.test('_tze200_wbhaespm') && !rx.test('_tze204_wbhaespmx') && !rx.test('_tze100_wbhaespm'));
    assert.ok(src.includes('this._isToqcb280() || this._isSutonStb3l()'));
    const blk = src.slice(src.indexOf('if (this._isSutonStb3l())'), src.indexOf('TOWSMR1-40 RCBO uses'));
    for (const t of ["1: { capability: 'meter_power', divisor: 100 }", '9:', "16: { capability: 'onoff'"]) { assert.ok(blk.includes(t), t); }
  });

  it('power_meter maps SPM01V2.5 DP1/102/103/104 for the exact iwn0gpzz makers only and stops its poll', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/power_meter/device.js'), 'utf8');
    assert.ok(/_tze\(200\|204\|284\)_iwn0gpzz\$/.test(src));
    for (const dp of ["1: { capability: 'meter_power', divisor: 100 }", '102:', '103:', '104:']) { assert.ok(src.includes(dp), dp); }
    assert.ok(src.includes('clearInterval') && src.includes('_stopSpm01Poll'));
  });
});

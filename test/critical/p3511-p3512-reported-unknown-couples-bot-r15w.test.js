'use strict';
// P3511 (GH#693 / GH#686 / GH#683): three couples listed in their source driver paired as
// "Unknown Zigbee device" on Test. Replaying the publish compaction (compact + TS0601 top-up +
// sourced pass, prepare-publish order) showed each couple absent from the payload Athom receives.
// Fix: sacred-keep pins + reported-couples ledger (tools/ci/reported-couples-publish-survival.js).
// Sources: zhc tuya.ts TS0601_air_quality_sensor_3 (_TZE204_vw5ufrvc), zhc hobeian.ts ZG-204ZV
// (_TZE200_rhgsbacq), SmartThings obmaz zigbee-tuya-button (_TZ3000_kt7obmnn / TS0042).
// P3512 (GH#694): Beok BOT-R15W _TZE284_agcxaw3f fell to TRV Profile A (setpoint TX on DP3, mode on
// DP2 enum). zhc tuya.ts BOT-R15W: DP1 system mode bool, DP2 setpoint /10, DP3 local temp /10,
// DP9 child lock, DP101 running state, DP102 frost, DP113 battery.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const COUPLES = [
  ['_TZE204_vw5ufrvc', 'TS0601', 'air_quality_co2', 'GH#693'],
  ['_TZ3000_kt7obmnn', 'TS0042', 'button_wireless_2', 'GH#686'],
  ['_TZE200_rhgsbacq', 'TS0601', 'presence_sensor_radar', 'GH#683'],
];

function trv(mfr) {
  const Dev = require('../../drivers/device_radiator_valve/device');
  const d = Object.create(Dev.prototype);
  const sent = [];
  const listeners = {};
  d.log = () => {}; d.error = () => {};
  d.getSetting = (k) => k === 'zb_manufacturer_name' ? mfr : undefined;
  d.getStoreValue = () => undefined;
  d.setStoreValue = async () => {};
  d.getData = () => ({});
  d.hasCapability = (c) => ['target_temperature', 'thermostat_mode', 'button_child_lock', 'onoff'].includes(c);
  d.registerCapabilityListener = (c, fn) => { listeners[c] = fn; };
  d._sendTuyaDP = async (dp, value, type) => { sent.push([dp, value, type]); return true; };
  return { d, sent, listeners };
}

describe('P3511 reported Unknown couples survive publish compaction', () => {
  it('each exact couple is in its source driver, pinned and in the reported ledger', () => {
    const pins = read('config/architecture/publish-sacred-keep-couples.json').couples;
    const reported = read('data/leads/reported-couples.json').couples;
    for (const [mfr, pid, driverId, gh] of COUPLES) {
      const z = read(`drivers/${driverId}/driver.compose.json`).zigbee;
      assert.ok(z.manufacturerName.includes(mfr), `${mfr} in ${driverId}`);
      assert.ok(z.productId.includes(pid), `${pid} in ${driverId}`);
      assert.ok(pins.some((c) => c.mfr === mfr && c.pid === pid && c.driverId === driverId), `pin ${mfr}`);
      assert.ok(reported.some((c) => c.mfr === mfr && c.pid === pid && c.source.includes(gh)), `ledger ${mfr}`);
    }
  });
});

describe('P3512 GH#694 Beok BOT-R15W on device_radiator_valve', () => {
  it('exact couple selects the bot_r15w profile, other TRVs keep theirs', () => {
    assert.strictEqual(trv('_TZE284_agcxaw3f').d.dpProfile, 'bot_r15w');
    assert.strictEqual(trv('_TZE204_ltwbm23f').d.dpProfile, 'trv602z');
    assert.strictEqual(trv('_TZE200_ogx8u5z6').d.dpProfile, 'me167');
    assert.strictEqual(trv('_TZE200_unknown1').d.dpProfile, 'standard');
  });

  it('RX map follows zhc BOT-R15W', () => {
    const m = trv('_TZE284_agcxaw3f').d.dpMappings;
    assert.deepStrictEqual([m[2].capability, m[2].divisor], ['target_temperature', 10]);
    assert.deepStrictEqual([m[3].capability, m[3].divisor], ['measure_temperature', 10]);
    assert.strictEqual(m[1].capability, 'thermostat_mode');
    assert.strictEqual(m[1].transform(true), 'heat');
    assert.strictEqual(m[1].transform(false), 'off');
    assert.strictEqual(m[4].internal, true);
    assert.strictEqual(m[9].capability, 'child_lock');
    assert.strictEqual(m[102].capability, 'frost_protection');
    assert.strictEqual(m[113].capability, 'measure_battery');
    assert.strictEqual(m[101].transform(1), 'heat');
  });

  it('TX: setpoint on DP2 (tenths), mode on DP1 bool, child lock on DP9', async () => {
    const { d, sent, listeners } = trv('_TZE284_agcxaw3f');
    d._setupTRVListeners();
    d._setupTRVVirtualActions();
    await listeners.target_temperature(21.5);
    await listeners.thermostat_mode('off');
    await listeners.thermostat_mode('heat');
    await listeners.thermostat_mode('auto');
    await listeners.button_child_lock();
    assert.deepStrictEqual(sent, [[2, 215, 'value'], [1, false, 'bool'], [1, true, 'bool'], [1, true, 'bool'], [9, true, 'bool']]);
  });

  it('couple is pinned on device_radiator_valve so compaction cannot drop it', () => {
    const pins = read('config/architecture/publish-sacred-keep-couples.json').couples;
    assert.ok(pins.some((c) => c.mfr === '_TZE284_agcxaw3f' && c.pid === 'TS0601' && c.driverId === 'device_radiator_valve'));
  });

  it('TX for TRV602Z and Profile A is unchanged', async () => {
    const a = trv('_TZE204_ltwbm23f'); a.d._setupTRVListeners();
    await a.listeners.target_temperature(20);
    const b = trv('_TZE200_unknown1'); b.d._setupTRVListeners();
    await b.listeners.target_temperature(20);
    assert.deepStrictEqual(a.sent[0].slice(0, 2), [4, 200]);
    assert.deepStrictEqual(b.sent[0].slice(0, 2), [3, 200]);
  });
});

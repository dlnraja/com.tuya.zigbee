'use strict';

/**
 * P3436 - water_valve_smart NEO sprinkler DPs (forum 140352#2268, Z2M neo.ts NAS-WV03B / NAS-WV03B2) are
 * really exposed instead of sitting as internal-only DPs (P3135 ratchet C):
 *  - DP109 on_with_countdown (DP101 on the a9ojznj8 couples) and DP5 countdown -> "Open valve with timer" action
 *  - DP104 child lock -> "Set child lock" action
 *  - DP3 status / DP6 countdown left / DP19 fault -> flow triggers (fire on change only)
 */

const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..');
const DRV = path.join(ROOT, 'drivers', 'water_valve_smart');

// Hermetic Homey stubs scoped to our own requires (same pattern as p2864), restored right after.
const cacheBefore = new Set(Object.keys(require.cache));
const originalLoad = Module._load;
Module._load = function loadWithHomeyMocks(request, parent, isMain) {
  if (request === 'homey') { return { Device: class {}, Driver: class {}, App: class {} }; }
  if (request === 'homey-zigbeedriver') {
    return {
      ZigBeeDevice: class { constructor() { this.log = () => {}; this.error = () => {}; } },
      ZigBeeDriver: class {},
    };
  }
  if (request === 'zigbee-clusters') {
    return {
      Cluster: class {},
      ZCLDataTypes: { uint8: 0x20, uint16: 0x21, uint32: 0x23, int8: 0x28, int16: 0x29, int32: 0x2b, enum8: 0x30, bitmap8: 0x18, buffer: 0x41, string: 0x42 },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const Device = require('../../drivers/water_valve_smart/device');
Module._load = originalLoad;
for (const k of Object.keys(require.cache)) { if (!cacheBefore.has(k)) { delete require.cache[k]; } }

const flow = JSON.parse(fs.readFileSync(path.join(DRV, 'driver.flow.compose.json'), 'utf8'));
const cardIds = new Set(['triggers', 'conditions', 'actions'].flatMap((k) => (flow[k] || []).map((c) => c.id)));

function fake(mfr, { failDp } = {}) {
  const sent = [];
  const triggers = [];
  const timers = [];
  const d = Object.create(Device.prototype);
  d.getSetting = (k) => k === 'zb_manufacturer_name' ? mfr : null;
  d.getData = () => ({});
  d.log = () => {};
  d.error = () => {};
  d.safeSetCapabilityValue = async () => true;
  d.tuyaEF00Manager = {
    async sendDP(dp, value, type) {
      if (dp === failDp) { throw new Error('no ack'); }
      sent.push({ dp, value, type });
      return true;
    },
  };
  // Keep the max-fallback chain hermetic when sendDP fails on purpose.
  d._universalDPSender = { async sendTuyaDP() { throw new Error('uds down'); } };
  d._p2473Pfc = { async transmit() { return { ok: false }; } };
  d.homey = {
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimeout: (t) => { t.cleared = true; },
    flow: { getDeviceTriggerCard: (id) => ({ trigger: async (_dev, tokens) => { triggers.push({ id, tokens }); } }) },
  };
  return { d, sent, triggers, timers };
}

describe('P3436 NEO sprinkler DPs exposed as flow cards (#2268)', () => {
  it('flow compose declares the two actions and three triggers with titleFormatted and Latin-1 text (new cards)', () => {
    for (const id of ['water_valve_smart_open_with_timer', 'water_valve_smart_set_child_lock',
      'water_valve_smart_sprinkler_status_changed', 'water_valve_smart_countdown_left_changed',
      'water_valve_smart_fault_reported']) {
      assert.ok(cardIds.has(id), `${id} missing`);
    }
    const open = flow.actions.find((c) => c.id === 'water_valve_smart_open_with_timer');
    assert.match(open.titleFormatted.en, /\[\[minutes\]\]/);
    const arg = open.args.find((a) => a.name === 'minutes');
    assert.deepStrictEqual([arg.type, arg.min, arg.max], ['number', 1, 240]);
    const lock = flow.actions.find((c) => c.id === 'water_valve_smart_set_child_lock');
    assert.match(lock.titleFormatted.en, /\[\[state\]\]/);
    assert.deepStrictEqual(lock.args[0].values.map((v) => v.id), ['lock', 'unlock']);
    const mine = ['triggers', 'actions'].flatMap((k) => flow[k]).filter((c) => /open_with_timer|child_lock|sprinkler_status|countdown_left|fault_reported/.test(c.id));
    for (const ch of JSON.stringify(mine)) { assert.ok(ch.codePointAt(0) <= 0xff, `char above U+00FF: ${ch}`); }
  });

  it('driver.js registers a run listener for both new actions', () => {
    const src = fs.readFileSync(path.join(DRV, 'driver.js'), 'utf8');
    assert.match(src, /safeRegister\('water_valve_smart_open_with_timer'[\s\S]*?openWithTimer\(args\.minutes\)/);
    assert.match(src, /safeRegister\('water_valve_smart_set_child_lock'[\s\S]*?setChildLock\(args\.state === 'lock'\)/);
  });

  it('every NEO internal DP points at a flow card that exists', () => {
    const m = fake('_TZE284_z7a2jmyy').d.dpMappings;
    for (const dp of [3, 5, 6, 19, 104, 109]) {
      assert.strictEqual(m[dp].capability, null);
      assert.ok(cardIds.has(m[dp].flow), `DP${dp} flow ${m[dp].flow} not declared`);
    }
    assert.strictEqual(m[109].internal, 'on_with_countdown');
    assert.notStrictEqual(m[101] && m[101].internal, 'on_with_countdown', 'DP101 is not the timer on NAS-WV03B');
    // NAS-WV03B2 (a9ojznj8) is only routed here on branches that list it as a NEO couple.
    const a9dev = fake('_TZE284_a9ojznj8').d;
    if (a9dev.isNeoSprinkler) {
      assert.strictEqual(a9dev.dpMappings[101].internal, 'on_with_countdown');
      assert.strictEqual(a9dev.dpMappings[101].flow, 'water_valve_smart_open_with_timer');
    }
  });

  it('open with timer: one DP109 write (DP101 on a9ojznj8), clamped to 1-240 min', async () => {
    const neo = fake('_TZE204_z7a2jmyy');
    assert.strictEqual(await neo.d.openWithTimer(30), true);
    assert.deepStrictEqual(neo.sent, [{ dp: 109, value: 30, type: 'value' }]);
    await neo.d.openWithTimer(500);
    assert.deepStrictEqual(neo.sent[1], { dp: 109, value: 240, type: 'value' });
    await assert.rejects(() => neo.d.openWithTimer(0), /at least 1 minute/);
    const b2 = fake('_TZE284_a9ojznj8');
    if (b2.d.isNeoSprinkler) {
      await b2.d.openWithTimer(15);
      assert.deepStrictEqual(b2.sent, [{ dp: 101, value: 15, type: 'value' }]);
    }
    assert.strictEqual(b2.d.neoTimerDp, 101);
  });

  it('open with timer: DP109 failure falls back to DP5 countdown then DP1 open', async () => {
    const neo = fake('_TZE284_z7a2jmyy', { failDp: 109 });
    await neo.d.openWithTimer(20);
    assert.deepStrictEqual(neo.sent.map((s) => [s.dp, s.value]), [[5, 20], [1, true]]);
  });

  it('open with timer: valves without a countdown DP open now and close from the app', async () => {
    const v = fake('_TZE200_unknownvalve');
    const calls = [];
    v.d._setOnOff = async (on) => { calls.push(on); return true; };
    await v.d.openWithTimer(10);
    assert.deepStrictEqual(calls, [true]);
    assert.strictEqual(v.timers.length, 1);
    assert.strictEqual(v.timers[0].ms, 10 * 60000);
    v.timers[0].fn();
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(calls, [true, false]);
  });

  it('child lock writes DP104 bool on NEO and refuses other valves', async () => {
    const neo = fake('_TZE204_z7a2jmyy');
    await neo.d.setChildLock(true);
    await neo.d.setChildLock(false);
    assert.deepStrictEqual(neo.sent, [{ dp: 104, value: true, type: 'bool' }, { dp: 104, value: false, type: 'bool' }]);
    await assert.rejects(() => fake('_TZE200_unknownvalve').d.setChildLock(true), /not supported/);
  });

  it('status, countdown left and fault reports fire triggers on change only', () => {
    const neo = fake('_TZE284_z7a2jmyy');
    neo.d._neoReportFlow(3, 3);
    neo.d._neoReportFlow(3, 3);
    neo.d._neoReportFlow(6, 12);
    neo.d._neoReportFlow(19, 0);
    neo.d._neoReportFlow(19, Buffer.from([0x02]));
    neo.d._neoReportFlow(11, 80);
    assert.deepStrictEqual(neo.triggers, [
      { id: 'water_valve_smart_sprinkler_status_changed', tokens: { status: 'on_manual_app' } },
      { id: 'water_valve_smart_countdown_left_changed', tokens: { minutes: 12 } },
      { id: 'water_valve_smart_fault_reported', tokens: { fault_code: 2 } },
    ]);
  });
});

describe('P3436 refresh_status is implemented where the compose declares it (#2270)', () => {
  it('refreshValveStatus queries DPs read-only and the maintenance action routes to it', async () => {
    const v = fake('_TZE284_z7a2jmyy');
    const calls = [];
    v.d.tuyaEF00Manager.requestAllDPs = async (opts) => { calls.push(opts); return true; };
    assert.strictEqual(await v.d.refreshValveStatus(), true);
    assert.strictEqual(await v.d.onMaintenanceAction({ id: 'refresh_status' }), true);
    assert.deepStrictEqual(calls, [{ readOnly: true, awake: true }, { readOnly: true, awake: true }]); // P3634 explicit refresh = awake window
    assert.deepStrictEqual(v.sent, [], 'no DP write (never DP1) on refresh');
  });
});

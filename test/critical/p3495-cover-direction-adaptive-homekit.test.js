'use strict';

/**
 * P3495 - follow-up of P3490 (Somfy TaHoma topic 35206 #2760 Freek6952, #2764 Adrian Rockall):
 *  1. "direction" (up / down / idle) Flow token on cover_movement_finished,
 *  2. runtime-adaptive battery DP (ZM25RX DP13 vs DP103) and YY-LT500 state on DP2 (zhc),
 *  3. GM25TEQ position inversion as a PAIRING default only,
 *  4. Apple Home / Siri (HomeKit via Homey bridges): class + standard capabilities and values stay.
 */

require('../../tools/ci/preload-homey-stub');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const M = require('../../lib/covers/CoverMotionTracker');
const P = require('../../lib/covers/CoverCoupleProfiles');
const A = require('../../lib/covers/CoverAdaptiveDp');
const IS = require('../../lib/covers/CoverIdleSettle');
const flush = () => new Promise((r) => setImmediate(r));

function coverDev(driver, mfr, pid = 'TS0601', store = {}) {
  const D = require(`../../drivers/${driver}/device`);
  const o = Object.create(D.prototype || D);
  const caps = new Set(['windowcoverings_state', 'windowcoverings_set', 'measure_battery']);
  const set = [];
  Object.assign(o, {
    getManufacturerName: () => mfr, getSetting: () => undefined, getData: () => ({ manufacturerName: mfr, productId: pid }),
    getStoreValue: (k) => store[k], setStoreValue: async (k, v) => { store[k] = v; },
    unsetStoreValue: async (k) => { delete store[k]; },
    hasCapability: (c) => caps.has(c), addCapability: async (c) => { caps.add(c); },
    safeSetCapabilityValue: async (c, v) => { set.push([c, v]); },
    log() {}, error() {}, set, store,
  });
  o._coverMotionTrack = () => {};
  return o;
}

/* ---------- 1. direction token ---------- */

function run(fn) {
  const finished = [];
  let now = 0; const timers = [];
  const t = new M.CoverMotionTracker({
    timers: { setTimeout: (f, ms) => { const x = { f, at: now + ms, dead: false }; timers.push(x); return x; }, clearTimeout: (x) => { if (x) {x.dead = true;} } },
    onFinished: (i) => finished.push(i), now: () => now,
  });
  fn(t, (ms) => { now += ms; for (const x of timers.filter((y) => !y.dead && y.at <= now)) { x.dead = true; x.f(); } });
  return finished;
}

test('P3495 direction: up / down commands and position moves give a string token up / down', () => {
  assert.strictEqual(run((t) => { t.noteCommand('up'); t.notePosition(1); })[0].direction, 'up');
  assert.strictEqual(run((t) => { t.noteCommand('down'); t.notePosition(0); })[0].direction, 'down');
  assert.strictEqual(run((t) => { t.notePosition(0.2); t.noteCommand(0.8); t.notePosition(0.8); })[0].direction, 'up');
  assert.strictEqual(run((t) => { t.notePosition(0.9); t.noteCommand(0.1); t.notePosition(0.1); })[0].direction, 'down');
  // moved from a remote: seen only through position reports
  assert.strictEqual(run((t, adv) => { t.notePosition(0.9); t.notePosition(0.5); adv(6000); })[0].direction, 'down');
});

test('P3495 direction: state-only covers use the reported state; unknown direction is "idle", never null', () => {
  assert.strictEqual(run((t) => { t.noteState('down'); t.noteState('idle'); })[0].direction, 'down');
  assert.strictEqual(run((t) => { t.noteState('up'); t.noteState('idle'); })[0].direction, 'up');
  const unknown = run((t) => { t.noteCommand(0.5); t.noteCommand('idle'); })[0];
  assert.strictEqual(unknown.direction, 'idle');
  assert.strictEqual(M.finishedTokens(unknown).direction, 'idle');
  assert.strictEqual(M.finishedTokens(null).direction, 'idle');
  for (const f of run((t) => { t.noteCommand('up'); t.noteFailed('x'); })) {
    assert.ok(['up', 'down', 'idle'].includes(M.finishedTokens(f).direction));
  }
});

test('P3495 direction token is declared on cover_movement_finished (compose + app.json), as a string', () => {
  const card = JSON.parse(fs.readFileSync(path.join(ROOT, '.homeycompose/flow/triggers/cover_movement_finished.json'), 'utf8'));
  const tok = card.tokens.find((x) => x.name === 'direction');
  assert.ok(tok && tok.type === 'string', 'compose token');
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  const t2 = app.flow.triggers.find((x) => x.id === 'cover_movement_finished');
  assert.ok(t2.tokens.some((x) => x.name === 'direction' && x.type === 'string'), 'app.json token');
  assert.deepStrictEqual(t2.tokens.slice(0, 4).map((x) => x.name), ['success', 'reached', 'position', 'reason'], 'existing tokens untouched');
});

/* ---------- 2. adaptive battery (ZM25RX) ---------- */

test('P3495 BatteryDpLock: observes both DPs, locks only when one DP alone reported twice, reversible', () => {
  const l = new A.BatteryDpLock([13, 103]);
  assert.deepStrictEqual(l.note(103, 80), { accept: true, lockedNow: false, reason: 'observing' });
  assert.strictEqual(l.locked, null);
  const r = l.note(103, 79);
  assert.strictEqual(r.lockedNow, true);
  assert.strictEqual(l.locked, 103);
  assert.strictEqual(l.note(13, 5).accept, false, 'the other candidate no longer writes');
  assert.strictEqual(l.note(103, 78).accept, true);
  l.reset();
  assert.strictEqual(l.locked, null);
  assert.strictEqual(l.note(13, 50).accept, true);
});

test('P3495 BatteryDpLock: both DPs reporting means no lock; out of range and unknown DPs are dropped', () => {
  const l = new A.BatteryDpLock([13, 103]);
  l.note(13, 90); l.note(103, 40); l.note(13, 89); l.note(103, 39);
  assert.strictEqual(l.locked, null, 'ambiguous stays unlocked, never a guess');
  assert.strictEqual(l.note(13, 250).accept, false);
  assert.strictEqual(l.note(7, 50).accept, false);
  assert.strictEqual(new A.BatteryDpLock([13, 103], 103).locked, 103, 'restored from the store');
  assert.strictEqual(new A.BatteryDpLock([13, 103], 7).locked, null);
});

test('P3495 ZM25RX device: DP103 feeds measure_battery, lock stored after two real frames, other DP then ignored', async () => {
  const d = coverDev('curtain_motor', '_TZE200_7eue9vhc');
  assert.strictEqual(d.dpMappings[103].capability, 'measure_battery');
  assert.strictEqual(d.dpMappings[13].capability, 'measure_battery');
  d._handleDP(103, 77); d._handleDP(103, 76);
  await flush();
  assert.strictEqual(d.store.p3495_battery_dp, 103);
  d._handleDP(13, 3); // ignored after the lock
  d._handleDP(103, 75);
  await flush();
  assert.deepStrictEqual(d.set.filter((x) => x[0] === 'measure_battery').map((x) => x[1]), [77, 76, 75]);
  d.resetCoverAdaptive();
  assert.strictEqual(d.store.p3495_battery_dp, undefined, 'reversible');
});

test('P3495 other couples keep DP103 unmapped and only the proven couples have a battery candidate list', () => {
  assert.notStrictEqual(coverDev('curtain_motor', '_TZE200_unknownxx').dpMappings[103] && coverDev('curtain_motor', '_TZE200_unknownxx').dpMappings[103].capability, 'measure_battery');
  const withAlt = Object.keys(P.PROFILES).filter((k) => P.PROFILES[k].batteryAlt);
  assert.deepStrictEqual(withAlt.sort(), ['_tze200_7eue9vhc|TS0601', '_tze200_bv1jcqqu|TS0601']);
});

/* ---------- YY-LT500 (zhc tuya.ts: DP2 state coverAction, DP7 write+report, DP8 report) ---------- */

test('P3495 YY-LT500 exact couples: DP2 is the state, DP7 / DP8 the position, writes go to DP2 / DP7', async () => {
  for (const mfr of ['_TZE200_a8z0g46u', '_TZE204_a8z0g46u']) {
    const d = coverDev('curtain_motor', mfr);
    const m = d.dpMappings;
    assert.strictEqual(m[2].capability, 'windowcoverings_state');
    assert.strictEqual(m[7].capability, 'windowcoverings_set');
    assert.strictEqual(m[8].capability, 'windowcoverings_set');
    assert.deepStrictEqual([0, 1, 2, 9, null, undefined].map((v) => m[2].transform(v)), ['up', 'idle', 'down', 'idle', 'idle', 'idle']);
    assert.deepStrictEqual(d.getCoverWriteDps(), { state: 2, position: 7, stateType: 'enum', positionType: 'value' });
    d._handleDP(2, 2);
    d._handleDP(8, 30);
    await flush();
    assert.deepStrictEqual(d.set.map((x) => x[0]), ['windowcoverings_state', 'windowcoverings_set']);
    assert.strictEqual(d.set[0][1], 'down');
  }
});

test('P3495 a generic couple still reads DP2 as position and writes DP1 (YY-LT500 profile is exact-couple only)', () => {
  const d = coverDev('curtain_motor', '_TZE200_unknownxx');
  assert.strictEqual(d.dpMappings[2].capability, 'windowcoverings_set');
  assert.strictEqual(d.getCoverWriteDps(), null);
});

/* ---------- 3. GM25TEQ inversion: pairing default only ---------- */

test('P3495 GM25TEQ: inverted by default only when paired after this change (onAdded), never overwritten', async () => {
  const fresh = coverDev('curtain_motor', '_TZE200_xtrnjaoz');
  await fresh.onAdded();
  assert.strictEqual(fresh.store.p3495_invert_default, true);
  assert.strictEqual(fresh._invertedPosition, true);
  fresh._applyInvertDefault();
  fresh._handleDP(8, 40);
  await flush();
  assert.deepStrictEqual(fresh.set, [['windowcoverings_set', 0.6]], 'zhc coverPositionInverted: 100 - 40');

  const old = coverDev('curtain_motor', '_TZE284_8whfphjv'); // paired before: no marker
  old._applyInvertDefault();
  assert.ok(!old._invertedPosition, 'an already paired device keeps its behaviour');
  old._handleDP(8, 40);
  await flush();
  assert.deepStrictEqual(old.set, [['windowcoverings_set', 0.4]]);

  const marked = coverDev('curtain_motor', '_TZE284_8whfphjv', 'TS0601', { p3495_invert_default: true });
  await marked.onAdded(); // a second call does not touch an existing marker
  assert.strictEqual(marked.store.p3495_invert_default, true);

  const other = coverDev('curtain_motor', '_TZE200_68nvbio9');
  await other.onAdded();
  assert.strictEqual(other.store.p3495_invert_default, undefined, 'other couples untouched');
});

test('P3495 only GM25TEQ couples carry inv; ADCBZI01 and ZM25RX invert_cover are NOT guessed', () => {
  const inv = Object.keys(P.PROFILES).filter((k) => P.PROFILES[k].inv).sort();
  // P3532: + ZM25TQ _TZE284_fzo2pocs (zhc 1ad0067 / #14022: the _TZE284_ form always uses coverPositionInverted).
  assert.deepStrictEqual(inv, ['_tze200_xtrnjaoz|TS0601', '_tze204_xtrnjaoz|TS0601', '_tze284_8whfphjv|TS0601', '_tze284_fzo2pocs|TS0601']);
  assert.strictEqual(P.invertDefault('_TZE200_fzo2pocs', 'TS0601'), false, 'ZM25TQ _TZE200_ form reports the position as is');
  assert.strictEqual(P.invertDefault('_TZ3210_sxtfesc6', 'TS030F'), false, 'zhc inverts only the DP3 report of ADCBZI01');
  assert.strictEqual(P.invertDefault('_TZE200_7eue9vhc', 'TS0601'), false, 'ZM25RX invert_cover is a zhc user option');
});

/* ---------- 4. Apple Home / Siri: standard class + capabilities + values ---------- */

const COVER_CLASSES = ['windowcoverings', 'curtain', 'blinds', 'shutter', 'sunshade'];
const TOUCHED = ['curtain_motor', 'curtain_motor_shutter', 'curtain_module', 'curtain_module_2_gang', 'wall_curtain_switch',
  'curtain_motor_tilt', 'curtain_motor_wall', 'shutter_roller_controller', 'smart_screen_switch', 'air_purifier_curtain'];

test('P3495 HomeKit: every touched cover driver keeps its cover class and the standard capabilities', () => {
  let n = 0;
  for (const d of TOUCHED) {
    const f = path.join(ROOT, 'drivers', d, 'driver.compose.json');
    if (!fs.existsSync(f)) {continue;}
    n += 1;
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.ok(COVER_CLASSES.includes(c.class), `${d}: class ${c.class}`);
    assert.ok(c.capabilities.includes('windowcoverings_set'), `${d}: windowcoverings_set`);
    assert.ok(c.capabilities.includes('windowcoverings_state'), `${d}: windowcoverings_state`);
    for (const cap of c.capabilities.filter((x) => /battery/.test(x))) {
      assert.ok(['measure_battery', 'alarm_battery'].includes(cap), `${d}: standard battery capability ${cap}`);
    }
  }
  assert.ok(n >= 5);
  for (const d of ['curtain_motor', 'curtain_motor_shutter', 'curtain_module', 'curtain_module_2_gang']) {
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', d, 'driver.compose.json'), 'utf8')).class, 'windowcoverings');
  }
});

test('P3495 HomeKit: profiles only use the standard capabilities and the state values stay up / idle / down', () => {
  const std = new Set(['windowcoverings_set', 'windowcoverings_state', 'measure_battery']);
  const generic = { 1: { capability: 'windowcoverings_state' }, 2: { capability: 'windowcoverings_set' }, 3: { capability: 'dim' }, 7: { capability: null }, 8: { capability: 'moving' } };
  for (const key of Object.keys(P.PROFILES)) {
    const [mfr, pid] = key.split('|');
    const out = P.applyCoverCoupleProfile(generic, mfr, pid);
    const p = P.PROFILES[key];
    for (const dp of [...p.pos, p.motorState, p.stateDp, p.battery, ...p.batteryAlt || []].filter(Boolean)) {
      assert.ok(std.has(out[dp].capability), `${key} DP${dp} -> ${out[dp].capability}`);
    }
    for (const dp of [p.motorState, p.stateDp].filter(Boolean)) {
      for (const v of [0, 1, 2, 3, 'x', null, undefined]) {
        assert.ok(['up', 'idle', 'down'].includes(out[dp].transform(v)), `${key} DP${dp}(${v})`);
      }
    }
    for (const dp of p.pos) {assert.strictEqual(out[dp].capability, 'windowcoverings_set', `${key}: position stays on windowcoverings_set`);}
  }
});

test('P3495 HomeKit: the idle settle only ever writes the string idle (never null, never a custom value)', async () => {
  const writes = []; let v = 'up';
  const timers = [];
  const d = {
    homey: { setTimeout: (f, ms) => { const t = { f, ms }; timers.push(t); return t; }, clearTimeout() {} },
    log() {}, _destroyed: false,
    hasCapability: () => true, getCapabilityValue: () => v,
    safeSetCapabilityValue: async (c, x) => { writes.push([c, x]); v = x; },
  };
  IS.trackCover(d, 'command', 1);
  IS.trackCover(d, 'position', 1);
  for (const t of timers.splice(0)) {t.f();}
  await flush();
  assert.ok(writes.length >= 1);
  for (const w of writes) {assert.deepStrictEqual(w, ['windowcoverings_state', 'idle']);}
});

test('P3495 new files are ASCII-safe (no char above U+00FF)', () => {
  for (const f of ['lib/covers/CoverAdaptiveDp.js', 'lib/covers/CoverCoupleProfiles.js', 'lib/covers/CoverMotionTracker.js',
    'test/critical/p3495-cover-direction-adaptive-homekit.test.js', '.homeycompose/flow/triggers/cover_movement_finished.json']) {
    const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (let i = 0; i < s.length; i++) {assert.ok(s.charCodeAt(i) <= 0xff, `${f} char ${i}`);}
  }
});

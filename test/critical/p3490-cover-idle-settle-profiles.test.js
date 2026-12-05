'use strict';

/**
 * P3490 - cover state feedback (Somfy TaHoma topic 35206 #2760 Freek6952, #2764 / #2767
 * Adrian Rockall) and exact-couple Tuya cover DP profiles (zigbee-herdsman-converters).
 * Contre quoi: windowcoverings_state staying on "up" / "down" forever; a generic DP map that
 * sends the reported position to `dim` / `moving` / tilt; a battery DP dropped; a null write.
 */

require('../../tools/ci/preload-homey-stub');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const IS = require('../../lib/covers/CoverIdleSettle');
const M = require('../../lib/covers/CoverMotionTracker');
const P = require('../../lib/covers/CoverCoupleProfiles');
const UnifiedCoverBase = require('../../lib/devices/UnifiedCoverBase');

/** Fake homey timers: run by hand, in order of due time. */
function fakeDevice(initial = 'idle', extra = {}) {
  const timers = []; let now = 0; const writes = []; let value = initial;
  const homey = {
    setTimeout: (fn, ms) => { const t = { fn, at: now + ms, dead: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) {t.dead = true;} },
  };
  const d = {
    homey, writes, _destroyed: false, log() {},
    hasCapability: (c) => c === 'windowcoverings_state' || c === 'windowcoverings_set',
    getCapabilityValue: (c) => (c === 'windowcoverings_state' ? value : undefined),
    safeSetCapabilityValue: async (c, v) => { writes.push([c, v]); if (c === 'windowcoverings_state') {value = v;} },
    setValue: (v) => { value = v; },
    advance(ms) {
      now += ms;
      for (const t of timers.filter((x) => !x.dead && x.at <= now).sort((a, b) => a.at - b.at)) { t.dead = true; t.fn(); }
    },
    ...extra,
  };
  return d;
}
const flush = () => new Promise((r) => setImmediate(r));

test('P3490 shouldWriteIdle: only up/down, settled needs a seen position', () => {
  assert.strictEqual(IS.shouldWriteIdle({ reason: 'reached' }, 'up', false), true);
  assert.strictEqual(IS.shouldWriteIdle({ reason: 'reached' }, 'down', true), true);
  assert.strictEqual(IS.shouldWriteIdle({ reason: 'budget' }, 'up', false), true);
  assert.strictEqual(IS.shouldWriteIdle({ reason: 'failed' }, 'down', false), true);
  assert.strictEqual(IS.shouldWriteIdle({ reason: 'settled' }, 'up', false), false);
  assert.strictEqual(IS.shouldWriteIdle({ reason: 'settled' }, 'up', true), true);
  assert.strictEqual(IS.shouldWriteIdle({ reason: 'reached' }, 'idle', true), false);
  assert.strictEqual(IS.shouldWriteIdle({ reason: 'reached' }, null, true), false);
  assert.strictEqual(IS.shouldWriteIdle(null, 'up', true), false);
});

test('P3490 position reaches the target: state goes up -> idle after the grace, never null', async () => {
  const d = fakeDevice('up');
  IS.trackCover(d, 'command', 1);
  d.advance(100);
  IS.trackCover(d, 'position', 0.4);
  IS.trackCover(d, 'position', 1);
  assert.strictEqual(d._coverMotion.moving, false);
  assert.deepStrictEqual(d.writes, [], 'nothing written before the grace delay');
  d.advance(IS.GRACE_MS);
  await flush();
  assert.deepStrictEqual(d.writes, [['windowcoverings_state', 'idle']]);
  for (const w of d.writes) {assert.ok(w[1] !== null && w[1] !== undefined);}
});

test('P3490 an optimistic write of the same command after an instant "reached" is not left stuck', async () => {
  const d = fakeDevice('idle');
  IS.trackCover(d, 'position', 1); // last known position: fully open
  IS.trackCover(d, 'command', 1); // already there -> tracker finishes at once
  d.setValue('up'); // the optimistic update of the command lands after the tracker finished
  d.advance(IS.GRACE_MS);
  await flush();
  assert.deepStrictEqual(d.writes, [['windowcoverings_state', 'idle']]);
});

test('P3490 position reports that stop changing settle the move (hand / remote move too)', async () => {
  const d = fakeDevice('down');
  IS.trackCover(d, 'position', 0.9);
  IS.trackCover(d, 'position', 0.6); // external move starts
  d.advance(M.DEFAULTS.settleMs);
  d.advance(IS.GRACE_MS);
  await flush();
  assert.deepStrictEqual(d.writes, [['windowcoverings_state', 'idle']]);
});

test('P3490 a state-only motor (no position report) is not flipped to idle by the 5 s settle', async () => {
  const d = fakeDevice('down');
  IS.trackCover(d, 'command', 'down');
  IS.trackCover(d, 'state', 'down'); // DP1 echo arms the settle timer
  d.advance(M.DEFAULTS.settleMs + IS.GRACE_MS + 10);
  await flush();
  assert.deepStrictEqual(d.writes, [], 'settled without any position: keep waiting');
  d.advance(M.DEFAULTS.budgetMs); // travel budget as the safe fallback
  d.advance(IS.GRACE_MS);
  await flush();
  assert.deepStrictEqual(d.writes, [['windowcoverings_state', 'idle']]);
});

test('P3490 a new move before the grace ends cancels the idle write', async () => {
  const d = fakeDevice('up');
  IS.trackCover(d, 'command', 1);
  IS.trackCover(d, 'position', 0.5);
  IS.trackCover(d, 'position', 1);
  d.advance(500);
  IS.trackCover(d, 'command', 0); // user reverses
  d.advance(IS.GRACE_MS);
  await flush();
  assert.deepStrictEqual(d.writes, []);
});

test('P3490 stop from the device or the user leaves idle alone (already idle)', async () => {
  const d = fakeDevice('idle');
  IS.trackCover(d, 'command', 'up');
  IS.trackCover(d, 'state', 'idle');
  d.advance(IS.GRACE_MS * 2);
  await flush();
  assert.deepStrictEqual(d.writes, []);
});

test('P3490 failed command resets a stuck up/down; destroyed device writes nothing', async () => {
  const d = fakeDevice('up');
  IS.trackCover(d, 'command', 1);
  IS.trackCover(d, 'failed', new Error('rejected'));
  d.advance(IS.GRACE_MS);
  await flush();
  assert.deepStrictEqual(d.writes, [['windowcoverings_state', 'idle']]);
  const g = fakeDevice('down');
  IS.trackCover(g, 'command', 0);
  IS.trackCover(g, 'failed', new Error('x'));
  g._destroyed = true;
  g.advance(IS.GRACE_MS);
  await flush();
  assert.deepStrictEqual(g.writes, []);
});

test('P3490 UnifiedCoverBase tracker is wired to the idle settle', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/devices/UnifiedCoverBase.js'), 'utf8');
  assert.ok(/onFinished:[^\n]*CoverIdleSettle/.test(src), 'tracker onFinished -> scheduleIdleSettle');
  const d = fakeDevice('up', { _isPureTuyaDP: true });
  d.getManufacturerName = () => 'x';
  Object.setPrototypeOf(d, UnifiedCoverBase.prototype);
  d._coverMotionTrack('command', 1);
  d._coverMotionTrack('position', 0.5);
  d._coverMotionTrack('position', 1);
  d.advance(IS.GRACE_MS);
  return flush().then(() => assert.deepStrictEqual(d.writes, [['windowcoverings_state', 'idle']]));
});

/* ---------- exact-couple profiles ---------- */

function driverOwners() {
  const owners = {};
  for (const dir of fs.readdirSync(path.join(ROOT, 'drivers'))) {
    const f = path.join(ROOT, 'drivers', dir, 'driver.compose.json');
    if (!fs.existsSync(f)) {continue;}
    const z = JSON.parse(fs.readFileSync(f, 'utf8')).zigbee || {};
    for (const m of z.manufacturerName || []) {
      for (const p of z.productId || []) {
        const k = `${m.toLowerCase()}|${p.toUpperCase()}`;
        (owners[k] = owners[k] || new Set()).add(dir);
      }
    }
  }
  return owners;
}

test('P3490 every profile couple is a real couple owned by one cover driver of the app', () => {
  const owners = driverOwners();
  let applied = 0;
  for (const k of Object.keys(P.PROFILES)) {
    const o = owners[k];
    // a branch may route a couple elsewhere (stable-v5 / bastien-home): then the profile is simply unused
    if (!o || ![...o].some((d) => /^curtain_motor/.test(d))) {continue;}
    const cover = [...o].filter((d) => /^curtain_motor/.test(d));
    assert.strictEqual(cover.length, 1, `${k} must sit on exactly one curtain_motor* driver, has ${[...o].join(',')}`);
    assert.ok(['curtain_motor', 'curtain_motor_shutter'].includes(cover[0]), `${k} -> ${cover[0]}`);
    applied++;
  }
  assert.ok(applied >= 40, `profiles used by this branch: ${applied}`);
});

test('P3490 profiles never key on a manufacturer name alone and never touch the special-cased couples', () => {
  for (const k of Object.keys(P.PROFILES)) {
    assert.ok(/^_tz[a-z0-9]+_[a-z0-9]+\|TS0[0-9A-Z]+$/i.test(k), k);
  }
  for (const m of ['_tze200_yenbr4om', '_tze204_5slehgeo', '_tz3210_5rta89nj', '_tze284_3mzb0sdz', '_tze284_upt8lzi0']) {
    assert.strictEqual(P.profileFor(m, 'TS0601'), null, m);
  }
  assert.strictEqual(P.profileFor('_TZE284_r3szw0xr', 'TS0601').pos.join(), '9,8');
  assert.strictEqual(P.profileFor('_TZE284_r3szw0xr', 'TS0601').motorState, 3);
});

test('P3490 workStateToHomey: zhc motorState opening 0 / closing 1 / stopped 2, never null', () => {
  assert.strictEqual(P.workStateToHomey(0), 'up');
  assert.strictEqual(P.workStateToHomey(1), 'down');
  assert.strictEqual(P.workStateToHomey(2), 'idle');
  assert.strictEqual(P.workStateToHomey('opening'), 'up');
  assert.strictEqual(P.workStateToHomey(undefined), 'idle');
  assert.strictEqual(P.workStateToHomey(7), 'idle');
});

function coverDev(driver, mfr, pid = 'TS0601') {
  const D = require(`../../drivers/${driver}/device`);
  const o = Object.create(D.prototype || D);
  const caps = new Set(['windowcoverings_state', 'windowcoverings_set', 'measure_battery']);
  const set = [];
  Object.assign(o, {
    getManufacturerName: () => mfr, getSetting: () => undefined, getData: () => ({ manufacturerName: mfr, productId: pid }),
    getStoreValue: () => undefined, setStoreValue: async () => {}, hasCapability: (c) => caps.has(c),
    addCapability: async (c) => { caps.add(c); }, safeSetCapabilityValue: async (c, v) => { set.push([c, v]); },
    log() {}, error() {}, set,
  });
  return o;
}

test('P3490 _TZE284_r3szw0xr (zhc TS0601_cover_11): DP8 position, DP3 motor state, DP9 write', async () => {
  const d = coverDev('curtain_motor', '_TZE284_r3szw0xr');
  const m = d.dpMappings;
  assert.strictEqual(m[8].capability, 'windowcoverings_set');
  assert.strictEqual(m[9].capability, 'windowcoverings_set');
  assert.strictEqual(m[3].capability, 'windowcoverings_state');
  assert.strictEqual(m[3].transform(0), 'up');
  assert.strictEqual(m[3].transform(1), 'down');
  assert.strictEqual(m[3].transform(2), 'idle');
  assert.deepStrictEqual(d.getCoverWriteDps(), { state: 1, position: 9, stateType: 'enum', positionType: 'value' });
  d._coverMotionTrack = () => {};
  d._handleDP(8, 40);
  d._handleDP(3, 0);
  await flush();
  assert.deepStrictEqual(d.set, [['windowcoverings_set', 0.4], ['windowcoverings_state', 'up']]);
});

test('P3490 position DP9 first then DP8: the actual DP8 owns the tile (CoverPositionSource from the profile)', async () => {
  const d = coverDev('curtain_motor', '_TZE204_xtrnjaoz');
  d._coverMotionTrack = () => {};
  d._handleDP(9, 100); // target echo first
  d._handleDP(8, 30); // real position
  d._handleDP(9, 80); // later target echo must be ignored
  await flush();
  assert.deepStrictEqual(d.set, [['windowcoverings_set', 1], ['windowcoverings_set', 0.3]]);
});

test('P3490 invert_position setting is honoured on a profile DP', async () => {
  const d = coverDev('curtain_motor', '_TZE200_68nvbio9');
  d.getSetting = (k) => (k === 'invert_position' ? true : undefined);
  d._coverMotionTrack = () => {};
  d._handleDP(3, 25);
  await flush();
  assert.deepStrictEqual(d.set, [['windowcoverings_set', 0.75]]);
});

test('P3490 generic couples keep their map object; profile DP2 mapping is not replaced', () => {
  const d = coverDev('curtain_motor', '_TZE200_unknownxx');
  const a = d.dpMappings; const b = d.dpMappings;
  assert.strictEqual(a[3].capability, 'dim', 'unproven couple: unchanged');
  assert.strictEqual(a[2].capability, 'windowcoverings_set');
  assert.strictEqual(b[8].capability, 'moving');
  const p = coverDev('curtain_motor', '_TZE200_68nvbio9').dpMappings;
  assert.strictEqual(p[2].capability, 'windowcoverings_set');
  assert.strictEqual(typeof p[2].transform, 'function', 'existing DP2 mapping reused');
});

test('P3490 battery only where zhc proves the DP for the exact couple', () => {
  assert.strictEqual(coverDev('curtain_motor', '_TZE200_mlglxwp3').dpMappings[103].capability, 'measure_battery');
  assert.notStrictEqual((coverDev('curtain_motor', '_TZE204_tgl8i2np').dpMappings[103] || {}).capability, 'measure_battery');
  assert.notStrictEqual((coverDev('curtain_motor', '_TZE284_a0hirjnh').dpMappings[103] || {}).capability, 'measure_battery');
  assert.strictEqual(coverDev('curtain_motor', '_TZE200_zvo63cmo').dpMappings[101].capability, 'measure_battery');
  assert.strictEqual(coverDev('curtain_motor', '_TZE200_p2qzzazi').dpMappings[101].capability, 'measure_battery');
  assert.strictEqual(coverDev('curtain_motor', '_TZE200_zvo63cmo').dpMappings[13].capability, 'measure_battery');
});

test('P3490 battery tubular rollers keep their map and gain the motor state DP7 (RM28-LE, TS0601_cover_6)', () => {
  for (const m of ['_TZE200_fodv6bkr', '_TZE200_libht6ua']) {
    const map = coverDev('curtain_motor', m).dpMappings;
    assert.strictEqual(map[13].capability, 'measure_battery');
    assert.strictEqual(map[3].capability, 'windowcoverings_set');
    assert.strictEqual(map[7].capability, 'windowcoverings_state');
  }
});

test('P3490 special-cased couples are untouched (Moes ZTS DP3 stays calibration, pusher DP102 stays state)', () => {
  const zts = coverDev('curtain_motor', '_TZE204_5slehgeo').dpMappings;
  assert.strictEqual(zts[3].internal, 'calibration');
  assert.strictEqual(coverDev('curtain_motor', '_TZ3210_5rta89nj').dpMappings[102].capability, 'windowcoverings_state');
  if (/_isBseedCurtainSwitch/.test(fs.readFileSync(path.join(ROOT, 'drivers/curtain_motor/device.js'), 'utf8'))) {
    assert.strictEqual(coverDev('curtain_motor', '_TZE200_yenbr4om').dpMappings[3].capability, 'windowcoverings_set');
  }
});

test('P3490 curtain_motor_shutter couples (TS0601_cover_8) report DP3 as position', () => {
  const m = coverDev('curtain_motor_shutter', '_TZE200_9vpe3fl1').dpMappings;
  assert.strictEqual(m[3].capability, 'windowcoverings_set');
});

/* ---------- ZCL curtain modules: no undefined write ---------- */

test('P3490 curtain_module / 2_gang windowCoverStatus parser returns null for an unknown value and tracks the move', () => {
  for (const d of ['curtain_module', 'curtain_module_2_gang']) {
    const src = fs.readFileSync(path.join(ROOT, 'drivers', d, 'device.js'), 'utf8');
    assert.ok(/if \(!st\) \{return null;\}/.test(src), `${d}: unknown enum must return null`);
    assert.ok(/trackCover\(this, 'state', st\)/.test(src), `${d}: state tracked`);
    assert.ok(/trackCover\(this, 'position', parsedValue\)/.test(src), `${d}: position tracked`);
  }
  const w = fs.readFileSync(path.join(ROOT, 'drivers/wall_curtain_switch/device.js'), 'utf8');
  // stable-v5 wall_curtain_switch has no position RX: only the command feed (budget fallback)
  assert.ok(/trackCover\(this, 'command', value\)/.test(w));
});

test('P3490 new files are ASCII-safe (no char above U+00FF)', () => {
  for (const f of ['lib/covers/CoverIdleSettle.js', 'lib/covers/CoverCoupleProfiles.js', 'test/critical/p3490-cover-idle-settle-profiles.test.js']) {
    const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (let i = 0; i < s.length; i++) {assert.ok(s.charCodeAt(i) <= 0xff, `${f} char ${i}`);}
  }
});

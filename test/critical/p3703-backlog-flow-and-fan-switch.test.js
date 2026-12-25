'use strict';

// P3703: regression locks for the backlog sweep.
// 1. Flow action cards in drivers/*/driver.js must not be UI-only: a handler that writes a
//    capability with setCapabilityValue / safeSetCapabilityValue and never triggers the
//    capability listener (or a device TX helper) only changes the tile, never the device.
// 2. Multi-gang flow cards (gang2..gang8) must target the gang capability, not gang 1 'onoff'.
// 3. climate_sensor hosts three Tuya fan + light switches (Z2M TS0601_fan_and_light_switch
//    _TZE200_hmqzfqml / _TZE200_qanl25yu, TS0601_fan_dimmer_and_light_switch _TZE204_bql5khqx).

const { it: test } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function matchBrace(src, open) {
  let depth = 0;
  let q = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '\\') { i++; continue; }
      if (c === q) { q = null; }
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') { i++; } continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; continue; }
    if (c === '{') { depth++; } else if (c === '}') { depth--; if (depth === 0) { return i; } }
  }
  return src.length;
}

const RX_CARD = /getActionCard\(\s*['"`]([^'"`]+)['"`]\s*\)/g;
const RX_WRITE = /(?:setCapabilityValue|safeSetCapabilityValue)\s*(?:[\]'""]{1,2}\s*)?\(\s*([^,]+)/g;
const RX_BRACKET_W = /device\s*\[\s*['"](?:setCapabilityValue|safeSetCapabilityValue)['"]\s*\]/g;
const RX_TX = /triggerCapabilityListener|setActuatorCapability|setOnoff\(|toggleOnoff|sendTuyaCommand|sendDP|\._set\w*\(/;
const RX_DEVCALL = /\b(?:args\.)?device\s*(?:\?\.)?\.\s*(\w+)\s*\(/g;
const BENIGN = new Set(['setCapabilityValue', 'safeSetCapabilityValue', 'getCapabilityValue', 'hasCapability', 'setCapabilityOptions', 'log', 'error', 'getSetting', 'getStoreValue', 'setStoreValue', 'getData', 'getName', '__w', 'getCapabilities']);

function scanDriverFlows() {
  const uiOnly = [];
  const gangWrong = [];
  const driversDir = path.join(ROOT, 'drivers');
  for (const d of fs.readdirSync(driversDir)) {
    const f = path.join(driversDir, d, 'driver.js');
    if (!fs.existsSync(f)) { continue; }
    const src = fs.readFileSync(f, 'utf8');
    let caps = [];
    try { caps = JSON.parse(fs.readFileSync(path.join(driversDir, d, 'driver.compose.json'), 'utf8')).capabilities || []; } catch (_e) { caps = []; }
    let m;
    RX_CARD.lastIndex = 0;
    for (m = RX_CARD.exec(src); m; m = RX_CARD.exec(src)) {
      const rl = src.indexOf('registerRunListener', m.index);
      if (rl < 0 || rl - m.index > 300) { continue; }
      const arrow = src.indexOf('=>', rl);
      const open = src.indexOf('{', arrow);
      if (open < 0 || open > arrow + 5) { continue; }
      const body = src.slice(open, matchBrace(src, open) + 1);
      // P3688: motion_sensor_2_reset_alarm clears local alarm_* state on purpose (no TX).
      const writes = [...body.matchAll(RX_WRITE)].map((x) => x[1].trim()).filter((w) => !/^['"]alarm_/.test(w));
      const norm = body.replace(RX_BRACKET_W, 'device.__w');
      let tx = RX_TX.test(norm);
      for (const c of norm.matchAll(RX_DEVCALL)) { if (!BENIGN.has(c[1])) { tx = true; } }
      if (writes.length && !tx && !/_reset_alarm$/.test(m[1])) { uiOnly.push(`${d}:${m[1]}`); }
      const gm = m[1].match(/gang(\d)/);
      const g = gm ? Number(gm[1]) : null;
      if (g && g > 1 && writes.some((w) => /^['"]onoff['"]$/.test(w))) {
        const hasGangCap = [`onoff.gang${g}`, `onoff.${g}`, `onoff.l${g}`].some((c) => caps.includes(c));
        if (hasGangCap) { gangWrong.push(`${d}:${m[1]}`); }
      }
    }
  }
  return { uiOnly, gangWrong };
}

test('P3703 flow actions in drivers/*/driver.js are not UI-only setCapabilityValue writes', () => {
  const { uiOnly } = scanDriverFlows();
  assert.deepEqual(uiOnly, [], `UI-only flow action handlers: ${uiOnly.join(', ')}`);
});

test('P3703 multi-gang flow actions target the gang capability', () => {
  const { gangWrong } = scanDriverFlows();
  assert.deepEqual(gangWrong, [], `gang cards writing gang 1 onoff: ${gangWrong.join(', ')}`);
});


// Runtime checks run in a child process with homey stubbed (same pattern as p3067).
const SCRIPT = `
const Module = require('module');
const orig = Module._load;
Module._load = function (r, ...a) {
  if (r === 'homey') { class B {} return { Device: B, Driver: B, App: B, SimpleClass: B, __: (k) => k }; }
  return orig.call(this, r, ...a);
};
const CL = require('./drivers/climate_sensor/device.js');
function makeDevice(mfr) {
  const dev = Object.create(CL.prototype);
  const caps = new Set(['measure_temperature', 'measure_humidity', 'measure_battery']);
  const values = {};
  const sent = [];
  const listeners = {};
  Object.assign(dev, {
    _manufacturerName: () => mfr,
    hasCapability: (c) => caps.has(c),
    addCapability: async (c) => { caps.add(c); },
    getCapabilityValue: (c) => values[c],
    safeSetCapabilityValue: async (c, v) => { values[c] = v; },
    registerCapabilityListener: (c, fn) => { listeners[c] = fn; },
    log: () => {},
    error: () => {},
    tuyaEF00Manager: { sendDP: async (dp, value, type) => { sent.push({ dp, value, type }); return true; } },
  });
  return { dev, caps, values, sent, listeners };
}
(async () => {
  const out = {};
  const a = makeDevice('_TZE200_hmqzfqml');
  const pa = a.dev._fanLightProfile();
  out.profileA = pa;
  out.mapA1 = a.dev.dpMappings[1];
  await a.dev._setupFanLightSwitch(pa);
  out.capsA = ['onoff', 'dim', 'onoff.light'].map((c) => a.caps.has(c));
  await a.dev.onTuyaDP(1, true);
  await a.dev.onTuyaDP(101, 1);
  await a.dev.onTuyaDP(5, false);
  out.rxA = [a.values.onoff, a.values.dim, a.values['onoff.light'], a.values.measure_temperature === undefined];
  await a.listeners.onoff(false);
  await a.listeners.dim(1);
  await a.listeners['onoff.light'](true);
  out.txA = a.sent;
  const b = makeDevice('_tze204_bql5khqx');
  const pb = b.dev._fanLightProfile();
  out.profileB = pb;
  await b.dev._setupFanLightSwitch(pb);
  await b.dev.onTuyaDP(4, 40);
  out.rxB = b.values.dim;
  await b.listeners.dim(0.75);
  out.txB = b.sent;
  out.upperTwin = !!makeDevice('_TZE200_QANL25YU').dev._fanLightProfile();
  const c = makeDevice('_TZE200_bjawzodf');
  out.realSensor = [c.dev._fanLightProfile(), c.dev.dpMappings[1].capability];
  console.log(JSON.stringify(out));
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
`;

test('P3703 climate_sensor fan+light switches decode fan/light DPs and send DP commands', () => {
  const r = spawnSync(process.execPath, ['-e', SCRIPT], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}');
  assert.deepEqual(out.profileA, { kind: 'enum3', speedDp: 101 });
  assert.equal(out.mapA1.internal, true, 'DP1 must not map to measure_temperature');
  assert.deepEqual(out.capsA, [true, true, true]);
  assert.deepEqual(out.rxA, [true, 0.66, false, true]);
  assert.deepEqual(out.txA, [
    { dp: 1, value: false, type: 'bool' },
    { dp: 101, value: 2, type: 'enum' },
    { dp: 5, value: true, type: 'bool' },
  ]);
  assert.deepEqual(out.profileB, { kind: 'pct', speedDp: 4 });
  assert.equal(out.rxB, 0.4);
  assert.deepEqual(out.txB, [{ dp: 4, value: 75, type: 'value' }]);
  assert.equal(out.upperTwin, true);
  assert.deepEqual(out.realSensor, [null, 'measure_temperature']);
});

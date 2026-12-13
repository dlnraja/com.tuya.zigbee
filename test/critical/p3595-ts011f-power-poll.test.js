'use strict';
// P3595 (issue #559, _TZ3210_w0qqde0g TS011F, Haozee HT-SP-ZB-01): at 9.0.1697 voltage worked but W stayed 0 for hours
// under load, A arrived minutes late and W only moved 13 min after the load was removed. The plug's activePower
// reporting (min 5 s / max 900 s) is not honoured reliably. Sources: zhc tuya.ts electricityMeasurementPoll
// (measurement_poll_interval, default 60 s) + TS011F_electrical_measurement (0 W treated as suspect, current 0 => power 0),
// Koenkk/zigbee2mqtt#13222 (V and A reported, W = 0), deCONZ _TZ3000_TS011F_smart_plug.json (360 s read refresh),
// SUPLA Z2S forum "refresh (s)" for Tuya plugs that ignore reporting.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '..', '..');
const { ZclScaleAuthority } = require(path.join(ROOT, 'lib', 'energy', 'ZclScaleAuthority.js'));
const { PowerFromCurrent, calcPowerW, normalizePf, clampPollSeconds } = require(path.join(ROOT, 'lib', 'energy', 'PowerFromCurrent.js'));
const { MeasurementPoll, nextDelayMs } = require(path.join(ROOT, 'lib', 'energy', 'MeasurementPoll.js'));
const DIRECT = { power: 1, voltage: 1, current: 1000, energy: 100 };

// optional "P3593-like" estimator wrapper on the instance: real 0 W while ON and not proven -> writes an estimate
function rig({ onoff = true, settings = {}, est = false, pollSec = 60 } = {}) {
  const values = { onoff };
  const store = {};
  const logs = [];
  const writes = [];
  const clock = { t: 1000 };
  const elec = new EventEmitter();
  const meter = new EventEmitter();
  const auth = new ZclScaleAuthority(null, () => clock.t);
  const dev = {
    zclEnergyDivisors: DIRECT,
    smartEnergy: { _markReported: () => {} },
    hasCapability: () => true,
    getCapabilityValue: (c) => values[c],
    getSetting: (k) => settings[k],
    setSettings: async (o) => { Object.assign(settings, o); },
    setStoreValue: async (k, v) => { store[k] = v; },
    log: (m) => logs.push(String(m)),
    async safeSetCapabilityValue(c, v) { const x = auth.correct(c, v); values[c] = x; writes.push([c, x]); return true; },
  };
  if (est) {
    const orig = dev.safeSetCapabilityValue.bind(dev);
    dev.safeSetCapabilityValue = async (c, v) => {
      if (c === 'measure_power' && v === 0 && values.onoff === true && store.p3593_real_power_seen !== true) { return orig(c, 40); } // [EST]
      return orig(c, v);
    };
  }
  auth.device = dev;
  auth.attach({ endpoints: { 1: { clusters: { electricalMeasurement: elec, metering: meter } } } });
  auth.setPollSeconds(pollSec);
  return { values, store, logs, writes, clock, elec, meter, dev, auth, settings };
}

describe('P3595 pure helpers', () => {
  it('W = V x A (x PF only when the device reports one)', () => {
    assert.strictEqual(calcPowerW(230, 0.5), 115);
    assert.strictEqual(calcPowerW(230, 0.5, 80), 92); // powerFactor attr 0x0510, int8 percent
    assert.strictEqual(normalizePf(-95), 0.95);
    assert.strictEqual(normalizePf(0), null);
    assert.strictEqual(calcPowerW(20, 1), null); // implausible mains voltage
    assert.strictEqual(calcPowerW(230, -1), null);
  });
  it('poll interval clamp: default 60, 0 = off, 1..9 -> 10, max 3600', () => {
    assert.strictEqual(clampPollSeconds(undefined), 60);
    assert.strictEqual(clampPollSeconds('abc'), 60);
    assert.strictEqual(clampPollSeconds(0), 0);
    assert.strictEqual(clampPollSeconds(3), 10);
    assert.strictEqual(clampPollSeconds(45), 45);
    assert.strictEqual(clampPollSeconds(99999), 3600);
  });
  it('tracker: no derivation without fresh current, known voltage, or while OFF', () => {
    let t = 0;
    const p = new PowerFromCurrent(() => t);
    p.setPollSeconds(60);
    assert.strictEqual(p.derive(), null);
    p.noteVoltage(230); p.noteCurrent(0.5);
    assert.strictEqual(p.derive(), 115);
    p.noteOnOff(false);
    assert.strictEqual(p.derive(), null);
    p.noteOnOff(true);
    t += 121 * 1000; // > 2 x 60 s
    assert.strictEqual(p.derive(), null);
  });
});

describe('P3595 #559 calculated power (V x A) through the scale authority', () => {
  it('V x A: real 0 W under load with fresh A shows the calculated W', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 500); // mA
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_current, 0.5);
    assert.strictEqual(r.values.measure_power, 115);
    assert.ok(r.logs.some((l) => l.includes('[CALC][P3595]')));
    assert.strictEqual(r.store.telemetry_measure_power_origin, 'calculated');
    assert.strictEqual(r.settings.tuya_energy_source, undefined); // label only written when the driver declares it
  });

  it('the tuya_energy_source label says calculated and returns to measured on a real W', () => {
    const r = rig({ settings: { tuya_energy_source: 'default' } });
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 500);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.settings.tuya_energy_source, 'calculated');
    r.elec.emit('attr.activePower', 118);
    assert.strictEqual(r.settings.tuya_energy_source, 'measured');
  });

  it('current arrives after the 0 W report: W is derived from the current report', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 241);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 0); // nothing to derive from yet
    r.elec.emit('attr.rmsCurrent', 1000);
    assert.strictEqual(r.values.measure_power, 241);
  });

  it('a real non-zero activePower always overrides at once and is not replaced by the calculation', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 500);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 115);
    r.elec.emit('attr.activePower', 97);
    assert.strictEqual(r.values.measure_power, 97);
    r.elec.emit('attr.rmsCurrent', 600); // a fresh real W > 0 wins over V x A
    assert.strictEqual(r.values.measure_power, 97);
  });

  it('current back to ~0 shows 0 W (zhc: current 0 => power 0)', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 500);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 115);
    r.elec.emit('attr.rmsCurrent', 0);
    assert.strictEqual(r.values.measure_power, 0);
    assert.strictEqual(r.values.measure_current, 0);
  });

  it('a stale current is never used: 0 W stays 0 W', () => {
    const r = rig({ pollSec: 60 });
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 500);
    r.clock.t += 121 * 1000; // older than 2 x poll interval
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 0);
    // a longer poll interval widens the window
    const r2 = rig({ pollSec: 300 });
    r2.elec.emit('attr.rmsVoltage', 230);
    r2.elec.emit('attr.rmsCurrent', 500);
    r2.clock.t += 121 * 1000;
    r2.elec.emit('attr.activePower', 0);
    assert.strictEqual(r2.values.measure_power, 115);
  });

  it('only while ON: OFF never derives, and switching OFF clears a calculated W', () => {
    const off = rig({ onoff: false });
    off.elec.emit('attr.rmsVoltage', 230);
    off.elec.emit('attr.rmsCurrent', 500);
    off.elec.emit('attr.activePower', 0);
    assert.strictEqual(off.values.measure_power, 0);
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 500);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 115);
    r.values.onoff = false;
    r.auth.noteOnOff(false);
    assert.strictEqual(r.values.measure_power, 0);
  });

  it('powerFactor (0x0510) is applied only when the device reports it', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.powerFactor', 50);
    r.elec.emit('attr.rmsCurrent', 1000);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 115);
  });

  it('opt-out: calc_power_from_current = false keeps the real 0 W', () => {
    const r = rig({ settings: { calc_power_from_current: false } });
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 500);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 0);
  });

  it('priority real > calculated > energy average > [EST]: P3593-like estimate never masks V x A, nor a real 0 A', () => {
    const r = rig({ est: true });
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 500);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 115); // calculated, not the 40 W estimate
    r.elec.emit('attr.rmsCurrent', 0);
    r.elec.emit('attr.activePower', 0);
    // a plug that reports real V and A is a proven meter: real 0 W is kept (store contract of P3593)
    assert.strictEqual(r.store.p3593_real_power_seen, true);
    assert.strictEqual(r.values.measure_power, 0);
  });

  it('energy-derived average (P3567) still applies when there is no usable current', () => {
    const r = rig();
    r.elec.emit('attr.rmsVoltage', 230);
    r.meter.emit('attr.currentSummationDelivered', 3203);
    r.clock.t += 12 * 60 * 1000;
    r.meter.emit('attr.currentSummationDelivered', 3210);
    r.elec.emit('attr.activePower', 0);
    assert.strictEqual(r.values.measure_power, 350);
  });

  it('an installed P3593-style estimator (duck-typed) is told a real V/A meter is not silent: proven + estimate left', () => {
    const r = rig();
    const calls = [];
    r.dev.__p3593Fleet = { proven: false, estimating: true, leave: async (why) => { calls.push(why); return false; } };
    r.elec.emit('attr.rmsVoltage', 230);
    r.elec.emit('attr.rmsCurrent', 0);
    assert.strictEqual(r.dev.__p3593Fleet.proven, true);
    assert.strictEqual(calls.length, 1);
    assert.ok(/P3595/.test(calls[0]));
  });

  it('works without any P3593 module (no import of it)', () => {
    for (const f of ['PowerFromCurrent.js', 'MeasurementPoll.js', 'ZclScaleAuthority.js']) {
      const src = fs.readFileSync(path.join(ROOT, 'lib', 'energy', f), 'utf8');
      assert.ok(!/require\([^)]*(EstimatedMetering|metering\/)/.test(src), f + ' must not import the estimator');
    }
  });
});

describe('P3595 #559 active measurement poll', () => {
  function pollRig({ setting = 60, on = true } = {}) {
    const timers = [];
    let id = 0;
    const fake = {
      setTimeout: (fn, ms) => { const t = { id: ++id, fn, ms, cancelled: false }; timers.push(t); return t; },
      clearTimeout: (t) => { if (t) { t.cancelled = true; } },
    };
    const reads = [];
    const rb = rig({ onoff: on, settings: { measurement_poll_interval: setting } });
    const elec = {
      async readAttributes(a) { reads.push(a.slice()); return { rmsVoltage: 230, rmsCurrent: 500, activePower: 0 }; },
    };
    rb.dev.zclNode = { endpoints: { 1: { clusters: { electricalMeasurement: elec } } } };
    rb.dev._zclAuthority = rb.auth;
    rb.dev.homey = fake;
    const poll = new MeasurementPoll(rb.dev, { timers: fake, now: () => rb.clock.t });
    const live = () => timers.filter((t) => !t.cancelled);
    return Object.assign(rb, { timers, reads, poll, live, elec });
  }

  it('default 60 s: one timer, first read ~15 s, voltage-current-power order, V x A fills the 0 W', async () => {
    const p = pollRig({});
    assert.strictEqual(p.poll.start(p.dev.zclNode), true);
    assert.strictEqual(p.live().length, 1);
    assert.strictEqual(p.live()[0].ms, 15000);
    await p.poll.pollOnce();
    assert.deepStrictEqual(p.reads[0], ['rmsVoltage', 'rmsCurrent', 'activePower']);
    assert.strictEqual(p.values.measure_voltage, 230);
    assert.strictEqual(p.values.measure_current, 0.5);
    assert.strictEqual(p.values.measure_power, 115);
    p.poll.stop();
    assert.strictEqual(p.live().length, 0);
  });

  it('setting 0 = off (no timer), 5 -> 10 s floor, reconfigure applies new settings', () => {
    const off = pollRig({ setting: 0 });
    assert.strictEqual(off.poll.start(off.dev.zclNode), false);
    assert.strictEqual(off.live().length, 0);
    const fast = pollRig({ setting: 5 });
    fast.poll.start(fast.dev.zclNode);
    assert.strictEqual(fast.poll.sec, 10);
    fast.poll.reconfigure({ measurement_poll_interval: 120 });
    assert.strictEqual(fast.poll.sec, 120);
    assert.strictEqual(fast.live().length, 1);
    fast.poll.reconfigure({ measurement_poll_interval: 0 });
    assert.strictEqual(fast.live().length, 0);
  });

  it('tick re-arms exactly one timer (no leak), stop clears it and the device handle', async () => {
    const p = pollRig({ setting: 30 });
    p.poll.start(p.dev.zclNode);
    for (let i = 0; i < 5; i += 1) { await p.poll._tick(); }
    assert.strictEqual(p.live().length, 1);
    assert.strictEqual(p.live()[0].ms, 30000);
    assert.ok(p.dev._p3595Timer);
    p.poll.stop();
    assert.strictEqual(p.live().length, 0);
    assert.ok(!p.dev._p3595Timer);
    await p.poll._tick(); // stopped: must not re-arm
    assert.strictEqual(p.live().length, 0);
  });

  it('kick = extra poll in ~2 s after an on/off change, never delays an earlier one', () => {
    const p = pollRig({ setting: 60 });
    p.poll.start(p.dev.zclNode);
    assert.strictEqual(p.poll.kick(), true); // 15 s first poll -> 2 s
    assert.strictEqual(p.live()[0].ms, 2000);
    assert.strictEqual(p.poll.kick(), false); // already due in <= 2 s
    assert.strictEqual(p.live().length, 1);
  });

  it('back-off: x5 slower while OFF (>= 5 min), x2 per failure after 2 failures, capped at 10 min', () => {
    assert.strictEqual(nextDelayMs(60, { on: true, fails: 0 }), 60000);
    assert.strictEqual(nextDelayMs(60, { on: false }), 300000);
    assert.strictEqual(nextDelayMs(60, { on: true, fails: 2 }), 60000);
    assert.strictEqual(nextDelayMs(60, { on: true, fails: 3 }), 120000);
    assert.strictEqual(nextDelayMs(60, { on: true, fails: 4 }), 240000);
    assert.strictEqual(nextDelayMs(60, { on: true, fails: 12 }), 600000);
  });

  it('failures count and an unavailable device is not read', async () => {
    const p = pollRig({});
    p.elec.readAttributes = async () => { throw new Error('boom'); };
    p.poll.start(p.dev.zclNode);
    await p.poll._tick();
    assert.strictEqual(p.poll.fails, 1);
    p.elec.readAttributes = async () => ({ rmsVoltage: 230, rmsCurrent: 0, activePower: 0 });
    await p.poll._tick();
    assert.strictEqual(p.poll.fails, 0);
    p.dev.getAvailable = () => false;
    const before = p.reads.length;
    await p.poll._tick();
    assert.strictEqual(p.reads.length, before);
  });
});

describe('P3595 #559 wiring (source guards)', () => {
  const dev = fs.readFileSync(path.join(ROOT, 'drivers', 'plug_energy_monitor', 'device.js'), 'utf8');
  const base = fs.readFileSync(path.join(ROOT, 'lib', 'devices', 'UnifiedPlugBase.js'), 'utf8');
  it('plug_energy_monitor overrides the energy poll, kicks on onoff and stops the timer on uninit/delete', () => {
    assert.ok(/_startEnergyPoll\(zclNode\)/.test(dev) && /MeasurementPoll/.test(dev));
    assert.ok(/capability === 'onoff'/.test(dev) && /noteOnOff/.test(dev));
    assert.ok(/async onUninit\(\)/.test(dev) && /_p3595Poll\.stop\(\)/.test(dev));
    assert.ok(/this\._p3595Poll\.kick\(\)/.test(base));
  });
  it('settings measurement_poll_interval + calc_power_from_current: when declared, compose and app.json agree (stable-v5 has no budget for them)', () => {
    const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', 'plug_energy_monitor', 'driver.compose.json'), 'utf8'));
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const flat = (st) => st.reduce((a, g) => a.concat(g && g.children ? g.children : [g]), []);
    const c = flat(compose.settings);
    const a = flat(app.drivers.find((d) => d.id === 'plug_energy_monitor').settings);
    for (const id of ['measurement_poll_interval', 'calc_power_from_current']) {
      assert.strictEqual(!!c.find((s) => s.id === id), !!a.find((s) => s.id === id), id + ' compose/app.json parity');
    }
    for (const st of [c, a]) {
      const poll = st.find((s) => s.id === 'measurement_poll_interval');
      const calc = st.find((s) => s.id === 'calc_power_from_current');
      if (poll) { assert.ok(poll.value === 60 && poll.min === 0 && poll.max === 3600); }
      if (calc) { assert.ok(calc.value === true); }
    }
  });
  it('the exact couple is polled even without the setting (default 60 s)', () => {
    assert.ok(/declared \|\| couple/.test(fs.readFileSync(path.join(ROOT, 'drivers', 'plug_energy_monitor', 'device.js'), 'utf8')));
    assert.strictEqual(clampPollSeconds(undefined), 60);
  });
  it('new files are Latin-1 only and carry no IEEE/MAC', () => {
    for (const f of ['PowerFromCurrent.js', 'MeasurementPoll.js']) {
      const src = fs.readFileSync(path.join(ROOT, 'lib', 'energy', f), 'utf8');
      assert.ok(![...src].some((ch) => ch.charCodeAt(0) > 255), f);
      assert.ok(!/\b[0-9a-f]{16}\b/i.test(src), f);
    }
  });
});

'use strict';

/**
 * P3490 - sustained Flow triggers: "stayed active / above / below for X min", fire once or repeat.
 * Idea: Device Capabilities app (topic 43287 #2271-#2272, modes "once" vs "while the condition is true").
 * Runtime parts use a fake Homey with a manual scheduler: timer start / clear / repeat, device delete,
 * Flow removal, app unload, guards. Static parts pin the two manifest cards.
 */

// P3587: dual-runner (P3020). As a node:test-only file, mocha (pre-push full suite / Node 22 CI) loaded it and
// node:test ran it CONCURRENTLY in the same event loop: beforeEach installs Date.now = () => 1000000 and keeps it
// across awaits, so a mocha test starting meanwhile read a 1970 clock (DeviceTelemetryEstimator 'decays a stored
// battery value': last_battery_time 30789 days old -> 1 %, red at 19:37 13/12). Under mocha it now runs serially.
const { describe, it, beforeEach, afterEach } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../..');
const S = require('../../lib/flow/SustainedValueCards');

const realNow = Date.now;
let clock;
let timers; // id -> { at, fn }
let nextId;

function advance(ms) {
  const end = clock + ms;
  for (;;) {
    let best = null;
    for (const [id, t] of timers) {if (t.at <= end && (!best || t.at < best.t.at)) {best = { id, t };}}
    if (!best) {break;}
    timers.delete(best.id);
    clock = best.t.at;
    best.t.fn();
  }
  clock = end;
}

const MIN = 60000;

function makeHost(devices) {
  const cards = {};
  const mk = (id) => cards[id] = cards[id] || {
    id, fired: [], args: [], handlers: {},
    registerRunListener(fn) { this.run = fn; return this; },
    registerArgumentAutocompleteListener(a, fn) { this.listeners = this.listeners || {}; this.listeners[a] = fn; return this; },
    async trigger(tokens, state) { this.fired.push([tokens, state]); return true; },
    async getArgumentValues() { return this.args; },
    on(ev, fn) { this.handlers[ev] = fn; },
  };
  const homey = {
    flow: { getTriggerCard: mk },
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { at: clock + ms, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    log() {},
  };
  const host = {
    homey,
    _registered: { triggers: new Set(), conditions: new Set(), actions: new Set() },
    _resolveDevice: (id) => devices[id] || null,
  };
  return { cards, host, homey };
}

function dev(id, values) {
  return {
    id,
    getData: () => ({ id }),
    getCapabilities: () => Object.keys(values),
    getCapabilityValue: (c) => values[c],
    getCapabilityOptions: () => ({}),
    values,
  };
}

const tick = () => new Promise((r) => setImmediate(r));

describe('P3490 manifest cards (static)', () => {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  for (const [id, argNames] of [
    ['capability_alarm_sustained', ['device', 'capability', 'minutes', 'mode', 'interval']],
    ['capability_value_sustained', ['device', 'capability', 'direction', 'threshold', 'minutes', 'mode', 'interval']],
  ]) {
    it(`${id}: compose file == app.json card, 4 languages, title placeholders are args, no char above U+00FF`, () => {
      const raw = fs.readFileSync(path.join(root, '.homeycompose/flow/triggers', `${id}.json`), 'utf8');
      const c = JSON.parse(raw);
      assert.deepEqual(app.flow.triggers.find((t) => t.id === id), c);
      assert.deepEqual(c.args.map((a) => a.name), argNames);
      for (const l of ['en', 'fr', 'nl', 'de']) {
        assert.ok(c.title[l] && c.hint[l] && c.titleFormatted[l], `${id}.${l}`);
        const ph = [...c.titleFormatted[l].matchAll(/\[\[(\w+)\]\]/g)].map((m) => m[1]);
        assert.deepEqual([...ph].sort(), [...argNames].sort(), `${id} titleFormatted ${l} uses every arg once`);
      }
      assert.ok(!c.args[0].filter, 'no device filter');
      const mode = c.args.find((a) => a.name === 'mode');
      assert.deepEqual(mode.values.map((v) => v.id), ['once', 'repeat']);
      assert.equal(c.args.find((a) => a.name === 'interval').min, 1, 'repeat interval >= 1 min');
      assert.ok(c.args.find((a) => a.name === 'minutes').min >= 0.5);
      assert.ok(!/[^\u0000-\u00ff]/.test(raw), 'Latin-1 only');
      for (const t of c.tokens) {assert.ok(t.type && t.title.en, `${id} token ${t.name}`);}
    });
  }

  it('module is shipped Latin-1, wired into FeatureFlowCards (register, feed, device sweep, destroy)', () => {
    const src = fs.readFileSync(path.join(root, 'lib/flow/SustainedValueCards.js'), 'utf8');
    assert.ok(!/[^\u0000-\u00ff]/.test(src));
    const ffc = fs.readFileSync(path.join(root, 'lib/flow/FeatureFlowCards.js'), 'utf8');
    for (const needle of ['new SustainedValueCards(this)', '_sustainedValueCards?.onCapabilityChanged(', '_sustainedValueCards?.onDeviceListChanged()', '_sustainedValueCards?.destroy()']) {
      assert.ok(ffc.includes(needle), needle);
    }
  });
});

describe('P3490 spec rules', () => {
  it('normalises minutes and enforces the minimum repeat interval', () => {
    const a = S.parseSpec('alarm', { capability: { id: 'alarm_water' }, minutes: 0.1, mode: 'repeat', interval: 0 });
    assert.equal(a.minutes, 0.5);
    assert.equal(a.interval, 1);
    assert.equal(a.mode, 'repeat');
    const b = S.parseSpec('alarm', { capability: 'alarm_water', minutes: 99999, mode: 'weird' });
    assert.equal(b.minutes, 1440);
    assert.equal(b.mode, 'once');
    assert.equal(S.parseSpec('alarm', { capability: 'alarm_water' }), null, 'no minutes');
    assert.equal(S.parseSpec('value', { capability: 'x', minutes: 1, direction: 'sideways', threshold: 1 }), null);
    assert.equal(S.parseSpec('value', { capability: 'x', minutes: 1, direction: 'above' }), null, 'no threshold');
    // interval is not part of the signature in once mode
    const o1 = S.parseSpec('alarm', { capability: 'a', minutes: 5, mode: 'once', interval: 3 });
    const o2 = S.parseSpec('alarm', { capability: 'a', minutes: 5, mode: 'once', interval: 9 });
    assert.equal(o1.sig, o2.sig);
  });

  it('isActive: alarms need true, measurements are strictly above/below and ignore non numbers', () => {
    const al = S.parseSpec('alarm', { capability: 'a', minutes: 1 });
    assert.equal(S.isActive(al, true), true);
    assert.equal(S.isActive(al, false), false);
    assert.equal(S.isActive(al, 1), false);
    const up = S.parseSpec('value', { capability: 'm', minutes: 1, direction: 'above', threshold: 25 });
    assert.equal(S.isActive(up, 25), false);
    assert.equal(S.isActive(up, 25.1), true);
    assert.equal(S.isActive(up, 'x'), false);
    assert.equal(S.isActive(up, null), false);
    const dn = S.parseSpec('value', { capability: 'm', minutes: 1, direction: 'below', threshold: 10 });
    assert.equal(S.isActive(dn, 9), true);
    assert.equal(S.isActive(dn, 10), false);
  });

  it('autocomplete lists boolean and numeric capabilities separately', () => {
    const d = dev('d1', { alarm_water: false, onoff: true, measure_temperature: 20, windowcoverings_state: 'up' });
    assert.deepEqual(S.booleanCapabilities(d).map((x) => x.id), ['alarm_water', 'onoff']);
    assert.deepEqual(S.numericCapabilities(d).map((x) => x.id), ['measure_temperature']);
    assert.deepEqual(S.booleanCapabilities(d, 'water').map((x) => x.id), ['alarm_water']);
  });
});

describe('P3490 sustained timers (runtime)', () => {
  let c; let cards; let values; let d; let devices;
  const alarmArgs = (extra = {}) => ({ device: d, capability: { id: 'alarm_water' }, minutes: 5, mode: 'once', interval: 5, ...extra });

  beforeEach(async () => {
    clock = 1000000; timers = new Map(); nextId = 1;
    Date.now = () => clock;
    values = { alarm_water: false, measure_temperature: 20 };
    d = dev('d1', values);
    devices = { d1: d };
    const h = makeHost(devices);
    cards = h.cards;
    c = new S.SustainedValueCards(h.host);
    c.register();
    await tick();
    timers.clear(); // the delayed boot seed has its own test
  });
  afterEach(() => { Date.now = realNow; if (c) {c.destroy();} });

  const setArgs = async (alarm, value) => {
    cards.capability_alarm_sustained.args = alarm || [];
    cards.capability_value_sustained.args = value || [];
    cards.capability_alarm_sustained.handlers.update?.();
    await tick();
  };
  const change = (cap, v) => { const old = values[cap]; values[cap] = v; c.onCapabilityChanged(d, 'd1', cap, v, old); };
  const fired = () => cards.capability_alarm_sustained.fired;

  it('registers both cards once with autocomplete and an update hook', () => {
    assert.ok(c.host._registered.triggers.has(S.ID_ALARM) && c.host._registered.triggers.has(S.ID_VALUE));
    assert.ok(cards.capability_alarm_sustained.listeners.capability);
    assert.equal(typeof cards.capability_value_sustained.handlers.update, 'function');
    c.register();
    assert.equal(c.stats().timers, 0, 'no Flow uses the cards: no timer');
  });

  it('no Flow using the card: events create no timer', () => {
    change('alarm_water', true);
    assert.equal(timers.size, 0);
  });

  it('once: fires after the duration with tokens, never again while still active, restarts after a clear', async () => {
    await setArgs([alarmArgs()]);
    change('alarm_water', true);
    assert.equal(timers.size, 1);
    advance(4 * MIN);
    assert.equal(fired().length, 0, 'not yet');
    advance(MIN);
    assert.equal(fired().length, 1);
    assert.deepEqual(fired()[0][0], { capability: 'alarm_water', seconds: 300, count: 1 });
    assert.equal(timers.size, 0);
    advance(60 * MIN);
    assert.equal(fired().length, 1, 'once = once');
    change('alarm_water', true); // duplicate report while still active must not re-arm
    assert.equal(timers.size, 0);
    change('alarm_water', false);
    assert.equal(c.stats().timers, 0);
    change('alarm_water', true);
    advance(5 * MIN);
    assert.equal(fired().length, 2, 'new episode fires again');
  });

  it('repeat: fires at the duration then every interval while active, stops when it clears', async () => {
    await setArgs([alarmArgs({ mode: 'repeat', interval: 2 })]);
    change('alarm_water', true);
    advance(5 * MIN);
    assert.equal(fired().length, 1);
    advance(2 * MIN);
    advance(2 * MIN);
    assert.equal(fired().length, 3);
    assert.deepEqual(fired().map((f) => f[0].count), [1, 2, 3]);
    assert.equal(fired()[2][0].seconds, (5 + 4) * 60);
    change('alarm_water', false);
    assert.equal(timers.size, 0, 'cleared on change');
    advance(60 * MIN);
    assert.equal(fired().length, 3);
  });

  it('cleared on change before it is due: no fire; a new true restarts the full duration', async () => {
    await setArgs([alarmArgs()]);
    change('alarm_water', true);
    advance(3 * MIN);
    change('alarm_water', false);
    assert.equal(timers.size, 0);
    advance(10 * MIN);
    assert.equal(fired().length, 0);
    change('alarm_water', true);
    advance(4 * MIN);
    assert.equal(fired().length, 0);
    advance(MIN);
    assert.equal(fired().length, 1);
  });

  it('the live value is re-read when due: a missed clear event never causes a false alert', async () => {
    await setArgs([alarmArgs()]);
    change('alarm_water', true);
    values.alarm_water = false; // the "false" event was dropped by the fan-out limiter
    advance(5 * MIN);
    assert.equal(fired().length, 0);
    assert.equal(c.stats().timers, 0);
  });

  it('two Flows with different durations on the same alarm keep separate timers', async () => {
    await setArgs([alarmArgs({ minutes: 1 }), alarmArgs({ minutes: 10 })]);
    change('alarm_water', true);
    assert.equal(timers.size, 2);
    advance(MIN);
    assert.equal(fired().length, 1);
    advance(9 * MIN);
    assert.equal(fired().length, 2);
  });

  it('run listener only accepts the Flow whose arguments produced the event', async () => {
    await setArgs([alarmArgs({ minutes: 1 })]);
    change('alarm_water', true);
    advance(MIN);
    const [, state] = fired()[0];
    const run = cards.capability_alarm_sustained.run;
    assert.equal(await run(alarmArgs({ minutes: 1 }), state), true);
    assert.equal(await run(alarmArgs({ minutes: 2 }), state), false);
    assert.equal(await run({ ...alarmArgs({ minutes: 1 }), device: dev('other', {}) }, state), false);
  });

  it('measurement above: arms only beyond the limit, leaving clears, tokens carry the live value', async () => {
    const va = { device: d, capability: { id: 'measure_temperature' }, direction: 'above', threshold: 25, minutes: 10, mode: 'repeat', interval: 5 };
    await setArgs([], [va]);
    cards.capability_value_sustained.handlers.update();
    await tick();
    change('measure_temperature', 24);
    assert.equal(timers.size, 0);
    change('measure_temperature', 26);
    assert.equal(timers.size, 1);
    advance(4 * MIN);
    change('measure_temperature', 27); // still above: timer not reset
    advance(6 * MIN);
    const f = cards.capability_value_sustained.fired;
    assert.equal(f.length, 1);
    assert.deepEqual(f[0][0], { capability: 'measure_temperature', seconds: 600, count: 1, value: 27 });
    advance(5 * MIN);
    assert.equal(f.length, 2);
    change('measure_temperature', 25); // back to the limit (strict above) = cleared
    assert.equal(timers.size, 0);
    advance(60 * MIN);
    assert.equal(f.length, 2);
  });

  it('measurement below: non numeric or null values never arm', async () => {
    const va = { device: d, capability: { id: 'measure_temperature' }, direction: 'below', threshold: 5, minutes: 1, mode: 'once' };
    await setArgs([], [va]);
    change('measure_temperature', null);
    change('measure_temperature', 'cold');
    assert.equal(timers.size, 0);
    change('measure_temperature', 4);
    assert.equal(timers.size, 1);
  });

  it('device deleted: timers are dropped by the device-list sweep and a due timer does not fire', async () => {
    await setArgs([alarmArgs({ mode: 'repeat', interval: 1 })]);
    change('alarm_water', true);
    assert.equal(timers.size, 1);
    delete devices.d1;
    c.onDeviceListChanged();
    assert.equal(timers.size, 0);
    assert.equal(c.stats().timers, 0);
    assert.equal(c.stats().devices, 0);
  });

  it('device deleted without a sweep: the due timer notices and clears itself', async () => {
    await setArgs([alarmArgs()]);
    change('alarm_water', true);
    delete devices.d1;
    advance(5 * MIN);
    assert.equal(fired().length, 0);
    assert.equal(c.stats().timers, 0);
  });

  it('Flow removed or edited: its timer is pruned, nothing fires', async () => {
    await setArgs([alarmArgs()]);
    change('alarm_water', true);
    await setArgs([]);
    assert.equal(timers.size, 0);
    advance(10 * MIN);
    assert.equal(fired().length, 0);
    await setArgs([alarmArgs({ minutes: 2 })]); // new Flow while the alarm is already on: armed from the current state
    assert.equal(timers.size, 1);
    advance(2 * MIN);
    assert.equal(fired().length, 1);
  });

  it('app unload: destroy clears every timer, later events are ignored', async () => {
    await setArgs([alarmArgs({ mode: 'repeat', interval: 1 })]);
    change('alarm_water', true);
    advance(5 * MIN);
    assert.equal(timers.size, 1);
    c.destroy();
    assert.equal(timers.size, 0);
    change('alarm_water', false);
    change('alarm_water', true);
    assert.equal(timers.size, 0);
    assert.equal(c.stats().timers, 0);
  });

  it('guards: at most MAX_PER_DEVICE timers per device and MAX_TIMERS overall', async () => {
    const many = [];
    for (let i = 0; i < S.MAX_PER_DEVICE + 5; i++) {many.push(alarmArgs({ minutes: 1 + i }));}
    await setArgs(many);
    change('alarm_water', true);
    assert.equal(c.stats().timers, S.MAX_PER_DEVICE);
    assert.equal(timers.size, S.MAX_PER_DEVICE);
    assert.ok(S.MAX_TIMERS >= 128 && S.MAX_REPEATS <= 1440);
    c.destroy();
    assert.equal(timers.size, 0);
  });

  it('after a restart an alarm that is already on is armed by the delayed seed (devices not ready at first)', async () => {
    c.destroy();
    clock = 5000000; timers = new Map();
    values.alarm_water = true;
    const late = {};
    const h = makeHost(late);
    h.homey.flow.getTriggerCard('capability_alarm_sustained').args = [alarmArgs({ minutes: 1 })];
    c = new S.SustainedValueCards(h.host);
    c.register();
    await tick();
    assert.equal(c.stats().timers, 0, 'devices not resolvable yet');
    late.d1 = d;
    advance(95 * 1000); // seed delay (90 s)
    assert.equal(c.stats().timers, 1);
    advance(MIN);
    assert.equal(h.cards.capability_alarm_sustained.fired.length, 1);
    c.destroy();
    assert.equal(timers.size, 0);
  });
});

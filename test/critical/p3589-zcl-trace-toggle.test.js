'use strict';
// P3589 - UI toggle + bounded ZCL frame trace: default per app, live toggle, 72 h auto-off, rate limit, redaction.
// Builds on P3585 (ZclFrameTrace). Latin-1 only (P3320); no IEEE literal (P3120): sample ids are built at run time.
require('../_support/homey-stub');
const { describe, it, beforeEach, afterEach } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const trace = require(path.join(ROOT, 'lib', 'diagnostics', 'ZclFrameTrace.js'));

const BASTIEN_ID = 'com.dlnraja.tuya.zigbee.bastien';
const MAIN_ID = 'com.dlnraja.tuya.zigbee';
const STABLE_ID = 'com.dlnraja.tuya.zigbee.stable';
const KEY = 'zcl_debug_trace';
const UNTIL = 'zcl_debug_trace_until';

function fakeApp(id, initial) {
  const store = Object.assign({}, initial);
  const handlers = [];
  const logs = [];
  return {
    logs, store,
    log: (...a) => logs.push(a.join(' ')),
    homey: {
      manifest: { id },
      settings: {
        get: (k) => store[k],
        set: (k, v) => { store[k] = v; handlers.slice().forEach((h) => h(k)); },
        on: (ev, h) => { if (ev === 'set') { handlers.push(h); } },
      },
    },
  };
}

function manifestId() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, '.homeycompose', 'app.json'), 'utf8')).id;
}

describe('P3589 ZCL trace toggle: default per app, live toggle, bounds', () => {
  let saved; let calls; let clock; let timers; let lib; let origLog;
  beforeEach(() => {
    saved = process.env.ZCL_DEBUG;
    delete process.env.ZCL_DEBUG;
    trace._reset();
    calls = [];
    clock = 1700000000000;
    timers = [];
    origLog = function origLogFn() {};
    lib = { log: origLog };
    trace._deps.debug = (...a) => { calls.push(a); };
    trace._deps.debugLib = lib;
    trace._deps.now = () => clock;
    trace._deps.setTimeout = (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; };
    trace._deps.clearTimeout = (t) => { const i = timers.indexOf(t); if (i >= 0) { timers.splice(i, 1); } };
  });
  afterEach(() => {
    if (saved === undefined) { delete process.env.ZCL_DEBUG; } else { process.env.ZCL_DEBUG = saved; }
    trace._reset();
  });

  it('default is ON only for the Bastien app id, OFF for main and stable', () => {
    assert.strictEqual(trace.defaultOnFor(BASTIEN_ID), true);
    assert.strictEqual(trace.defaultOnFor(MAIN_ID), false);
    assert.strictEqual(trace.defaultOnFor(STABLE_ID), false);
    assert.strictEqual(trace.defaultOnFor(undefined), false);
  });

  it('this checkout: default matches its own manifest id (bastien ON, others OFF)', () => {
    const id = manifestId();
    const app = fakeApp(id, {});
    const r = trace.install(app);
    assert.strictEqual(r.on, /\.bastien$/.test(id), id);
    assert.strictEqual(app.store[KEY], /\.bastien$/.test(id), 'the effective default is written so the settings page shows it');
  });

  it('settings page of this checkout has the toggle on the right key and the right default', () => {
    const html = fs.readFileSync(path.join(ROOT, 'settings', 'index.html'), 'utf8');
    assert.ok(/id="zcltr"[^>]*setToggle\('zcl_debug_trace'/.test(html), 'checkbox wired to zcl_debug_trace');
    assert.ok(/ZCL frame trace/.test(html));
    const m = /var ZCL_TRACE_DEFAULT = (true|false);/.exec(html);
    assert.ok(m, 'ZCL_TRACE_DEFAULT const');
    assert.strictEqual(m[1] === 'true', /\.bastien$/.test(manifestId()));
    assert.ok(/Homey\.get\('zcl_debug_trace'/.test(html));
  });

  it('Bastien app: never set -> ON at start, narrow namespace, 72 h window armed, sink installed', () => {
    const app = fakeApp(BASTIEN_ID, {});
    const r = trace.install(app);
    assert.strictEqual(r.on, true);
    assert.strictEqual(r.source, 'app default');
    assert.deepStrictEqual(calls, [[true, 'zigbee-clusters*']]);
    assert.strictEqual(app.store[KEY], true);
    assert.strictEqual(app.store[UNTIL], clock + 72 * 3600 * 1000);
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(timers[0].ms, 72 * 3600 * 1000);
    assert.notStrictEqual(lib.log, origLog, 'rate limited sink replaces debug.log');
  });

  it('main / stable app: never set -> OFF, nothing hooked, no timer, debug lib untouched', () => {
    for (const id of [MAIN_ID, STABLE_ID]) {
      trace._reset();
      trace._deps.debug = (...a) => { calls.push(a); };
      trace._deps.debugLib = lib;
      trace._deps.setTimeout = (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; };
      const app = fakeApp(id, {});
      const r = trace.install(app);
      assert.strictEqual(r.on, false, id);
      assert.deepStrictEqual(calls, []);
      assert.strictEqual(timers.length, 0);
      assert.strictEqual(lib.log, origLog);
    }
  });

  it('a deliberate OFF in the Bastien app survives a restart', () => {
    const app = fakeApp(BASTIEN_ID, { zcl_debug_trace: false });
    assert.strictEqual(trace.install(app).on, false);
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(app.store[KEY], false);
  });

  it('live toggle without restart: on arms 72 h, off disables, restores debug.log, clears the window', () => {
    const app = fakeApp(MAIN_ID, {});
    trace.install(app);
    app.homey.settings.set(KEY, true);
    assert.strictEqual(trace.isEnabled(), true);
    assert.strictEqual(app.store[UNTIL], clock + 72 * 3600 * 1000);
    assert.notStrictEqual(lib.log, origLog);
    app.homey.settings.set(KEY, false);
    assert.strictEqual(trace.isEnabled(), false);
    assert.strictEqual(lib.log, origLog, 'debug.log restored');
    assert.strictEqual(app.store[UNTIL], 0);
    assert.strictEqual(timers.length, 0, 'timer cleared');
    assert.deepStrictEqual(calls, [[true, 'zigbee-clusters*'], [false]]);
    app.homey.settings.set(KEY, true);
    assert.strictEqual(trace.isEnabled(), true, 'toggle back on works again');
  });

  it('auto-off after 72 h: timer fires -> trace off, setting false, window cleared, one log line', () => {
    const app = fakeApp(BASTIEN_ID, {});
    trace.install(app);
    clock += 72 * 3600 * 1000 + 5;
    timers[0].fn();
    assert.strictEqual(trace.isEnabled(), false);
    assert.strictEqual(app.store[KEY], false);
    assert.strictEqual(app.store[UNTIL], 0);
    assert.strictEqual(lib.log, origLog);
    assert.ok(app.logs.some((l) => /auto-off after 72 h/.test(l)), app.logs.join(' | '));
    app.homey.settings.set(KEY, true);
    assert.strictEqual(trace.isEnabled(), true, 're-enabled by the toggle');
    assert.strictEqual(app.store[UNTIL], clock + 72 * 3600 * 1000, 'fresh window');
  });

  it('restart inside the window keeps the original end; restart after it stays OFF', () => {
    const until = clock + 3600 * 1000;
    const a1 = fakeApp(BASTIEN_ID, { zcl_debug_trace: true, zcl_debug_trace_until: until });
    assert.strictEqual(trace.install(a1).on, true);
    assert.strictEqual(a1.store[UNTIL], until);
    assert.strictEqual(timers[0].ms, 3600 * 1000);
    trace._reset();
    trace._deps.debug = (...a) => { calls.push(a); };
    trace._deps.debugLib = lib;
    trace._deps.now = () => clock;
    clock = until + 1;
    const a2 = fakeApp(BASTIEN_ID, { zcl_debug_trace: true, zcl_debug_trace_until: until });
    assert.strictEqual(trace.install(a2).on, false);
    assert.strictEqual(a2.store[KEY], false);
  });

  it('env ZCL_DEBUG=1 (developer run): on, no auto-off timer, setting cannot switch it off', () => {
    process.env.ZCL_DEBUG = '1';
    const app = fakeApp(MAIN_ID, {});
    assert.strictEqual(trace.install(app).on, true);
    assert.strictEqual(timers.length, 0);
    app.homey.settings.set(KEY, false);
    assert.strictEqual(trace.isEnabled(), true);
  });

  it('no sink -> no trace (a default-on trace is never unbounded), unless it is a developer env run', () => {
    trace._deps.debugLib = null;
    const real = require('module')._resolveFilename;
    require('module')._resolveFilename = function patched(req) {
      if (req === 'zigbee-clusters') { throw new Error('nope'); }
      return real.apply(this, arguments);
    };
    try {
      const app = fakeApp(BASTIEN_ID, {});
      assert.strictEqual(trace.install(app).on, false);
      assert.deepStrictEqual(calls, []);
      assert.ok(app.logs.some((l) => /sink unavailable/.test(l)));
    } finally { require('module')._resolveFilename = real; }
  });

  it('rate limit: at most RATE_MAX_LINES per window, one "dropped" summary on the next window', () => {
    const app = fakeApp(BASTIEN_ID, {});
    trace.install(app);
    const before = app.logs.length;
    for (let i = 0; i < 1000; i++) { lib.log('frame', i); }
    const frames = app.logs.slice(before).filter((l) => /^\[ZCL-FRAME\]/.test(l));
    assert.strictEqual(frames.length, trace.RATE_MAX_LINES);
    clock += trace.RATE_WINDOW_MS + 1;
    lib.log('next window');
    const summary = app.logs.filter((l) => /\[ZCL-TRACE\] dropped 900 lines/.test(l));
    assert.strictEqual(summary.length, 1, app.logs.slice(-3).join(' | '));
    assert.ok(app.logs[app.logs.length - 1].indexOf('next window') > 0);
    const st = trace.getStatus();
    assert.strictEqual(st.dropped, 900);
  });

  it('storm breaker: a flood of lines in one window switches the trace off and persists it', () => {
    const app = fakeApp(BASTIEN_ID, {});
    trace.install(app);
    for (let i = 0; i < trace.RATE_MAX_LINES + trace.STORM_DROPPED + 5; i++) { lib.log('x'); }
    assert.strictEqual(trace.isEnabled(), false);
    assert.strictEqual(app.store[KEY], false);
    assert.strictEqual(lib.log, origLog);
  });

  it('lines are capped, ANSI stripped and carry no IEEE / MAC / key / IP', () => {
    const app = fakeApp(BASTIEN_ID, {});
    trace.install(app);
    const hex = (n) => 'a1'.repeat(n / 2);
    const ieee = hex(16);
    const mac = [1, 2, 3, 4, 5, 6].map(() => 'b2').join(':');
    const key = hex(32);
    const ip = [192, 168, 1, 20].join('.');
    lib.log('\u001b[32mframe\u001b[0m ' + ieee + ' 0x' + ieee + ' ' + mac + ' ' + key + ' ' + ip + ' ' + 'z'.repeat(2000));
    const line = app.logs[app.logs.length - 1];
    assert.ok(line.length <= trace.MAX_LINE + 20, 'length ' + line.length);
    assert.ok(!line.includes(ieee) && !line.includes(mac) && !line.includes(key) && !line.includes(ip), line.slice(0, 120));
    assert.ok(!/\u001b/.test(line));
    assert.ok(/<ieee>/.test(line) && /<mac>/.test(line) && /<key>/.test(line) && /<ip>/.test(line), line.slice(0, 160));
    assert.strictEqual(trace.redact(null), '');
  });

  it('a throwing settings backend or sink never reaches the caller', () => {
    const app = fakeApp(BASTIEN_ID, {});
    app.homey.settings.set = () => { throw new Error('boom'); };
    assert.doesNotThrow(() => trace.install(app));
    trace._reset();
    trace._state.log = () => {};
    assert.doesNotThrow(() => trace._sinkLine('x'));
  });

  it('constants: 72 h window, 100 lines per 10 s, 400 chars, sources are Latin-1 and app.json under budget', () => {
    assert.strictEqual(trace.AUTO_OFF_MS, 72 * 3600 * 1000);
    assert.strictEqual(trace.RATE_MAX_LINES, 100);
    assert.strictEqual(trace.RATE_WINDOW_MS, 10000);
    assert.strictEqual(trace.MAX_LINE, 400);
    for (const f of ['lib/diagnostics/ZclFrameTrace.js', 'test/critical/p3589-zcl-trace-toggle.test.js']) {
      const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
      for (let i = 0; i < s.length; i++) { assert.ok(s.charCodeAt(i) < 256, f + ' non-Latin-1 char at ' + i); }
    }
    assert.ok(fs.statSync(path.join(ROOT, 'app.json')).size < 3229468);
  });
});

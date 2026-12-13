'use strict';
// P3585 - optional ZCL frame trace + rejected-write log + bounded ring of recent ZCL writes in the diag.
// Inspired by Gabriel Pedrosa Machado (gpmachado), MIT, Copyright (c) 2025-2026 Gabriel Pedrosa Machado:
// lib/zclDebug.js (setupZclDebug, writeAttributesVerbose) in github.com/gpmachado/com.gpm.tuya.
// Observation only: detection (IAS / ZCL / DP) and the P3011 memorisation logic are not touched.
require('../_support/homey-stub');
const { describe, it, beforeEach, afterEach } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const trace = require(path.join(ROOT, 'lib', 'diagnostics', 'ZclFrameTrace.js'));
const DDS = require(path.join(ROOT, 'lib', 'diagnostics', 'DeviceDiagSnapshot.js'));
const guard = require(path.join(ROOT, 'lib', 'zigbee', 'ZclUnsupportedGuard.js'));

function fakeApp(initial) {
  const store = Object.assign({}, initial);
  const handlers = [];
  const logs = [];
  return {
    logs, store, handlers,
    log: (...a) => logs.push(a.join(' ')),
    homey: {
      settings: {
        get: (k) => store[k],
        set: (k, v) => { store[k] = v; handlers.forEach((h) => h(k)); },
        on: (ev, h) => { if (ev === 'set') { handlers.push(h); } },
      },
    },
  };
}

describe('P3585 ZclFrameTrace (optional ZCL frame trace, OFF by default)', () => {
  let saved; let calls;
  beforeEach(() => {
    saved = process.env.ZCL_DEBUG;
    delete process.env.ZCL_DEBUG;
    trace._reset();
    calls = [];
    trace._deps.debug = (flag) => { calls.push(flag); };
  });
  afterEach(() => {
    if (saved === undefined) { delete process.env.ZCL_DEBUG; } else { process.env.ZCL_DEBUG = saved; }
    trace._reset();
  });

  it('is OFF by default: zigbee-clusters debug() is never called', () => {
    const app = fakeApp({});
    const r = trace.install(app);
    assert.strictEqual(r.on, false);
    assert.strictEqual(trace.isEnabled(), false);
    assert.deepStrictEqual(calls, []);
  });

  it('app setting zcl_debug_trace=true turns it on at install, debug(true) once', () => {
    const app = fakeApp({ zcl_debug_trace: true });
    const r = trace.install(app);
    assert.strictEqual(r.on, true);
    assert.strictEqual(r.source, 'setting');
    assert.deepStrictEqual(calls, [true]);
    assert.ok(app.logs.some((l) => /\[ZCL-TRACE\] ON/.test(l)));
  });

  it('setting is live: set true -> on, set false -> off (debug(false) only because we enabled it)', () => {
    const app = fakeApp({});
    trace.install(app);
    app.homey.settings.set('some_other_key', true);
    assert.deepStrictEqual(calls, []);
    app.homey.settings.set('zcl_debug_trace', true);
    assert.strictEqual(trace.isEnabled(), true);
    app.homey.settings.set('zcl_debug_trace', false);
    assert.strictEqual(trace.isEnabled(), false);
    assert.deepStrictEqual(calls, [true, false]);
  });

  it('turning it off when it was never on does not call debug(false) (does not disable others)', () => {
    trace.setEnabled(false, 'manual');
    assert.deepStrictEqual(calls, []);
  });

  it('env ZCL_DEBUG=1 turns it on and wins over a later setting change', () => {
    process.env.ZCL_DEBUG = '1';
    const app = fakeApp({});
    const r = trace.install(app);
    assert.strictEqual(r.on, true);
    assert.ok(/env/.test(r.source));
    app.homey.settings.set('zcl_debug_trace', false);
    assert.strictEqual(trace.isEnabled(), true, 'env wins for the whole run');
    assert.deepStrictEqual(calls, [true]);
  });

  it('install is idempotent and never throws on a broken app object', () => {
    trace.install(fakeApp({ zcl_debug_trace: true }));
    trace.install(fakeApp({}));
    assert.deepStrictEqual(calls, [true]);
    trace._reset();
    assert.doesNotThrow(() => trace.install(null));
    assert.doesNotThrow(() => trace.install({ homey: { settings: { get() { throw new Error('boom'); } } } }));
  });

  it('a throwing debug backend never reaches the caller', () => {
    trace._deps.debug = () => { throw new Error('boom'); };
    assert.doesNotThrow(() => trace.setEnabled(true, 'manual'));
    assert.strictEqual(trace.isEnabled(), false);
  });
});

function makeFakeLib() {
  const behaviour = { write: null };
  class Cluster {
    constructor(endpoint) { this._endpoint = endpoint; }
    async readAttributes() { return {}; }
    async writeAttributes(attrs) { return behaviour.write(attrs); }
    async configureReporting() { return {}; }
    static addCluster(C) { this.clusters[C.ID] = C; this.clusters[C.NAME] = C; }
    static getCluster(k) { return this.clusters[k]; }
  }
  Cluster.clusters = {};
  class OnOff extends Cluster {
    static get ID() { return 6; }
    static get NAME() { return 'onOff'; }
    static get COMMANDS() { return {}; }
  }
  OnOff.attributes = { onOff: { id: 0 }, powerOnState: { id: 0x8002 }, ro: { id: 3 } };
  OnOff.attributesById = { 0: { name: 'onOff' }, 0x8002: { name: 'powerOnState' }, 3: { name: 'ro' } };
  Cluster.addCluster(OnOff);
  class Endpoint { async handleZCLFrame() { return null; } }
  return { lib: { Cluster, Endpoint }, OnOff, behaviour };
}

function fakeDevice(name) {
  const store = {};
  const lines = [];
  return {
    lines, store,
    driver: { id: 'wall_switch_3gang_1way' },
    getName: () => name,
    getData: () => ({}),
    getSetting: () => null,
    getAvailable: () => true,
    getCapabilities: () => ['onoff'],
    getStoreValue: (k) => store[k],
    setStoreValue: async (k, v) => { store[k] = v; },
    log: (...a) => lines.push(a.join(' ')),
    error: (...a) => lines.push('ERR ' + a.join(' ')),
    zclNode: { endpoints: {} },
    homey: { app: { log: (...a) => lines.push(a.join(' ')) } },
  };
}

describe('P3585 ZclUnsupportedGuard: rejected-write log + write observer', () => {
  let F; let node; let cl; let dev;
  beforeEach(() => {
    F = makeFakeLib();
    assert.strictEqual(guard.install(F.lib), true);
    trace.wireWriteObserver();
    node = {};
    cl = new F.OnOff({ _node: node, _endpointId: 2 });
    dev = fakeDevice('Kitchen Lamp 42');
    guard.linkDevice(dev, node);
    guard.setEnabled(true);
  });

  it('logs a clear line when the device rejects a write (status not SUCCESS), response unchanged', async () => {
    F.behaviour.write = () => ({ attributes: [{ status: 'UNSUPPORTED_ATTRIBUTE', id: 0x8002 }] });
    const r = await cl.writeAttributes({ powerOnState: 1 });
    assert.strictEqual(r.attributes[0].status, 'UNSUPPORTED_ATTRIBUTE');
    const l = dev.lines.filter((x) => /\[ZCL-WRITE\] Device REJECTED/.test(x));
    assert.strictEqual(l.length, 1, dev.lines.join(' | '));
    assert.ok(/'powerOnState' on ep2 onOff: UNSUPPORTED_ATTRIBUTE/.test(l[0]), l[0]);
  });

  it('keeps the P3011 memorisation: the next identical write is answered locally (no second log, not re-sent)', async () => {
    let sent = 0;
    F.behaviour.write = () => { sent++; return { attributes: [{ status: 'READ_ONLY', id: 3 }] }; };
    await cl.writeAttributes({ ro: 1 });
    await assert.rejects(cl.writeAttributes({ ro: 1 }), (e) => e.cached === true && e.zclStatus === 'READ_ONLY');
    assert.strictEqual(sent, 1);
    assert.strictEqual(dev.lines.filter((x) => /REJECTED/.test(x)).length, 1);
  });

  it('an accepted write logs nothing and is recorded as SUCCESS in the ring', async () => {
    F.behaviour.write = () => ({ attributes: [{ status: 'SUCCESS' }] });
    await cl.writeAttributes({ onOff: true });
    assert.strictEqual(dev.lines.filter((x) => /REJECTED/.test(x)).length, 0);
    const line = DDS.buildZclWriteLine(dev, 3);
    assert.ok(/ep2\/onOff\/onOff=SUCCESS@/.test(line), line);
  });

  it('a thrown write error is recorded as ERR:<status> and rethrown unchanged', async () => {
    F.behaviour.write = () => { throw Object.assign(new Error('Timeout: Expected Response'), {}); };
    await assert.rejects(cl.writeAttributes({ onOff: false }), /Timeout/);
    const line = DDS.buildZclWriteLine(dev, 4);
    assert.ok(/ep2\/onOff\/onOff=ERR:/.test(line), line);
  });

  it('observer errors never break a write', async () => {
    guard.onWrite(() => { throw new Error('observer boom'); });
    F.behaviour.write = () => ({ attributes: [{ status: 'SUCCESS' }] });
    const r = await cl.writeAttributes({ onOff: true });
    assert.strictEqual(r.attributes[0].status, 'SUCCESS');
  });
});

describe('P3585 DeviceDiagSnapshot ZCL write ring', () => {
  it('keeps at most 12 writes, newest last, bounded line, no device name / IEEE / values', () => {
    const name = 'Garage Door Relay 7';
    const dev = fakeDevice(name);
    for (let i = 0; i < 20; i++) { DDS.recordZclWrite(dev, 1, 'onOff', 'attr' + i, 'SUCCESS'); }
    const line = DDS.buildZclWriteLine(dev, 5);
    assert.strictEqual(DDS.MAX_ZCL_WRITES, 12);
    assert.ok(/n=12 /.test(line), line);
    assert.ok(!/attr7\b/.test(line) && /attr8\b/.test(line) && /attr19\b/.test(line), line);
    assert.ok(line.length < 1000, 'line length ' + line.length);
    assert.ok(!line.includes(name) && /\[IEEE-5\]/.test(line), line);
  });

  it('adds the chosen power-on method (p3579_pob_method store key) to the line and to power-on writes', () => {
    const dev = fakeDevice('Hall Switch');
    dev.store.p3579_pob_method = { method: 'zcl_0x8002', verified: true, at: 1 };
    DDS.recordZclWrite(dev, 1, 'onOff', 'powerOnState', 'SUCCESS');
    DDS.recordZclWrite(dev, 1, 'onOff', 'onOff', 'SUCCESS');
    const line = DDS.buildZclWriteLine(dev, 1);
    assert.ok(/pob=zcl_0x8002/.test(line), line);
    assert.ok(/powerOnState=SUCCESS@\S*\+zcl_0x8002/.test(line), line);
    assert.ok(!/onOff\/onOff=SUCCESS@\S*\+/.test(line), 'plain writes do not carry the method');
  });

  it('sanitises garbage names / statuses and never throws', () => {
    const dev = fakeDevice('X Y');
    assert.doesNotThrow(() => DDS.recordZclWrite(dev, 'zz', { a: 1 }, 'bad name; drop\n', null));
    assert.doesNotThrow(() => DDS.recordZclWrite(null, 1, 'c', 'a', 'SUCCESS'));
    assert.doesNotThrow(() => DDS.recordZclWrite(undefined));
    const line = DDS.buildZclWriteLine(dev, 2);
    assert.ok(!/[\s;]w=.*[ ;]/.test(line.split(' w=')[1] || ''), line);
    assert.strictEqual(DDS.buildZclWriteLine({}, 1), '');
  });

  it('dumpDevice emits the extra line only when the ring is not empty; main line size unchanged', () => {
    const dev = fakeDevice('Plain Dev');
    DDS.dumpDevice(dev, 'test', 1);
    assert.strictEqual(dev.lines.filter((l) => /\[DIAG-ZCLW\]/.test(l)).length, 0);
    const before = DDS.buildLine(dev, 1, 'test');
    DDS.recordZclWrite(dev, 1, 'onOff', 'onOff', 'SUCCESS');
    const after = DDS.buildLine(dev, 1, 'test');
    assert.ok(!/DIAG-ZCLW/.test(after) && before.length === after.length, 'main line not enlarged');
    dev.lines.length = 0;
    DDS.dumpDevice(dev, 'test', 1);
    assert.strictEqual(dev.lines.filter((l) => /\[DIAG-ZCLW\]/.test(l)).length, 1, dev.lines.join(' | '));
  });
});

describe('P3585 wiring, size and encoding guards', () => {
  const files = [
    'lib/diagnostics/ZclFrameTrace.js', 'lib/diagnostics/DeviceDiagSnapshot.js',
    'lib/zigbee/ZclUnsupportedGuard.js', 'test/critical/p3585-zcl-debug-trace.test.js',
  ];
  it('new / touched files are Latin-1 only (p3320)', () => {
    for (const f of files) {
      const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
      for (let i = 0; i < s.length; i++) { assert.ok(s.charCodeAt(i) < 256, f + ' has a non-Latin-1 char at ' + i); }
    }
  });
  it('app.js installs ZclFrameTrace once, inside try/catch; the module has no top-level debug(true)', () => {
    const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    assert.strictEqual((app.match(/ZclFrameTrace'\)\.install\(this\)/g) || []).length, 1);
    assert.ok(/try \{ require\('\.\/lib\/diagnostics\/ZclFrameTrace'\)\.install\(this\); \} catch/.test(app));
    const src = fs.readFileSync(path.join(ROOT, 'lib/diagnostics/ZclFrameTrace.js'), 'utf8');
    assert.ok(!/^\s*(const|let|var)\s+.*require\(['"]zigbee-clusters['"]\)/m.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'zigbee-clusters is required lazily');
    assert.ok(/MIT/.test(src) && /Gabriel Pedrosa Machado/.test(src), 'MIT attribution');
  });
  it('no new app.json setting: app.json stays under the 3,229,468 B budget', () => {
    const size = fs.statSync(path.join(ROOT, 'app.json')).size;
    assert.ok(size < 3229468, 'app.json is ' + size + ' B');
  });
  it('the existing guard API is intact', () => {
    for (const k of ['install', 'setEnabled', 'linkDevice', 'deviceFor', 'lookup', 'snapshot', 'forget', 'guardClusterClass']) {
      assert.strictEqual(typeof guard[k], 'function', k);
    }
    assert.strictEqual(typeof guard.onWrite, 'function');
  });
});

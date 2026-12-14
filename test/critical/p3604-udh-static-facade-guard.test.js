'use strict';
// P3604 - UnifiedSensorBase vs the static UniversalDataHandler facade (14/12/2026).
// Diag ZG-204Z (v9.0.1695): "[WARN] Universal Data Handler failed: this.universalDataHandler.initialize is not a function".
// lib/devices/UnifiedSensorBase.js loads lib/utils/UniversalDataHandler (static helpers only: no initialize, no on) and
// called new X().initialize(zclNode). The call is now guarded (typeof initialize/on === 'function'); the facade is NOT
// rewired to lib/UniversalDataHandler (different contract). Replay: the real try/catch block is extracted from the source
// and run against the real facade.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'lib', 'devices', 'UnifiedSensorBase.js'), 'utf8');
const Facade = require(path.join(ROOT, 'lib', 'utils', 'UniversalDataHandler'));

function extractBlock() {
  const start = SRC.indexOf('this.universalDataHandler = new UniversalDataHandler(this');
  const tryAt = SRC.lastIndexOf('try {', start);
  const endMark = "this.log('[PKG] Falling back to legacy handlers...');";
  const end = SRC.indexOf('}', SRC.indexOf(endMark, start)) + 1;
  assert.ok(start > 0 && tryAt > 0 && end > start, 'UDH init block not found in UnifiedSensorBase.js');
  return SRC.slice(tryAt, end);
}

function fakeDevice() {
  const logs = [];
  return { logs, log: (...a) => logs.push(a.join(' ')), protocolOptimizer: null, safeSetCapabilityValue: async () => {} };
}

async function replay(Ctor) {
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const fn = new AsyncFunction('UniversalDataHandler', 'zclNode', extractBlock());
  const dev = fakeDevice();
  await fn.call(dev, Ctor, { endpoints: { 1: { clusters: {} } } });
  return dev;
}

describe('P3604 UnifiedSensorBase guards the static UniversalDataHandler facade', () => {
  it('premise: lib/utils/UniversalDataHandler is a static facade without initialize/on', () => {
    const inst = new Facade();
    assert.strictEqual(typeof inst.initialize, 'undefined');
    assert.strictEqual(typeof inst.on, 'undefined');
  });

  it('UnifiedSensorBase still loads the lib/utils facade (not rewired)', () => {
    assert.ok(/require\('\.\.\/utils\/UniversalDataHandler'\)/.test(SRC));
  });

  it('replay with the real facade: no "initialize is not a function", handler cleared, no failure path', async () => {
    const dev = await replay(Facade);
    const all = dev.logs.join('\n');
    assert.ok(!/is not a function/.test(all), all);
    assert.ok(!/Universal Data Handler failed/.test(all), all);
    assert.ok(/static facade here/.test(all), all);
    assert.strictEqual(dev.universalDataHandler, null);
  });

  it('replay with an instance handler (initialize + on): initialize runs and listeners are wired', async () => {
    const seen = { init: 0, on: [] };
    class Inst { async initialize() { seen.init++; } on(ev) { seen.on.push(ev); } }
    const dev = await replay(Inst);
    assert.strictEqual(seen.init, 1);
    assert.deepStrictEqual(seen.on.sort(), ['capability', 'dp', 'zcl']);
    assert.ok(dev.universalDataHandler instanceof Inst);
  });
});

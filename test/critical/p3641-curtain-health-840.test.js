'use strict';
// WHY(P3641 / GH#840): battery curtain blinds lost after a Bridge restart never recovered.
// _commFailures was never incremented (health monitor dead code) and _wakeUpDevice
// swallowed timeouts (failed probe looked responsive). Fix: truthful boolean probe,
// failure arming, bounded battery-only probe series (max 4, backoff, then park),
// one DP refresh on return, never setUnavailable, never replay a movement.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

const CurtainMotorDevice = require('../../drivers/curtain_motor/device');

function makeDevice({ mains = false, probeResults = [] } = {}) {
  const dev = Object.create(CurtainMotorDevice.prototype);
  const timers = [];
  dev._destroyed = false;
  dev.log = () => {};
  dev.error = () => {};
  dev.homey = {
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) { t.cleared = true; } },
  };
  Object.defineProperty(dev, 'mainsPowered', { get: () => mains });
  dev._probeCalls = 0;
  dev._wakeUpDevice = async () => {
    dev._probeCalls += 1;
    return probeResults.length ? probeResults.shift() : false;
  };
  dev._refreshes = [];
  dev.tuyaEF00Manager = { requestAllDPs: async (opts) => { dev._refreshes.push(opts); } };
  dev._warnings = [];
  dev.setWarning = async (m) => { dev._warnings.push(m); };
  dev.unsetWarning = async () => { dev._warnings = []; };
  dev._timers = timers;
  return dev;
}

describe('P3641 curtain_motor health recovery (#840)', () => {
  it('mains-powered covers get no probe timer at all', () => {
    const dev = makeDevice({ mains: true });
    dev._startHealthMonitor();
    assert.strictEqual(dev._timers.length, 0);
    dev._armHealthProbe();
    assert.strictEqual(dev._timers.length, 0);
  });

  it('battery boot probe is scheduled after 10 min grace, skipped if heard since init', async () => {
    const dev = makeDevice({ probeResults: [true] });
    dev._startHealthMonitor();
    assert.strictEqual(dev._timers.length, 1);
    assert.strictEqual(dev._timers[0].ms, 10 * 60 * 1000);
    dev._lastCommSuccess = Date.now() + 1000;
    await dev._runHealthProbe(true);
    assert.strictEqual(dev._probeCalls, 0);
  });

  it('unanswered probes back off 10/20/40, warn at 3, park after 4, never unavailable', async () => {
    const dev = makeDevice({ probeResults: [false, false, false, false] });
    dev._startHealthMonitor();
    dev._healthTimer = null;
    for (let i = 0; i < 4; i += 1) {
      await dev._runHealthProbe(i === 0);
      dev._healthTimer = null;
    }
    assert.strictEqual(dev._probeCalls, 4);
    assert.strictEqual(dev._healthAttempts, 4);
    assert.strictEqual(dev._warnings.length, 1);
    assert.deepStrictEqual(dev._timers.slice(1).map((t) => t.ms), [10, 20, 40].map((m) => m * 60 * 1000));
    assert.strictEqual(dev._refreshes.length, 0);
  });

  it('answered probe resets failures and refreshes DP state exactly once', async () => {
    const dev = makeDevice({ probeResults: [true] });
    dev._startHealthMonitor();
    dev._healthTimer = null;
    dev._commFailures = 2;
    await dev._runHealthProbe(true);
    assert.strictEqual(dev._commFailures, 0);
    assert.strictEqual(dev._healthAttempts, 0);
    assert.deepStrictEqual(dev._refreshes, [{ awake: true }]);
  });

  it('command failure arms a probe; RX success cancels it', () => {
    const dev = makeDevice({});
    dev._startHealthMonitor();
    dev._healthTimer = null;
    dev._timers.length = 0;
    dev._noteCoverCommFailure();
    assert.strictEqual(dev._commFailures, 1);
    assert.strictEqual(dev._timers.length, 1);
    assert.strictEqual(dev._timers[0].ms, 5 * 60 * 1000);
    dev._noteCoverCommSuccess();
    assert.strictEqual(dev._commFailures, 0);
    assert.strictEqual(dev._timers[0].cleared, true);
  });
});

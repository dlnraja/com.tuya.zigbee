'use strict';
// P3652 (GH#773, TS0501B _TZ3210_f8dqbuze / _TZ3210_4zinq6io):
// Bound ZCL command timeouts (< 3500ms) and total fallback budget (< 7500ms),
// fall back ONCE to { waitForResponse: false } on ZCL timeout instead of cascading
// through 9 strategies or inert 0xEF00 Tuya DP writes, debounce rapid dim drags,
// and cache _workingDimStrategy.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

function makeLed(modelId, opts = {}) {
  const Dev = require('../../drivers/led_controller_dimmable/device');
  const d = Object.create(Dev.prototype);
  const listeners = {};
  const calls = [];
  d.log = () => {};
  d.error = () => {};
  d.registerCapabilityListener = (cap, fn) => { listeners[cap] = fn; };
  d.markAppCommand = (ep, val) => { calls.push(['markApp', ep, val]); };
  d._ledModelId = modelId;
  d._zclCmdTimeoutMs = opts.zclTimeoutMs || 80;
  d._dimBudgetMs = opts.budgetMs || 400;
  d._dimDebounceMs = opts.debounceMs !== undefined ? opts.debounceMs : 0;
  d._tuyaCluster = opts.tuya === false ? null : {};
  d._sendTuyaDP = async (dp, v) => { calls.push(['dp', dp, v]); };
  d._onOffCluster = opts.onOff || {
    setOn: async (_a, o) => { calls.push(['setOn', o]); },
    setOff: async (_a, o) => { calls.push(['setOff', o]); }
  };
  const defaultLevel = {
    moveToLevelWithOnOff: async (a, o) => { calls.push(['moveToLevelWithOnOff', a.level, a.transitionTime, o]); },
    moveToLevel: async (a, o) => { calls.push(['moveToLevel', a.level, a.transitionTime, o]); }
  };
  d._levelCluster = opts.level === false ? null : opts.level || defaultLevel;

  d._registerCapabilityListeners();
  return { d, calls, listeners };
}

describe('P3652 GH#773 TS0501B bounded ZCL timeout, dim debounce & strategy cache', () => {
  it('TS0501B dim ZCL timeout resolves via single waitForResponse:false fallback without touching 0xEF00', async () => {
    const { d, calls, listeners } = makeLed('TS0501B', {
      zclTimeoutMs: 60,
      budgetMs: 400,
      level: {
        moveToLevelWithOnOff: (a, o) => {
          calls.push(['moveToLevelWithOnOff', a.level, o]);
          if (o && o.waitForResponse === false) {
            return Promise.resolve();
          }
          // Simulate slow/missing ZCL DefaultResponse (Z2M #27686 quirk)
          return new Promise(() => {});
        },
        moveToLevel: async (a, o) => {
          calls.push(['moveToLevel', a.level, o]);
        }
      }
    });

    const t0 = Date.now();
    await listeners.dim(0.5);
    const elapsed = Date.now() - t0;

    assert.ok(elapsed < 350, `Expected fast bounded resolution, got ${elapsed}ms`);
    assert.ok(calls.some((c) => c[0] === 'markApp' && c[1] === 1 && c[2] === true));
    const zclCalls = calls.filter((c) => c[0] === 'moveToLevelWithOnOff');
    assert.strictEqual(zclCalls.length, 2, 'Expected 1 timed-out ZCL attempt + 1 non-blocking fallback');
    assert.strictEqual(zclCalls[0][2].timeout, 60);
    assert.strictEqual(zclCalls[1][2].waitForResponse, false);
    assert.ok(!calls.some((c) => c[0] === 'moveToLevel'), 'Must not cascade to other ZCL strategies on timeout');
    assert.ok(!calls.some((c) => c[0] === 'dp'), 'Must not fall through to inert 0xEF00 Tuya DP on TS0501B timeout');
    assert.strictEqual(d._workingDimStrategy, 'moveToLevelWithOnOff (t=0)');
  });

  it('caches _workingDimStrategy and tries it first on subsequent dim calls', async () => {
    let firstAttemptCount = 0;
    const { d, calls, listeners } = makeLed('TS0501B', {
      level: {
        moveToLevelWithOnOff: async () => {
          firstAttemptCount += 1;
          throw new Error('UNSUP_CMD');
        },
        moveToLevel: async (a, o) => {
          calls.push(['moveToLevel', a.level, a.transitionTime, o]);
        }
      }
    });

    await listeners.dim(0.4);
    assert.strictEqual(d._workingDimStrategy, 'moveToLevel (t=0)');
    assert.strictEqual(firstAttemptCount, 2, 'First call probes moveToLevelWithOnOff (t=0, t=10) before moveToLevel');

    await listeners.dim(0.8);
    assert.strictEqual(firstAttemptCount, 2, 'Second call must reuse cached moveToLevel (t=0) first without re-probing failed strategy');
    const levelCalls = calls.filter((c) => c[0] === 'moveToLevel');
    assert.strictEqual(levelCalls.length, 2);
    assert.strictEqual(levelCalls[1][1], Math.round(0.8 * 254));
  });

  it('debounces rapid dim slider drags so only the latest level is sent', async () => {
    const { calls, listeners } = makeLed('TS0501B', { debounceMs: 50 });

    const p1 = listeners.dim(0.2);
    const p2 = listeners.dim(0.5);
    const p3 = listeners.dim(0.9);
    await Promise.all([p1, p2, p3]);

    const zclCalls = calls.filter((c) => c[0] === 'moveToLevelWithOnOff');
    assert.strictEqual(zclCalls.length, 1, 'Rapid drags must coalesce to a single Zigbee command');
    assert.strictEqual(zclCalls[0][1], Math.round(0.9 * 254));
  });

  it('TS0501B onoff ZCL timeout resolves via waitForResponse:false fallback without 0xEF00 storm', async () => {
    const { calls, listeners } = makeLed('TS0501B', {
      zclTimeoutMs: 60,
      onOff: {
        setOn: (_a, o) => {
          calls.push(['setOn', o]);
          if (o && o.waitForResponse === false) { return Promise.resolve(); }
          return new Promise(() => {});
        },
        setOff: (_a, o) => {
          calls.push(['setOff', o]);
          if (o && o.waitForResponse === false) { return Promise.resolve(); }
          return new Promise(() => {});
        }
      }
    });

    const t0 = Date.now();
    await listeners.onoff(false);
    const elapsed = Date.now() - t0;

    assert.ok(elapsed < 350, `Expected fast bounded onoff resolution, got ${elapsed}ms`);
    assert.ok(calls.some((c) => c[0] === 'markApp' && c[1] === 1 && c[2] === false));
    const offCalls = calls.filter((c) => c[0] === 'setOff');
    assert.strictEqual(offCalls.length, 2);
    assert.strictEqual(offCalls[0][1].timeout, 60);
    assert.strictEqual(offCalls[1][1].waitForResponse, false);
    assert.ok(!calls.some((c) => c[0] === 'dp'), 'Must not fall through to inert 0xEF00 Tuya DP1 on TS0501B timeout');
  });
});

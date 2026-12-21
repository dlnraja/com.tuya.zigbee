'use strict';
// P3659: timers backing awaited Promises in LEDControllerDimmableDevice (_runWithTimeout,
// _scheduleDim) must stay ref'd while pending so Node 22 node:test does not drain the event
// loop early with "Promise resolution is still pending but the event loop has already resolved".
// Both timers are still cleared deterministically on settle, supersede, or onDeleted().
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

function makeLed() {
  const Dev = require('../../drivers/led_controller_dimmable/device');
  const d = Object.create(Dev.prototype);
  const timers = [];
  const cleared = [];
  d.log = () => {};
  d.error = () => {};
  d.homey = {
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => {
      cleared.push(t);
      clearTimeout(t);
    }
  };
  d._ledModelId = 'TS0501B';
  d._zclCmdTimeoutMs = 60;
  d._dimBudgetMs = 300;
  d._dimDebounceMs = 40;
  d._executeDim = async () => {};
  return { d, timers, cleared };
}

describe('P3659 led_controller_dimmable awaited timers stay refd and clean up', () => {
  it('_runWithTimeout keeps its timer refd while pending and clears it on settle', async () => {
    const { d, timers, cleared } = makeLed();
    const p = d._runWithTimeout(() => new Promise(() => {}), 50, 'hang');
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(timers[0].hasRef(), true, '_runWithTimeout timer must stay refd while awaited');
    await assert.rejects(() => p, (err) => err && err.code === 'ZCL_TIMEOUT');
    assert.ok(cleared.includes(timers[0]), '_runWithTimeout must clear its timer in finally');
  });

  it('_scheduleDim keeps its debounce timer refd while pending and clears on onDeleted', async () => {
    const { d, timers, cleared } = makeLed();
    const p = d._scheduleDim(0.5);
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(timers[0].hasRef(), true, '_scheduleDim debounce timer must stay refd while awaited');
    d._destroyed = true;
    d._clearDimDebounce();
    await p;
    assert.ok(cleared.includes(timers[0]), '_clearDimDebounce must clear pending debounce timer');
    assert.strictEqual(d._dimDebounceTimer, null);
  });
});

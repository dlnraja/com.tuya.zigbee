'use strict';

// P3690 (v9.0.1748 CPU Warning Limit Reached mitigations), remaining fixes:
// 1. drivers/plug/device.js: plug poll backoff is already shipped by P3692 (bounded
//    exponential backoff, Homey-owned interval). Checked here against the current code.
// 2. lib/tuya/TuyaZigbeeDevice.js: skip redundant SmartAdapt/ProbabilisticDeviceDetector on routine reboots.
// 3. lib/helpers/ProbabilisticDeviceDetector.js: WeakMap-memoized case-insensitive index lookup.

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3690: CPU crash v9.0.1748 mitigations (plug backoff via P3692, SmartAdapt reboot skip, PDD WeakMap CI index)', () => {
  it('plug driver polls onOff with bounded exponential backoff on Homey-owned timers (P3692)', async () => {
    const plugSrc = fs.readFileSync(path.join(ROOT, 'drivers', 'plug', 'device.js'), 'utf8');
    assert.ok(!/pollInterval\s*:\s*15000/.test(plugSrc), 'fixed 15000ms pollInterval must not come back');
    assert.ok(!/(?<!homey\.)\bsetTimeout\s*\(/.test(plugSrc), 'must use Homey-owned timers, never bare setTimeout');
    assert.ok(!/(?<!homey\.)\bsetInterval\s*\(/.test(plugSrc), 'must use this.homey.setInterval, never bare setInterval');

    const PlugDevice = require(path.join(ROOT, 'drivers', 'plug', 'device.js'));
    const intervals = [];
    const cleared = [];
    const listeners = {};
    let shouldFail = true;
    const onOff = {
      async readAttributes() {
        if (shouldFail) { throw new Error('device unreachable'); }
        return { onOff: true };
      },
      on(evt, fn) { listeners[evt] = fn; },
    };

    const inst = Object.create(PlugDevice.prototype);
    inst._destroyed = false;
    inst.log = () => { /* noop */ };
    inst.error = () => { /* noop */ };
    inst.safeSetCapabilityValue = async () => { /* noop */ };
    inst.homey = {
      setInterval: (fn, delay) => {
        intervals.push({ fn, delay });
        return intervals.length;
      },
      clearInterval: (id) => { cleared.push(id); },
    };

    inst._startOnOffPoll({ endpoints: { 1: { clusters: { onOff } } } });
    assert.strictEqual(intervals.length, 1, 'one Homey-owned poll interval');
    const base = intervals[0].delay;
    assert.ok(base >= 60000, 'poll base must be at least 60s, got ' + base);
    const tick = intervals[0].fn;

    // Consecutive failures push the next allowed poll further out (exponential, capped).
    const nextAt = [];
    for (let i = 0; i < 8; i += 1) {
      inst._onOffPollNextAt = 0;
      const before = Date.now();
      await tick();
      nextAt.push((inst._onOffPollNextAt || 0) - before);
    }
    assert.strictEqual(inst._onOffPollFailures, 8);
    assert.ok(nextAt[1] > nextAt[0], 'second failure must back off further than the first');
    assert.ok(nextAt[7] <= 30 * 60 * 1000 + 5000, 'backoff must be capped at 30 min');
    for (let i = 1; i < nextAt.length; i += 1) {
      assert.ok(nextAt[i] >= nextAt[i - 1] - 1000, 'backoff must be monotonic');
    }

    // While backed off, a tick does not read the device again.
    let reads = 0;
    const origRead = onOff.readAttributes;
    onOff.readAttributes = async () => { reads += 1; return origRead(); };
    inst._onOffPollNextAt = Date.now() + 60000;
    await tick();
    assert.strictEqual(reads, 0, 'no read while the backoff window is open');

    // Recovery on a successful read resets the backoff immediately.
    shouldFail = false;
    inst._onOffPollNextAt = 0;
    await tick();
    assert.strictEqual(inst._onOffPollFailures, 0);
    assert.strictEqual(inst._onOffPollNextAt, 0);

    // Incoming attr.onOff also resets the backoff.
    shouldFail = true;
    inst._onOffPollNextAt = 0;
    await tick();
    assert.strictEqual(inst._onOffPollFailures, 1);
    assert.strictEqual(typeof listeners['attr.onOff'], 'function');
    listeners['attr.onOff'](false);
    assert.strictEqual(inst._onOffPollFailures, 0);

    // Stopping clears the Homey interval.
    inst._stopOnOffPoll();
    assert.ok(cleared.length >= 1, 'stop must clear the poll interval');
    assert.strictEqual(inst._onOffPollTimer, null);
  });

  it('TuyaZigbeeDevice skips SmartAdapt on routine reboot in diagnostic_only mode but allows forceSmartAdaptation', async () => {
    // Isolate reboot-guard assertions from heap usage accumulated by the full suite.
    const BootBudget = require(path.join(ROOT, 'lib', 'performance', 'BootBudget.js'));
    const originalCritical = BootBudget.isHeapCritical;
    const originalHeavy = BootBudget.shouldStartHeavyFeatures;
    BootBudget.isHeapCritical = () => false;
    BootBudget.shouldStartHeavyFeatures = () => true;
    try {
      const TuyaZigbeeDevice = require(path.join(ROOT, 'lib', 'tuya', 'TuyaZigbeeDevice.js'));
      const logs = [];
      let waitCalled = false;

      const settings = {
        enable_smart_adaptation: true,
        smart_adapt_mode: 'diagnostic_only',
        smart_adaptation_date: '2026-12-24T07:00:00.000Z',
      };

      const dev = Object.create(TuyaZigbeeDevice.prototype);
      dev.getSetting = (k) => settings[k];
      dev.log = (m) => logs.push(String(m));
      dev.error = (m) => logs.push('ERR:' + String(m));
      dev.waitForZclNode = async () => { waitCalled = true; };

      await dev.runIntelligentAdaptation();
      assert.strictEqual(waitCalled, false, 'routine reboot in diagnostic_only with existing date must skip');
      assert.ok(logs.some(l => l.includes('Skipped on reboot')), 'expected skip log');

      // First run (no recorded date) must not be skipped by the reboot guard.
      settings.smart_adaptation_date = undefined;
      await dev.runIntelligentAdaptation();
      assert.strictEqual(waitCalled, true, 'first adaptation run must proceed');

      // Non diagnostic_only modes keep running on reboot.
      waitCalled = false;
      settings.smart_adaptation_date = '2026-12-24T07:00:00.000Z';
      settings.smart_adapt_mode = 'auto';
      await dev.runIntelligentAdaptation();
      assert.strictEqual(waitCalled, true, 'auto mode must not be skipped on reboot');

      // forceSmartAdaptation passes { force: true } and proceeds past the reboot guard.
      settings.smart_adapt_mode = 'diagnostic_only';
      let forcedOpts = null;
      dev.runIntelligentAdaptation = async (opts) => { forcedOpts = opts; };
      await dev.forceSmartAdaptation();
      assert.deepStrictEqual(forcedOpts, { force: true });

      const forced = Object.create(TuyaZigbeeDevice.prototype);
      let forcedWait = false;
      forced.getSetting = (k) => settings[k];
      forced.log = () => { /* noop */ };
      forced.error = () => { /* noop */ };
      forced.waitForZclNode = async () => { forcedWait = true; };
      await forced.runIntelligentAdaptation({ force: true });
      assert.strictEqual(forcedWait, true, 'force must bypass the reboot guard');
    } finally {
      BootBudget.isHeapCritical = originalCritical;
      BootBudget.shouldStartHeavyFeatures = originalHeavy;
    }
  });

  it('TuyaZigbeeDevice still defers a first adaptation when the heap budget is exceeded', async () => {
    const TuyaZigbeeDevice = require(path.join(ROOT, 'lib', 'tuya', 'TuyaZigbeeDevice.js'));
    const BootBudget = require(path.join(ROOT, 'lib', 'performance', 'BootBudget.js'));
    const originalCritical = BootBudget.isHeapCritical;
    const originalHeavy = BootBudget.shouldStartHeavyFeatures;
    const logs = [];
    let waitCalled = false;
    const dev = Object.create(TuyaZigbeeDevice.prototype);
    dev.getSetting = (k) => ({ enable_smart_adaptation: true, smart_adapt_mode: 'diagnostic_only' })[k];
    dev.log = (m) => logs.push(String(m));
    dev.error = (m) => logs.push('ERR:' + String(m));
    dev.waitForZclNode = async () => { waitCalled = true; };
    BootBudget.isHeapCritical = () => false;
    BootBudget.shouldStartHeavyFeatures = () => false;
    try {
      await dev.runIntelligentAdaptation();
      assert.strictEqual(waitCalled, false, 'high heap must defer adaptation');
      assert.ok(logs.some((l) => l.includes('[SMART ADAPT] Deferred')), 'expected heap deferral log');
    } finally {
      BootBudget.isHeapCritical = originalCritical;
      BootBudget.shouldStartHeavyFeatures = originalHeavy;
    }
  });

  it('TuyaZigbeeDevice skips checkDriverMigration when SmartDriverAdaptation returns skipped or no adaptation needed in diagnostic_only', () => {
    const tzSrc = fs.readFileSync(path.join(ROOT, 'lib', 'tuya', 'TuyaZigbeeDevice.js'), 'utf8');
    assert.ok(tzSrc.includes('Boolean(adaptResult.skipped)'), 'must check adaptResult.skipped before checkDriverMigration');
    assert.ok(tzSrc.includes('!skipMigration'), 'must gate checkDriverMigration with !skipMigration');
  });

  it('ProbabilisticDeviceDetector._lookupCaseInsensitive uses WeakMap cache and resolves exact, CI, and miss correctly', () => {
    const pddSrc = fs.readFileSync(path.join(ROOT, 'lib', 'helpers', 'ProbabilisticDeviceDetector.js'), 'utf8');
    assert.ok(pddSrc.includes('let _ciLookupCache = new WeakMap();'), 'WeakMap CI index must exist');

    const PDD = require(path.join(ROOT, 'lib', 'helpers', 'ProbabilisticDeviceDetector.js'));
    PDD.resetCaches();
    const det = new PDD({ manufacturerName: 'Unknown', modelId: 'Unknown' });
    const table = {
      '_TZE200_nnrfa68v': ['climate_sensor'],
      'TS0601': ['climate_sensor', 'soil_sensor'],
    };

    assert.deepStrictEqual(det._lookupCaseInsensitive(table, '_TZE200_nnrfa68v'), ['climate_sensor']);
    assert.deepStrictEqual(det._lookupCaseInsensitive(table, '_tze200_NNRFA68V'), ['climate_sensor']);
    assert.deepStrictEqual(det._lookupCaseInsensitive(table, 'ts0601'), ['climate_sensor', 'soil_sensor']);
    assert.strictEqual(det._lookupCaseInsensitive(table, 'nonexistent_mfr'), null);
    assert.strictEqual(det._lookupCaseInsensitive(table, 'another_missing_mfr'), null);
    // First matching key wins, same as the previous linear scan.
    const dup = { 'AbC': 1, 'aBc': 2 };
    assert.strictEqual(det._lookupCaseInsensitive(dup, 'ABC'), 1);
    assert.strictEqual(det._lookupCaseInsensitive(null, 'x'), null);

    // Performance check: warm detect() should stay well below 25ms (was ~48ms before WeakMap index)
    PDD.detect({ manufacturerName: 'Unknown', modelId: 'Unknown', endpoints: { 1: { clusters: ['basic', 'tuya'] } } });
    const t0 = performance.now();
    for (let i = 0; i < 5; i += 1) {
      PDD.detect({ manufacturerName: 'Unknown', modelId: 'Unknown', endpoints: { 1: { clusters: ['basic', 'tuya'] } } });
    }
    const avgMs = (performance.now() - t0) / 5;
    assert.ok(avgMs < 25, 'expected warm detect() avg < 25ms, got ' + avgMs.toFixed(2) + 'ms');
  });
});

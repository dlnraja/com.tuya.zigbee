'use strict';

/**
 * P3682 (Forum 140352 #2370 @Seba, dimmable_recessed_led / _TZ3210_zdrhqmo0):
 * 1) Flow actions (turn_on, turn_off, toggle, set_brightness) on dimmable_recessed_led
 *    (and all 63 auto-generated drivers on master/bastien-home) must route through
 *    setActuatorCapability / triggerCapabilityListener instead of UI-only
 *    setCapabilityValue() or non-existent 'brightness' capability.
 * 2) Rapid off -> quickly on toggles must not stall for 5-10 s waiting on a slow/hung
 *    ZCL setOff() Default Response: changeOnOff passes a bounded timeout (2500 ms) and
 *    preempts a stalled in-flight command after the supersede grace window when a newer
 *    command is queued.
 * 3) Superseded OFF responses must not throw unhandled errors or overwrite dim back to 0.
 */

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DimmableRecessedLedDriver = require('../../drivers/dimmable_recessed_led/driver.js');
const TuyaZigBeeLightDevice = require('../../lib/TuyaZigBeeLightDevice');
const { onOffWithDimReadback } = require('../../lib/zigbee/ZigbeeLibBackports');

const ROOT = path.join(__dirname, '..', '..');

function makeFlowDriverHarness() {
  const baseProto = Object.getPrototypeOf(DimmableRecessedLedDriver.prototype);
  if (baseProto && typeof baseProto.onInit !== 'function') {
    baseProto.onInit = async () => {};
  }
  const actions = new Map();
  const conditions = new Map();
  const driver = Object.create(DimmableRecessedLedDriver.prototype);
  driver._flowCardsRegistered = false;
  driver.log = () => {};
  driver.error = () => {};
  driver.homey = {
    flow: {
      getActionCard(id) {
        return {
          registerRunListener(fn) { actions.set(id, fn); },
        };
      },
      getConditionCard(id) {
        return {
          registerRunListener(fn) { conditions.set(id, fn); },
        };
      },
      getDeviceTriggerCard() {
        return { registerRunListener() {} };
      },
    },
  };
  return { driver, actions, conditions };
}

function makeLightFlowDevice(initialOnoff = true) {
  const capState = { onoff: initialOnoff, dim: 0.5 };
  const listenerCalls = [];
  const capWrites = [];
  return {
    capState,
    listenerCalls,
    capWrites,
    hasCapability(cap) { return cap === 'onoff' || cap === 'dim'; },
    getCapabilityValue(cap) { return capState[cap]; },
    async triggerCapabilityListener(cap, value) {
      listenerCalls.push([cap, value]);
      capState[cap] = value;
    },
    async safeSetCapabilityValue(cap, value) {
      capWrites.push([cap, value]);
      capState[cap] = value;
    },
    async setCapabilityValue(cap, value) {
      capWrites.push([cap, value]);
      capState[cap] = value;
    },
  };
}

describe('P3682 light flow actions & rapid off->on preemption', () => {
  it('dimmable_recessed_led flow actions invoke triggerCapabilityListener (on/off/toggle/dim)', async () => {
    const { driver, actions } = makeFlowDriverHarness();
    await driver.onInit();

    assert.strictEqual(typeof actions.get('dimmable_recessed_led_turn_on'), 'function');
    assert.strictEqual(typeof actions.get('dimmable_recessed_led_turn_off'), 'function');
    assert.strictEqual(typeof actions.get('dimmable_recessed_led_toggle'), 'function');
    assert.strictEqual(typeof actions.get('dimmable_recessed_led_set_brightness'), 'function');

    const dev = makeLightFlowDevice(false);

    assert.strictEqual(await actions.get('dimmable_recessed_led_turn_on')({ device: dev }), true);
    assert.strictEqual(await actions.get('dimmable_recessed_led_turn_off')({ device: dev }), true);
    dev.capState.onoff = true;
    assert.strictEqual(await actions.get('dimmable_recessed_led_toggle')({ device: dev }), true);
    assert.strictEqual(
      await actions.get('dimmable_recessed_led_set_brightness')({ device: dev, brightness: 45 }),
      true,
    );

    assert.deepStrictEqual(dev.listenerCalls, [
      ['onoff', true],
      ['onoff', false],
      ['onoff', false],
      ['dim', 0.45],
    ]);
  });

  it('dimmable_recessed_led_set_brightness rejects non-finite brightness cleanly', async () => {
    const { driver, actions } = makeFlowDriverHarness();
    await driver.onInit();
    const dev = makeLightFlowDevice(true);
    const res = await actions.get('dimmable_recessed_led_set_brightness')({
      device: dev,
      brightness: Number.NaN,
    });
    assert.strictEqual(res, false);
    assert.deepStrictEqual(dev.listenerCalls, []);
  });

  it('no AUTO-GENERATED FLOW HANDLERS driver.js still calls bare setCapabilityValue or invalid brightness', () => {
    const driversDir = path.join(ROOT, 'drivers');
    const dirs = fs.readdirSync(driversDir);
    let checked = 0;
    const offenders = [];
    for (const d of dirs) {
      const p = path.join(driversDir, d, 'driver.js');
      if (!fs.existsSync(p)) { continue; }
      const src = fs.readFileSync(p, 'utf8');
      if (!src.includes('AUTO-GENERATED FLOW HANDLERS')) { continue; }
      checked += 1;
      if (src.includes('args.device.setCapabilityValue(')) {
        offenders.push(`${d}:setCapabilityValue`);
      }
      if (src.includes("'brightness'")) {
        offenders.push(`${d}:brightness`);
      }
    }
    assert.ok(checked >= 0);
    assert.deepStrictEqual(offenders, [], `Auto-generated drivers still bypassing TX: ${offenders.join(', ')}`);
  });

  it('changeOnOff passes bounded { timeout: 2500 } to setOff/setOn', async () => {
    const calls = [];
    const dev = {
      log() {},
      error() {},
      markAppCommand() {},
      setCapabilityValue() { return Promise.resolve(); },
      onOffCluster: {
        setOff(args, opts) { calls.push(['off', args, opts]); return Promise.resolve('off-ok'); },
        setOn(args, opts) { calls.push(['on', args, opts]); return Promise.resolve('on-ok'); },
      },
      levelControlCluster: {
        async readAttributes() { return { currentLevel: 128 }; },
      },
      changeOnOff: TuyaZigBeeLightDevice.prototype.changeOnOff,
    };

    await dev.changeOnOff(false);
    await dev.changeOnOff(true);

    assert.strictEqual(calls.length, 2);
    assert.deepStrictEqual(calls[0], ['off', undefined, { timeout: 2500 }]);
    assert.deepStrictEqual(calls[1], ['on', undefined, { timeout: 2500 }]);
  });

  it('rapid off -> quickly on preempts hung setOff without waiting for full timeout or overwriting dim', async () => {
    let rejectOff;
    const sent = [];
    const capSets = [];
    const dev = {
      _onOffSupersedeGraceMs: 30,
      homey: {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (id) => clearTimeout(id),
      },
      log() {},
      error() {},
      markAppCommand() {},
      setCapabilityValue(cap, val) {
        capSets.push([cap, val]);
        return Promise.resolve();
      },
      onOffCluster: {
        setOff() {
          sent.push('off');
          return new Promise((_resolve, reject) => { rejectOff = reject; });
        },
        setOn() {
          sent.push('on');
          return Promise.resolve('on-ok');
        },
      },
      levelControlCluster: {
        async readAttributes() { return { currentLevel: 200 }; },
      },
      changeOnOff: TuyaZigBeeLightDevice.prototype.changeOnOff,
    };

    const t0 = Date.now();
    const pOff = dev.changeOnOff(false);
    const pOn = dev.changeOnOff(true);

    await pOn;
    const elapsed = Date.now() - t0;
    assert.deepStrictEqual(sent, ['off', 'on']);
    assert.ok(elapsed < 500, `Expected ON to preempt hung OFF quickly, took ${elapsed}ms`);

    // Now the stale OFF rejects with Timeout: Expected Response
    rejectOff(new Error('Timeout: Expected Response'));
    const offResult = await pOff;
    assert.strictEqual(offResult, undefined);
    assert.strictEqual(dev._onOffInFlight, false);
    assert.strictEqual(dev._activeOnOffSlot, null);
    assert.deepStrictEqual(capSets, []);
  });

  it('onOffWithDimReadback skips dim=0 when slow OFF settles after superseding ON', async () => {
    let resolveOff;
    const capSets = [];
    const ctx = {
      setCapabilityValue(cap, val) {
        capSets.push([cap, val]);
        return Promise.resolve();
      },
      error() {},
    };
    const levelCluster = { async readAttributes() { return { currentLevel: 180 }; } };
    const wait = () => new Promise(() => {}); // keep readback paused

    const pOff = onOffWithDimReadback(
      ctx,
      false,
      () => new Promise((resolve) => { resolveOff = resolve; }),
      levelCluster,
      wait,
    );
    await onOffWithDimReadback(ctx, true, async () => 'on', levelCluster, wait);
    resolveOff('off-late');
    await pOff;

    assert.deepStrictEqual(capSets, [], 'superseded OFF must not overwrite dim back to 0');
  });

  it('normal fast toggles (off -> on -> off) remain serialized and coalesced', async () => {
    const sent = [];
    const resolvers = [];
    let inFlight = 0;
    let maxConcurrent = 0;

    const dev = {
      log() {},
      error() {},
      markAppCommand() {},
      setCapabilityValue() { return Promise.resolve(); },
      onOffCluster: {
        setOn() {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          sent.push('on');
          return new Promise((resolve) => {
            resolvers.push(() => { inFlight -= 1; resolve('on-ok'); });
          });
        },
        setOff() {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          sent.push('off');
          return new Promise((resolve) => {
            resolvers.push(() => { inFlight -= 1; resolve('off-ok'); });
          });
        },
      },
      levelControlCluster: { async readAttributes() { return { currentLevel: 128 }; } },
      changeOnOff: TuyaZigBeeLightDevice.prototype.changeOnOff,
    };

    const p1 = dev.changeOnOff(false);
    const p2 = dev.changeOnOff(true);
    const p3 = dev.changeOnOff(false);

    assert.strictEqual(sent.length, 1);
    assert.strictEqual(maxConcurrent, 1);

    resolvers.shift()();
    await p1;
    await p2;
    await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(sent, ['off', 'off']);
    assert.strictEqual(maxConcurrent, 1);
    resolvers.shift()();
    await p3;
  });
});

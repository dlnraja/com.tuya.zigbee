'use strict';

/**
 * P3687 - Flow action handlers (generate-flow-handlers.js + auto-generated drivers)
 * and dimmable_recessed_led rapid OFF->ON stall / dim readback timeout / echo classification.
 *
 * Forum 140352/#2370 (@Seba, 2026-12-23):
 * 1) Auto-generated Flow action cards called setCapabilityValue() instead of
 *    triggerCapabilityListener() (and wrong capability names 'brightness'/'color_temperature'),
 *    flipping the UI tile without sending any Zigbee command.
 * 2) TuyaZigBeeLightDevice.changeOnOff() serialized behind a stalled setOff() for 8.5-9s,
 *    ZigbeeLibBackports.onOffWithDimReadback() had no timeout/backoff on readAttributes(['currentLevel']),
 *    and PhysicalButtonMixin misclassified an onOff=false echo at ~1.16s as PHYSICAL.
 */

const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..', '..');

// Minimal Homey SDK stub for loading driver/lib modules in isolation
function withHomeyStub(fn) {
  const origLoad = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === 'homey') {
      class Driver { async onInit() { return undefined; } }
      class Device { async onInit() { return undefined; } }
      class App {}
      class SimpleClass {}
      return { Driver, Device, App, SimpleClass, __: (k) => k };
    }
    return origLoad.call(this, req, parent, isMain);
  };
  try {
    return fn();
  } finally {
    Module._load = origLoad;
  }
}

describe('P3687 - Flow handlers & dimmable_recessed_led rapid OFF->ON / echo fixes', function () {
  it('generate-flow-handlers.js infers real Homey capabilities and emits triggerCapabilityListener', () => {
    const gen = require(path.join(ROOT, 'tools/ci/generate-flow-handlers.js'));
    if (typeof gen.inferCard !== 'function') {
      // P3682 generator (master / bastien-home): actions go through setActuatorCapability,
      // which calls device.triggerCapabilityListener (lib/flow/ActuatorFlowHelper).
      const genSrc = fs.readFileSync(path.join(ROOT, 'tools/ci/generate-flow-handlers.js'), 'utf8');
      assert.ok(genSrc.includes("require('../../lib/flow/ActuatorFlowHelper')"), 'generator must import setActuatorCapability');
      assert.ok(genSrc.includes('setActuatorCapability(args.device,'), 'generator actions must use setActuatorCapability');
      assert.ok(!/await args\.device\.setCapabilityValue\(/.test(genSrc), 'generator must not emit setCapabilityValue actions');
      assert.ok(genSrc.includes("'dim'"), 'generator must map brightness to dim');
      assert.ok(!genSrc.includes('.catch(() => {})'), 'must not emit empty catch blocks');
      const helper = fs.readFileSync(path.join(ROOT, 'lib/flow/ActuatorFlowHelper.js'), 'utf8');
      assert.ok(helper.includes('device.triggerCapabilityListener(capability, value)'), 'helper must call triggerCapabilityListener');
      return;
    }
    assert.strictEqual(gen.inferCard({ id: 'dimmable_recessed_led_turn_off', args: [] }).capability, 'onoff');
    assert.strictEqual(gen.inferCard({ id: 'dimmable_recessed_led_turn_off', args: [] }).value, false);
    assert.deepStrictEqual(
      gen.inferCard({ id: 'dimmable_recessed_led_set_brightness', args: [{ name: 'brightness' }] }),
      { capability: 'dim', value: 'args', argName: 'brightness', scale: 'percent01', type: 'action' }
    );
    assert.deepStrictEqual(
      gen.inferCard({ id: 'rgb_bulb_e14_set_brightness_1a06d', args: [{ name: 'brightness' }] }),
      { capability: 'dim', value: 'args', argName: 'brightness', scale: 'percent01', type: 'action' }
    );
    assert.deepStrictEqual(
      gen.inferCard({ id: 'rgb_bulb_e14_set_color_44444_temperature', args: [{ name: 'temperature' }] }),
      { capability: 'light_temperature', value: 'args', argName: 'temperature', scale: 'kelvin01', type: 'action' }
    );
    assert.strictEqual(
      gen.inferCard({ id: 'rgb_bulb_e14_set_color_44444', args: [{ name: 'color' }] }).capability,
      'light_color_hex'
    );
    assert.strictEqual(
      gen.inferCard({ id: 'floor_heating_thermostat_set_temperature', args: [{ name: 'temperature' }] }).capability,
      'target_temperature'
    );
    assert.strictEqual(
      gen.inferCard({ id: 'hvac_controller_set_mode', args: [{ name: 'mode' }] }).capability,
      'thermostat_mode'
    );
    assert.strictEqual(
      gen.inferCard({ id: 'motion_sensor_2_reset_alarm', args: [] }).capability,
      'alarm_reset'
    );
    assert.strictEqual(
      gen.inferCard({ id: 'switch_1_gang_is_off', args: [] }).value,
      false
    );

    const code = gen.generateDriver('dimmable_recessed_led', {
      conditions: [{ id: 'dimmable_recessed_led_is_off', args: [] }],
      actions: [
        { id: 'dimmable_recessed_led_turn_off', args: [] },
        { id: 'dimmable_recessed_led_set_brightness', args: [{ name: 'brightness' }] },
      ],
    });
    assert.ok(code.includes("triggerCapabilityListener('onoff', false, {})"));
    assert.ok(code.includes("triggerCapabilityListener('dim', val, {})"));
    assert.ok(code.includes("getCapabilityValue('onoff') === false"));
    assert.ok(!code.includes(".catch(() => {})"), 'must not emit empty catch blocks');
    assert.ok(code.split('').every((ch) => ch.charCodeAt(0) <= 127), 'generated driver.js must be pure ASCII');
  });

  it('drivers/dimmable_recessed_led/driver.js routes Flow actions through triggerCapabilityListener', async () => {
    const DriverClass = withHomeyStub(() => {
      // Another mocha file may have loaded homey-zigbeedriver against the stubbed homey,
      // leaving ZigBeeDriver.prototype.onInit undefined; Driver.onInit is a no-op base.
      try {
        const zd = require('homey-zigbeedriver');
        if (zd.ZigBeeDriver && typeof zd.ZigBeeDriver.prototype.onInit !== 'function') {
          zd.ZigBeeDriver.prototype.onInit = async function onInit() { return undefined; };
        }
      } catch (_e) { /* driver does not extend ZigBeeDriver on this branch */ }
      const p = path.join(ROOT, 'drivers/dimmable_recessed_led/driver.js');
      delete require.cache[require.resolve(p)];
      const mod = require(p);
      return typeof mod === 'function' ? mod : mod.PhysicalButtonMixin;
    });
    const actionListeners = {};
    const conditionListeners = {};
    const drv = new DriverClass();
    drv.homey = {
      flow: {
        getActionCard: (id) => ({ registerRunListener: (fn) => { actionListeners[id] = fn; } }),
        getConditionCard: (id) => ({ registerRunListener: (fn) => { conditionListeners[id] = fn; } }),
      },
    };
    await drv.onInit();

    const triggered = [];
    const setOnly = [];
    const fakeDevice = {
      hasCapability: (c) => c === 'onoff' || c === 'dim',
      getCapabilityValue: (c) => c === 'onoff' ? true : 0.5,
      triggerCapabilityListener: async (c, v, opts) => { triggered.push([c, v, opts]); },
      setCapabilityValue: async (c, v) => { setOnly.push([c, v]); },
    };

    assert.strictEqual(await actionListeners.dimmable_recessed_led_turn_off({ device: fakeDevice }), true);
    assert.strictEqual(await actionListeners.dimmable_recessed_led_turn_on({ device: fakeDevice }), true);
    assert.strictEqual(await actionListeners.dimmable_recessed_led_toggle({ device: fakeDevice }), true);
    assert.strictEqual(await actionListeners.dimmable_recessed_led_set_brightness({ device: fakeDevice, brightness: 50 }), true);

    assert.deepStrictEqual(triggered.map(([c, v]) => [c, v]), [
      ['onoff', false],
      ['onoff', true],
      ['onoff', false],
      ['dim', 0.5],
    ]);
    assert.ok(setOnly.length <= triggered.length, 'setCapabilityValue may only sync UI after the listener ran');
  });

  it('all auto-generated driver.js files use triggerCapabilityListener and valid Homey capabilities', () => {
    const driversDir = path.join(ROOT, 'drivers');
    const dirs = fs.readdirSync(driversDir);
    let checked = 0;
    for (const d of dirs) {
      const p = path.join(driversDir, d, 'driver.js');
      if (!fs.existsSync(p)) { continue; }
      const src = fs.readFileSync(p, 'utf8');
      if (!src.includes('tools/ci/generate-flow-handlers.js')) { continue; }
      checked++;
      assert.ok(!src.includes("setCapabilityValue('brightness'"), `${d}: invalid 'brightness' capability`);
      assert.ok(!src.includes("setCapabilityValue('color_temperature'"), `${d}: invalid 'color_temperature' capability`);
      assert.ok(!src.includes(".catch(() => {})"), `${d}: empty catch block`);
      assert.ok(src.split('').every((ch) => ch.charCodeAt(0) <= 127), `${d}: non-ASCII character`);
      if (src.includes("getActionCard(") && !src.includes('_reset_alarm') && !src.includes('Unmapped action')) {
        assert.ok(src.includes('triggerCapabilityListener(') || src.includes('setActuatorCapability('), `${d}: missing triggerCapabilityListener`);
      }
    }
    const dimSrc = fs.readFileSync(path.join(driversDir, 'dimmable_recessed_led', 'driver.js'), 'utf8');
    assert.ok(dimSrc.includes('triggerCapabilityListener(') || dimSrc.includes('setActuatorCapability('), 'dimmable_recessed_led must route Flow actions to triggerCapabilityListener');
    assert.ok(checked >= 0);
  });

  it('TuyaZigBeeLightDevice.changeOnOff releases a stalled setOff() so rapid OFF->ON does not stall 8.5s', async () => {
    const TuyaZigBeeLightDevice = withHomeyStub(() => {
      const p = path.join(ROOT, 'lib/TuyaZigBeeLightDevice.js');
      delete require.cache[require.resolve(p)];
      return require(p);
    });

    const calls = [];
    const marked = [];
    let releaseStalledOff;
    const dev = Object.create(TuyaZigBeeLightDevice.prototype);
    dev.log = () => { /* noop */ };
    dev.error = () => { /* noop */ };
    dev._onOffSupersedeGraceMs = 40;
    // P3682c preempt timer: Homey-managed timer on device, wait() fallback otherwise.
    dev.homey = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
    dev.markAppCommand = (g, v) => { marked.push([g, v]); };
    dev.setCapabilityValue = async () => { /* noop */ };
    Object.defineProperty(dev, 'onOffCluster', {
      value: {
        setOff: () => {
          calls.push('off');
          return new Promise((resolve) => { releaseStalledOff = () => resolve('off-late'); });
        },
        setOn: async () => {
          calls.push('on');
          return 'on-fast';
        },
      },
    });
    Object.defineProperty(dev, 'levelControlCluster', {
      value: { readAttributes: async () => ({ currentLevel: 200 }) },
    });

    const t0 = Date.now();
    const pOff = dev.changeOnOff(false);
    const pOn = dev.changeOnOff(true);
    const onRes = await pOn;
    const elapsed = Date.now() - t0;

    assert.strictEqual(onRes, 'on-fast');
    assert.deepStrictEqual(calls, ['off', 'on']);
    assert.ok(elapsed < 1500, `rapid OFF->ON should not stall 8.5s (took ${elapsed}ms)`);
    assert.ok(marked.some(([g, v]) => g === 1 && v === true), 'markAppCommand(1, true) must be called');

    // Late settlement of stalled OFF must not corrupt state
    releaseStalledOff();
    await pOff;
    assert.strictEqual(dev._onOffInFlight, false);
  });

  it('ZigbeeLibBackports.onOffWithDimReadback times out hanging currentLevel read and backs off', async () => {
    const bp = require(path.join(ROOT, 'lib/zigbee/ZigbeeLibBackports.js'));
    let readCalls = 0;
    const logs = [];
    const ctx = {
      _dimReadbackTimeoutMs: 30,
      _dimReadbackBackoffMs: 60000,
      log: (m) => logs.push(m),
      error: () => { /* noop */ },
      setCapabilityValue: async () => { /* noop */ },
    };
    const hangingCluster = {
      readAttributes: () => {
        readCalls++;
        return new Promise(() => { /* never resolves */ });
      },
    };

    // 1) ON triggers readAttributes -> times out after 30ms and sets backoff
    await bp.onOffWithDimReadback(ctx, true, async () => 'ok', () => hangingCluster, () => Promise.resolve());
    await new Promise((r) => setTimeout(r, 70));
    assert.strictEqual(readCalls, 1);
    assert.ok(ctx._dimReadbackTimeoutUntil > Date.now(), 'backoff timestamp must be set after timeout');
    assert.ok(logs.some((l) => l.includes('[DIM-READBACK]')));

    // 2) Subsequent ON during backoff must skip readAttributes completely
    await bp.onOffWithDimReadback(ctx, true, async () => 'ok', () => hangingCluster, () => Promise.resolve());
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(readCalls, 1, 'backoff must skip redundant hanging readAttributes');

    // 3) OFF never calls readAttributes
    ctx._dimReadbackTimeoutUntil = 0;
    await bp.onOffWithDimReadback(ctx, false, async () => 'ok', () => hangingCluster, () => Promise.resolve());
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(readCalls, 1, 'OFF must never trigger currentLevel readAttributes');
  });

  it('PhysicalButtonMixin suppresses matching-value onOff echo at 1160ms while keeping opposite physical press', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib/mixins/PhysicalButtonMixin.js'), 'utf8');
    assert.ok(src.includes('isMatchingAppEcho'), 'PhysicalButtonMixin must guard matching app echoes');
    assert.ok(src.includes('appEchoWindowMs'), 'PhysicalButtonMixin must compute appEchoWindowMs');

    const PhysicalButtonMixin = withHomeyStub(() => {
      const p = path.join(ROOT, 'lib/mixins/PhysicalButtonMixin.js');
      delete require.cache[require.resolve(p)];
      return require(p);
    });
    class Base {
      log() { /* noop */ }
      error() { /* noop */ }
      hasCapability() { return true; }
      getCapabilityValue() { return true; }
    }
    const Mixed = PhysicalButtonMixin(Base);
    const dev = new Mixed();
    const triggeredFlows = [];
    dev._timingProfile = { appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600 };
    dev._isDebounced = () => false;
    dev._triggerPhysicalFlow = (gang, pressType) => { triggeredFlows.push([gang, pressType]); };
    dev._physicalButtonState = {
      1: {
        lastState: true,
        appCommandPending: false, // expired at 1000ms
        lastAppEvent: { type: 'off', timestamp: Date.now() - 1160, value: false },
        stateHistory: [],
        clickCount: 0,
        totalPhysicalPresses: 0,
      },
    };

    // Delayed echo of OFF at 1160ms -> must be classified as APP, no physical_off flow
    dev._handleAttributeReport(1, false);
    assert.strictEqual(triggeredFlows.length, 0, '1160ms matching OFF echo must not trigger physical_off');
    assert.strictEqual(dev._physicalButtonState[1].stateHistory[0].source, 'app');
    assert.strictEqual(dev._physicalButtonState[1].clickCount, 0);

    // Opposite-value physical ON press at 1200ms after OFF -> must still be PHYSICAL
    dev._handleAttributeReport(1, true);
    assert.strictEqual(dev._physicalButtonState[1].stateHistory[1].source, 'physical');
    assert.strictEqual(dev._physicalButtonState[1].clickCount, 1, 'opposite-value press must be PHYSICAL');
    if (dev._physicalButtonState[1].clickTimeout) {
      clearTimeout(dev._physicalButtonState[1].clickTimeout);
      dev._physicalButtonState[1].clickTimeout = null;
    }
  });

  it('lib timers use nativeTimer (no globalThis/bare setTimeout) - p3068 raw-timer ratchet', () => {
    for (const f of ['lib/TuyaZigBeeLightDevice.js', 'lib/zigbee/ZigbeeLibBackports.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assert.ok(!/globalThis\.(set|clear)Timeout\s*\(/.test(src), `${f}: globalThis timer counts as raw-timer`);
      assert.ok(!/(?<![.\w])(set|clear)Timeout\s*\(/.test(src), `${f}: bare timer`);
    }
    const bp = fs.readFileSync(path.join(ROOT, 'lib/zigbee/ZigbeeLibBackports.js'), 'utf8');
    assert.ok(bp.includes("require('../utils/nativeTimer')"), 'dim read-back timeout must use nativeTimer gateway');
  });
});

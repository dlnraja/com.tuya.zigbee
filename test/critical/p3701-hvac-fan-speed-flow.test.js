'use strict';

/**
 * P3701: hvac_controller_set_fan_speed targeted 'fan_speed', a capability the hvac_controller
 * driver does not have (onoff, target_temperature, measure_temperature, thermostat_mode, button.1).
 * The action now goes to the device method setHvacFanSpeed(), which writes DP5 (fan enum).
 * DP5 = fan_speed is documented in drivers/hvac_controller/device.js; the enum order
 * (0=low, 1=medium, 2=high, 3=auto) follows the same Tuya AC DP layout in
 * zigbee-herdsman-converters tuya.ts AETZ01_AC and is UNCONFIRMED for this fingerprint.
 */

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '..', '..');
const HVAC_CAPS = ['onoff', 'target_temperature', 'measure_temperature', 'thermostat_mode', 'button.1'];

function loadDriver() {
  const DriverClass = require(path.join(ROOT, 'drivers', 'hvac_controller', 'driver.js'));
  const baseProto = Object.getPrototypeOf(DriverClass.prototype);
  if (baseProto && typeof baseProto.onInit !== 'function') {
    baseProto.onInit = async () => {};
  }
  const actions = new Map();
  const driver = Object.create(DriverClass.prototype);
  driver._flowCardsRegistered = false;
  driver.log = () => {};
  driver.error = () => {};
  const card = (map) => (id) => ({ registerRunListener(fn) { map.set(id, fn); } });
  driver.homey = {
    flow: {
      getActionCard: card(actions),
      getConditionCard: () => ({ registerRunListener() {} }),
      getDeviceTriggerCard: () => ({ registerRunListener() {} }),
    },
  };
  return { driver, actions };
}

function makeDevice(extra) {
  const listenerCalls = [];
  const dev = Object.assign({
    listenerCalls,
    hasCapability(cap) { return HVAC_CAPS.includes(cap); },
    getCapabilityValue(cap) { return cap === 'onoff'; },
    async triggerCapabilityListener(cap, value) {
      if (!HVAC_CAPS.includes(cap)) { throw new Error('Missing Capability Listener: ' + cap); }
      listenerCalls.push([cap, value]);
    },
    async safeSetCapabilityValue() {},
    async setCapabilityValue() {},
  }, extra || {});
  return dev;
}

function loadDeviceClass() {
  const exported = require(path.join(ROOT, 'drivers', 'hvac_controller', 'device.js'));
  return exported && exported.default ? exported.default : exported;
}

function makeHvacDevice(Cls) {
  const dev = Object.create(Cls.prototype);
  const sent = [];
  const triggers = [];
  const store = {};
  dev.log = () => {};
  dev.error = () => {};
  dev._destroyed = false;
  dev.tuyaEF00Manager = Object.assign(new EventEmitter(), {
    async sendTuyaDP(dp, type, value) { sent.push([dp, type, value]); },
  });
  dev.hasCapability = (cap) => HVAC_CAPS.includes(cap);
  dev.setStoreValue = async (k, v) => { store[k] = v; };
  dev.triggerFlowCard = async (id, tokens) => { triggers.push([id, tokens]); return true; };
  return { dev, sent, triggers, store };
}

describe('P3701 hvac_controller_set_fan_speed', () => {
  it('driver manifest has no fan_speed capability', () => {
    const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', 'hvac_controller', 'driver.compose.json'), 'latin1'));
    assert.ok(!compose.capabilities.includes('fan_speed'));
    const flow = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', 'hvac_controller', 'driver.flow.compose.json'), 'latin1'));
    const card = (flow.actions || []).find((a) => a.id === 'hvac_controller_set_fan_speed');
    assert.ok(card, 'fan speed action card declared');
    const ids = card.args[0].values.map((v) => v.id).sort();
    assert.deepStrictEqual(ids, ['auto', 'high', 'low', 'medium']);
  });

  it('action routes to device.setHvacFanSpeed and never targets fan_speed', async () => {
    const { driver, actions } = loadDriver();
    await driver.onInit();
    const fn = actions.get('hvac_controller_set_fan_speed');
    assert.strictEqual(typeof fn, 'function', 'run listener registered');
    const calls = [];
    const dev = makeDevice({ async setHvacFanSpeed(v) { calls.push(v); return true; } });
    assert.strictEqual(await fn({ device: dev, fan_speed: 'high' }), true);
    assert.deepStrictEqual(calls, ['high']);
    assert.deepStrictEqual(dev.listenerCalls, []);
  });

  it('action reports failure when the device could not send', async () => {
    const { driver, actions } = loadDriver();
    await driver.onInit();
    const dev = makeDevice({ async setHvacFanSpeed() { return false; } });
    assert.strictEqual(await actions.get('hvac_controller_set_fan_speed')({ device: dev, fan_speed: 'low' }), false);
  });

  it('action without device method and without fan capability returns false instead of a silent no-op', async () => {
    const { driver, actions } = loadDriver();
    await driver.onInit();
    const dev = makeDevice();
    assert.strictEqual(await actions.get('hvac_controller_set_fan_speed')({ device: dev, fan_speed: 'low' }), false);
    assert.deepStrictEqual(dev.listenerCalls, []);
  });

  it('action returns false when no device is given', async () => {
    const { driver, actions } = loadDriver();
    await driver.onInit();
    assert.strictEqual(await actions.get('hvac_controller_set_fan_speed')({}), false);
  });

  it('other hvac actions still target real capabilities', async () => {
    const { driver, actions } = loadDriver();
    await driver.onInit();
    const dev = makeDevice();
    assert.strictEqual(await actions.get('hvac_controller_set_mode')({ device: dev, mode: 'heat' }), true);
    assert.strictEqual(await actions.get('hvac_controller_turn_off')({ device: dev }), true);
    assert.deepStrictEqual(dev.listenerCalls, [['thermostat_mode', 'heat'], ['onoff', false]]);
  });

  it('driver.js no longer calls setActuatorCapability with fan_speed', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers', 'hvac_controller', 'driver.js'), 'latin1');
    assert.ok(!src.includes("'fan_speed', args.fan_speed"));
    assert.ok(src.includes('setHvacFanSpeed'));
  });

  it('device writes DP5 enum for each dropdown value', async () => {
    const Cls = loadDeviceClass();
    const { dev, sent, triggers, store } = makeHvacDevice(Cls);
    for (const v of ['low', 'medium', 'high', 'auto']) {
      dev._hvacFanSpeed = null;
      assert.strictEqual(await dev.setHvacFanSpeed(v), true);
    }
    assert.deepStrictEqual(sent, [[5, 4, 0], [5, 4, 1], [5, 4, 2], [5, 4, 3]]);
    assert.strictEqual(triggers.length, 4);
    assert.deepStrictEqual(triggers[3], ['hvac_controller_fan_speed_changed', { fan_speed: 'auto' }]);
    assert.strictEqual(store.hvac_fan_speed, 'auto');
  });

  it('device rejects unknown fan speeds and missing EF00 manager without throwing', async () => {
    const Cls = loadDeviceClass();
    const { dev, sent } = makeHvacDevice(Cls);
    assert.strictEqual(await dev.setHvacFanSpeed('turbo'), false);
    assert.strictEqual(await dev.setHvacFanSpeed(undefined), false);
    assert.strictEqual(sent.length, 0);
    dev.tuyaEF00Manager = null;
    assert.strictEqual(await dev.setHvacFanSpeed('low'), false);
  });

  it('DP5 reports update the stored fan speed and fire the changed trigger once per change', async () => {
    const Cls = loadDeviceClass();
    const { dev, triggers, store } = makeHvacDevice(Cls);
    dev._onHvacFanReport(2);
    dev._onHvacFanReport(2);
    dev._onHvacFanReport(Buffer.from([3]));
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.strictEqual(store.hvac_fan_speed, 'auto');
    assert.deepStrictEqual(triggers.map((t) => t[1].fan_speed), ['high', 'auto']);
  });

  it('generator keeps the P3701 fan speed routing for hvac_controller', () => {
    const gen = path.join(ROOT, 'tools', 'ci', 'generate-flow-handlers.js');
    const src = fs.readFileSync(gen, 'latin1');
    assert.ok(src.includes("cardId === 'hvac_controller_set_fan_speed'"));
  });
  it('P3706 device uses only safeSetCapabilityValue (TITAN v5)', async () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers', 'hvac_controller', 'device.js'), 'latin1');
    assert.ok(!/this\.setCapabilityValue\s*\(/.test(src), 'drivers/hvac_controller/device.js must use safeSetCapabilityValue (TITAN v5)');
    const Cls = loadDeviceClass();
    const { dev, triggers } = makeHvacDevice(Cls);
    const safe = [];
    const raw = [];
    dev.hasCapability = (cap) => cap === 'fan_mode';
    dev.safeSetCapabilityValue = async (cap, value) => { safe.push([cap, value]); };
    dev.setCapabilityValue = async (cap, value) => { raw.push([cap, value]); };
    await dev._publishHvacFanSpeed('high');
    assert.deepStrictEqual(safe, [['fan_mode', 'high']]);
    assert.deepStrictEqual(raw, []);
    assert.strictEqual(triggers.length, 1);
  });
});

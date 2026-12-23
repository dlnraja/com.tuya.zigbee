'use strict';

/**
 * P3688: regression coverage for the Flow mapping bugs left by P3682 (master / bastien-home)
 * and for the unbound wait() fallback (stable-v5).
 *  - set_color cards must convert #RRGGBB to light_hue + light_saturation (0..1) and TX them.
 *  - set_color_temperature cards send 2700..6500 K and must map to light_temperature 0..1
 *    (0 = 6500 K cool, 1 = 2700 K warm); RGB-only lights emulate it via hue/saturation.
 *  - hvac_controller_set_mode must target thermostat_mode.
 *  - motion_sensor_2_reset_alarm must clear alarm_motion instead of writing 'alarm' with args.
 */

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');

function loadDriver(name) {
  const DriverClass = require(path.join(ROOT, 'drivers', name, 'driver.js'));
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

function makeDevice(caps) {
  const state = {};
  const listenerCalls = [];
  const writes = [];
  return {
    state,
    listenerCalls,
    writes,
    hasCapability(cap) { return caps.includes(cap); },
    getCapabilityValue(cap) { return state[cap]; },
    async triggerCapabilityListener(cap, value) {
      if (!caps.includes(cap)) { throw new Error('Missing Capability Listener: ' + cap); }
      listenerCalls.push([cap, value]);
      state[cap] = value;
    },
    async safeSetCapabilityValue(cap, value) { writes.push([cap, value]); state[cap] = value; },
    async setCapabilityValue(cap, value) { writes.push([cap, value]); state[cap] = value; },
  };
}

const RGB = ['rgb_bulb_E14', 'rgb_bulb_E27', 'rgb_ceiling_led_light', 'rgb_floor_led_light',
  'rgb_led_light_bar', 'rgb_led_strip', 'rgb_led_strip_controller', 'rgb_mood_light',
  'rgb_spot_GU10', 'rgb_spot_GardenLight', 'rgb_wall_led_light'];
const TUNABLE = ['tunable_bulb_E14', 'tunable_bulb_E27', 'tunable_spot_GU10'];
const RGB_CAPS = ['onoff', 'dim', 'light_hue', 'light_saturation', 'button.1'];
const TUNABLE_CAPS = ['onoff', 'dim', 'light_temperature', 'button.1'];

function findAction(actions, re) {
  for (const [id, fn] of actions) { if (re.test(id)) { return { id, fn }; } }
  return null;
}

function near(actual, expected, msg) {
  assert.ok(Math.abs(actual - expected) < 1e-6, (msg || '') + ' expected ' + expected + ' got ' + actual);
}

describe('P3688 Flow mappings (color, color temperature, HVAC mode, motion reset)', () => {
  it('11 RGB set_color cards convert #RRGGBB to light_hue + light_saturation via listeners', async () => {
    let count = 0;
    for (const name of RGB) {
      const { driver, actions } = loadDriver(name);
      await driver.onInit();
      const card = findAction(actions, /_set_color(_[0-9a-f]{5})?$/);
      assert.ok(card, name + ': set_color card registered');
      const dev = makeDevice(RGB_CAPS);
      assert.strictEqual(await card.fn({ device: dev, color: '#FF0000' }), true, name);
      assert.deepStrictEqual(dev.listenerCalls.map((c) => c[0]), ['light_hue', 'light_saturation'], name);
      near(dev.listenerCalls[0][1], 0, name + ' red hue');
      near(dev.listenerCalls[1][1], 1, name + ' red sat');
      const green = makeDevice(RGB_CAPS);
      await card.fn({ device: green, color: '00ff00' });
      near(green.listenerCalls[0][1], 1 / 3, name + ' green hue');
      const bad = makeDevice(RGB_CAPS);
      assert.strictEqual(await card.fn({ device: bad, color: 'nope' }), false, name + ' invalid hex');
      assert.deepStrictEqual(bad.listenerCalls, []);
      count += 1;
    }
    assert.strictEqual(count, 11);
  });

  it('3 tunable set_color_temperature cards map Kelvin to light_temperature 0..1', async () => {
    for (const name of TUNABLE) {
      const { driver, actions } = loadDriver(name);
      await driver.onInit();
      const card = findAction(actions, /_set_color_temperature/);
      assert.ok(card, name);
      for (const [kelvin, expected] of [[2700, 1], [6500, 0], [4600, 0.5], [0.25, 0.25], [50, 0.5]]) {
        const dev = makeDevice(TUNABLE_CAPS);
        assert.strictEqual(await card.fn({ device: dev, temperature: kelvin }), true, name);
        assert.strictEqual(dev.listenerCalls.length, 1, name + ' ' + kelvin);
        assert.strictEqual(dev.listenerCalls[0][0], 'light_temperature', name);
        near(dev.listenerCalls[0][1], expected, name + ' ' + kelvin);
      }
      const bad = makeDevice(TUNABLE_CAPS);
      assert.strictEqual(await card.fn({ device: bad, temperature: 'abc' }), false);
    }
  });

  it('11 RGB-only set_color_temperature cards emulate white temperature via hue/saturation', async () => {
    const { mapTemperatureToHueSaturation } = require('../../lib/util/color');
    for (const name of RGB) {
      const { driver, actions } = loadDriver(name);
      await driver.onInit();
      const card = findAction(actions, /_temperature$/);
      assert.ok(card, name);
      const dev = makeDevice(RGB_CAPS);
      assert.strictEqual(await card.fn({ device: dev, temperature: 2700 }), true, name);
      const called = dev.listenerCalls.map((c) => c[0]);
      assert.ok(called.includes('light_hue'), name + ' hue TX');
      assert.ok(!called.includes('light_temperature'), name + ' no missing light_temperature');
      const hs = mapTemperatureToHueSaturation(1);
      near(dev.listenerCalls[0][1], Math.max(0, Math.min(1, Number(hs.hue) || 0)), name);
    }
  });

  it('every set_color_temperature compose card declares a 2700..6500 K range', () => {
    for (const name of RGB.concat(TUNABLE)) {
      const flow = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', name, 'driver.flow.compose.json'), 'utf8'));
      const cards = (flow.actions || []).filter((a) => /_set_color(_[0-9a-f]{5})?_temperature(_[0-9a-f]{5})?$/.test(a.id));
      assert.strictEqual(cards.length, 1, name);
      const arg = cards[0].args[0];
      assert.strictEqual(arg.min, 2700, name);
      assert.strictEqual(arg.max, 6500, name);
    }
  });

  it('hvac_controller_set_mode targets thermostat_mode', async () => {
    const { driver, actions } = loadDriver('hvac_controller');
    await driver.onInit();
    const dev = makeDevice(['onoff', 'target_temperature', 'measure_temperature', 'thermostat_mode', 'button.1']);
    assert.strictEqual(await actions.get('hvac_controller_set_mode')({ device: dev, mode: 'heat' }), true);
    assert.deepStrictEqual(dev.listenerCalls, [['thermostat_mode', 'heat']]);
  });

  it('motion_sensor_2_reset_alarm clears alarm_motion locally', async () => {
    const { driver, actions } = loadDriver('motion_sensor_2');
    await driver.onInit();
    const dev = makeDevice(['measure_battery', 'measure_luminance', 'alarm_motion', 'button.1']);
    dev.state.alarm_motion = true;
    assert.strictEqual(await actions.get('motion_sensor_2_reset_alarm')({ device: dev }), true);
    assert.deepStrictEqual(dev.writes, [['alarm_motion', false]]);
    assert.deepStrictEqual(dev.listenerCalls, []);
  });

  it('no auto-generated driver targets the invalid color/mode/alarm capabilities', () => {
    const offenders = [];
    for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      const p = path.join(ROOT, 'drivers', d, 'driver.js');
      if (!fs.existsSync(p)) { continue; }
      const src = fs.readFileSync(p, 'utf8');
      if (!src.includes('AUTO-GENERATED FLOW HANDLERS')) { continue; }
      for (const cap of ['color', 'mode', 'alarm']) {
        if (src.includes("setActuatorCapability(args.device, '" + cap + "'")) { offenders.push(d + ':' + cap); }
      }
      if (src.includes('const ct = Math.max(0, Math.min(1, raw > 1 ? raw / 100 : raw))')) { offenders.push(d + ':kelvin/100'); }
    }
    assert.deepStrictEqual(offenders, []);
  });

  it('generator maps color, color temperature, mode and reset_alarm to SDK3 capabilities', () => {
    const gen = path.join(ROOT, 'tools', 'ci', 'generate-flow-handlers.js');
    const run = (d) => execFileSync(process.execPath, [gen, '--regenerate', '--preview', '--driver=' + d], { encoding: 'latin1' });
    const rgb = run('rgb_bulb_E14');
    assert.ok(rgb.includes("'light_hue', hue"), 'generator color -> light_hue');
    assert.ok(!rgb.includes("'color', args.color"), 'generator no color capability');
    assert.ok(rgb.includes('raw >= 1000'), 'generator kelvin conversion');
    const hvac = run('hvac_controller');
    assert.ok(hvac.includes("'thermostat_mode', args.mode"));
    assert.ok(hvac.includes("'target_temperature', args.temperature"));
    const motion = run('motion_sensor_2');
    assert.ok(!motion.includes("'alarm', args"));
    assert.ok(motion.includes("'alarm_motion'"));
  });
});

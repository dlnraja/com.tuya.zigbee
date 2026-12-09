'use strict';
/**
 * P3547 - exact driver presence_sensor_radar_zg205za for the HOBEIAN ZG-205Z/A /
 * HYSYIOT HS205Z/A radar (TS0225 + _TZD200_sjq0qok6 / _TZD200_1a9lu9iy).
 *
 * Contre quoi (the trap this locks): a driver that merely re-exports another
 * driver's device.js does NOT inherit that driver's declared flow cards
 * (Homey binds flow cards per driver). The AOYAN precedent
 * (presence_radar_aoyan_ay204t) declares empty flow cards, so its devices can
 * never fire the radar WHEN cards. This driver subclasses the radar device,
 * overrides flowCardPrefix, declares its own presence_sensor_radar_zg205za_*
 * cards and registers them in its own driver.js (P2449 wiring).
 *
 * Sources: Z2M zigbee-herdsman-converters src/devices/hobeian.ts ZG-205Z/A
 * (fingerprint TS0225 [_TZD200_sjq0qok6, _TZD200_1a9lu9iy], whitelabel HS205Z/A),
 * ZHA zha-device-handlers zhaquirks/tuya/tuya_motion.py TS0225 quirk.
 * Profile: P3524 HOBEIAN_ZG205ZA (UNCONFIRMED), same DP map as presence_sensor_radar.
 * Declared flow set is the honest subset this profile can actually fire:
 * presence/motion edges + lux. Dropped on purpose, with the reason each:
 * - motion_cleared: non-split profile (splitMotionPresence unset) never fires it
 *   (only _triggerPresenceFlows, which fires presence_cleared on a false edge).
 * - distance_changed / distance_within: DP122 target_distance is internal-only
 *   (stored, never painted to measure_luminance.distance).
 * - zone1/2/3_presence, zone_active: no zone DPs in the ZG205ZA map.
 * - movement_classificatio_ee75a, movement_is: no movement-classification DP.
 * - temperature_changed, humidity_changed: noTemperature / noHumidity.
 * Settings page is the slim subset this profile actually reads (P3342):
 * only the 3 P3524 aliases + the 7 settings the shared device class reads
 * directly for this driver (sensor_mode, smart_presence_while_occupied,
 * auto_unlock_occupied_on_empty, clear_presence_now, survival_watchdog,
 * radar_direct_mode, radar_direct_distance_scale). Dropped on purpose:
 * entry_sensitivity / illuminance_threshold / motion_detection_mode /
 * zh_motion_detection_mode (other models' DPs only: ZG-204ZM/ZH, see
 * configs.js; onSettings ignores them for ZG205ZA, no direct read) and the
 * homey_curtain_flip_help / mtg_mcu_freeze_help labels (read by no code).
 * Same for capabilitiesOptions: no zone1/2/3, classification or onoff
 * options (compose caps are the 4 slim ones; addCapability refuses zones,
 * classification and onoff for this config: hasRelay false, no hasMultiZone).
 * The parent's page keeps the full set for its other models. Keeping the
 * dead rows here would only cost upload-manifest bytes (P3342 ceiling).
 */
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const DRIVER = 'presence_sensor_radar_zg205za';
const PREFIX = 'presence_sensor_radar_zg205za';
const { getSensorConfig } = require('../../drivers/presence_sensor_radar/configs.js');
const BaseDevice = require('../../drivers/presence_sensor_radar/device.js');
const ZgDevice = require(`../../drivers/${DRIVER}/device.js`);
const ZgDriver = require(`../../drivers/${DRIVER}/driver.js`);
const BaseDriver = require('../../drivers/presence_sensor_radar/driver.js');

const COUPLES = [['_TZD200_sjq0qok6', 'TS0225'], ['_TZD200_1a9lu9iy', 'TS0225']];

const DECLARED_TRIGGERS = [
  `${PREFIX}_presence_detected`,
  `${PREFIX}_presence_cleared`,
  `${PREFIX}_motion_detected`,
  `${PREFIX}_illuminance_changed`,
];
const DECLARED_CONDITIONS = [
  `${PREFIX}_is_present`,
  `${PREFIX}_illuminance_above`,
  `${PREFIX}_motion_active`,
];
const DECLARED_ACTIONS = [`${PREFIX}_clear_presence`];
// Cards the profile can never fire (see header): must stay undeclared.
const NEVER_FIRED_SUFFIXES = [
  'motion_cleared', 'distance_changed', 'distance_within',
  'zone1_presence', 'zone2_presence', 'zone3_presence', 'zone_active',
  'movement_classificatio_ee75a', 'movement_is',
  'temperature_changed', 'humidity_changed',
];

function flowFile() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', DRIVER, 'driver.flow.compose.json'), 'utf8'));
}

function fakeFlow() {
  const fired = [];
  const warmed = [];
  const conditions = new Map();
  const actions = new Map();
  const flow = {
    getDeviceTriggerCard: (id) => {
      warmed.push(id);
      return { trigger: async (_device, tokens) => { fired.push({ id, tokens }); } };
    },
    getConditionCard: (id) => ({ registerRunListener: (fn) => { conditions.set(id, fn); } }),
    getActionCard: (id) => ({ registerRunListener: (fn) => { actions.set(id, fn); } }),
  };
  return { fired, warmed, conditions, actions, flow };
}

function fakeDevice(DeviceClass, mfr, pid) {
  const caps = new Map([
    ['alarm_motion', null], ['alarm_human', null],
    ['measure_luminance', null], ['measure_luminance.distance', null],
  ]);
  const { flow, fired } = fakeFlow();
  const d = Object.create(DeviceClass.prototype);
  d.log = () => {};
  d.error = () => {};
  // WHY: real timers would keep node --test alive (DeviceTelemetryEstimator
  // attaches a homey.setInterval on record); the paths under test need no timer
  // to fire, so timers are no-ops here.
  d.homey = {
    flow,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
  };
  d.getSetting = (k) => ({ zb_manufacturer_name: mfr, zb_product_id: pid, zb_model_id: pid }[k]);
  d.getStoreValue = () => undefined;
  d.setStoreValue = async () => {};
  d.getData = () => ({ manufacturerName: mfr, modelId: pid, productId: pid });
  d.hasCapability = (c) => caps.has(c);
  d.getCapabilityValue = (c) => caps.has(c) ? caps.get(c) : null;
  d.setCapabilityValue = async (c, v) => { caps.set(c, v); return true; };
  d.addCapability = async (c) => { caps.set(c, null); };
  d._cachedRadarConfig = getSensorConfig(mfr, pid);
  d._getRadarConfig = () => d._cachedRadarConfig;
  d._fired = fired;
  d._caps = caps;
  return d;
}

describe('P3547 ZG-205Z/A exact driver hosting (one couple, one driver)', () => {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  const owners = (mfr, pid) => app.drivers.filter((x) => x.zigbee
    && (x.zigbee.manufacturerName || []).some((m) => m.toLowerCase() === mfr.toLowerCase())
    && (x.zigbee.productId || []).includes(pid)).map((x) => x.id);

  it('the two _TZD200_ couples sit on presence_sensor_radar_zg205za only', () => {
    for (const [m, p] of COUPLES) {
      assert.deepStrictEqual(owners(m, p), [DRIVER], `${m}|${p}`);
    }
  });

  it('the other ZG-205Z/A couples stay on presence_sensor_radar; nothing stays on universal', () => {
    for (const [m, p] of [['_TZE200_2aaelwxk', 'TS0225'], ['_TZE200_crq3r3la', 'TS0225']]) {
      assert.deepStrictEqual(owners(m, p), ['presence_sensor_radar'], `${m}|${p}`);
    }
    for (const [m, p] of COUPLES) {
      assert.ok(!owners(m, p).includes('universal_zigbee'), `${m}|${p} not universal`);
      assert.ok(!owners(m, p).includes('presence_sensor_radar'), `${m}|${p} not on the generic radar`);
    }
  });

  it('compose is exact: 2 mfrs (exact + lowercase) x TS0225 (3 cases), slim sensor caps', () => {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', DRIVER, 'driver.compose.json'), 'utf8'));
    assert.deepStrictEqual(c.zigbee.manufacturerName,
      ['_TZD200_sjq0qok6', '_tzd200_sjq0qok6', '_TZD200_1a9lu9iy', '_tzd200_1a9lu9iy']);
    assert.deepStrictEqual(c.zigbee.productId, ['TS0225', 'ts0225', 'Ts0225']);
    // D1 / native-matrix gate: 0xEF00 (61184) is a runtime Tuya-DP fallback,
    // never mandatory for pairing. The exact driver drops it from the pairing
    // manifest like ir_blaster_zs06 did (P3422); the parent keeps it baselined.
    assert.deepStrictEqual(c.zigbee.endpoints, { 1: { clusters: [0] } });
    assert.strictEqual(c.class, 'sensor');
    assert.deepStrictEqual(c.capabilities, ['alarm_motion', 'measure_luminance', 'alarm_human', 'measure_luminance.distance']);
    assert.ok(!c.capabilities.includes('onoff'), 'no compose onoff (P2603)');
    assert.ok(!c.capabilities.includes('measure_temperature') && !c.capabilities.includes('measure_humidity'));
    assert.strictEqual(c.ui.quickAction, 'alarm_human');
    // Setting aliases of the P3524 profile resolve against this driver's settings page.
    const settings = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', DRIVER, 'driver.settings.compose.json'), 'utf8'));
    const ids = new Set();
    const walk = (a) => { for (const x of Array.isArray(a) ? a : []) { if (x.type === 'group') {walk(x.children || []);} else if (x.id) {ids.add(x.id);} } };
    walk(settings);
    for (const src of ['departure_delay', 'detection_range', 'radar_sensitivity']) {
      assert.ok(ids.has(src), `alias source ${src} is a declared setting`);
    }
    // P3342: slim settings page — exactly the 10 settings this profile reads.
    assert.deepStrictEqual([...ids].sort(), [
      'auto_unlock_occupied_on_empty', 'clear_presence_now', 'departure_delay',
      'detection_range', 'radar_direct_distance_scale', 'radar_direct_mode',
      'radar_sensitivity', 'sensor_mode', 'smart_presence_while_occupied',
      'survival_watchdog',
    ]);
    for (const dead of ['entry_sensitivity', 'illuminance_threshold',
      'motion_detection_mode', 'zh_motion_detection_mode',
      'homey_curtain_flip_help', 'mtg_mcu_freeze_help']) {
      assert.ok(!ids.has(dead), `${dead} is dead for ZG205ZA (other models only)`);
    }
    // P3342: no options for capabilities this driver can never carry.
    const optKeys = Object.keys(c.capabilitiesOptions || {});
    for (const dead of ['alarm_motion.zone1', 'alarm_motion.zone2', 'alarm_motion.zone3',
      'measure_luminance.distance.zone1', 'measure_luminance.distance.zone2',
      'measure_luminance.distance.zone3', 'measure_motion.classification', 'onoff']) {
      assert.ok(!optKeys.includes(dead), `no dead capabilitiesOptions ${dead}`);
    }
  });

  it('fingerprint DB pins the couples to the exact driver (mains, UNCONFIRMED)', () => {
    const { FINGERPRINT_DB } = require('../../lib/DeviceFingerprintDB.js');
    for (const [m, p] of COUPLES) {
      const e = FINGERPRINT_DB[`${m}|${p}`];
      assert.ok(e, `${m}|${p} in FINGERPRINT_DB`);
      assert.strictEqual(e.driver, DRIVER, `${m}|${p}`);
      assert.strictEqual(e.powerSource, 'mains', `${m}|${p}`);
      assert.ok(/UNCONFIRMED/.test(e.notes), `${m}|${p}`);
    }
  });

  it('the couples still route to the shared P3524 HOBEIAN_ZG205ZA DP profile', () => {
    for (const [m, p] of COUPLES) {
      assert.strictEqual(getSensorConfig(m, p).configName, 'HOBEIAN_ZG205ZA', `${m}|${p}`);
    }
  });
});

describe('P3547 ZG-205Z/A flow wiring (P2449): declared cards fire on this driver', () => {
  it('device.js is a real subclass with its own prefix, not a re-export', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers', DRIVER, 'device.js'), 'utf8');
    assert.ok(!/module\.exports\s*=\s*require\(['"]\.\.\/presence_sensor_radar\/device['"]\)/.test(src),
      'a plain re-export would inherit no flow cards');
    assert.ok(src.includes('flowCardPrefix'), 'subclass overrides flowCardPrefix');
    assert.strictEqual(Object.create(ZgDevice.prototype).flowCardPrefix, PREFIX);
    assert.strictEqual(Object.create(BaseDevice.prototype).flowCardPrefix, 'presence_sensor_radar');
    assert.ok(Object.getPrototypeOf(ZgDevice.prototype) === BaseDevice.prototype, 'subclass of the radar device');
    assert.ok(Object.getPrototypeOf(ZgDriver.prototype) === BaseDriver.prototype, 'driver subclass of the radar driver');
  });

  it('declared flow set is exactly the firable subset (never-fired cards stay out)', () => {
    const flow = flowFile();
    assert.deepStrictEqual((flow.triggers || []).map((t) => t.id), DECLARED_TRIGGERS);
    assert.deepStrictEqual((flow.conditions || []).map((t) => t.id), DECLARED_CONDITIONS);
    assert.deepStrictEqual((flow.actions || []).map((t) => t.id), DECLARED_ACTIONS);
    const all = [...DECLARED_TRIGGERS, ...DECLARED_CONDITIONS, ...DECLARED_ACTIONS];
    for (const suffix of NEVER_FIRED_SUFFIXES) {
      assert.ok(!all.some((id) => id === `${PREFIX}_${suffix}`), `never-fired ${suffix} must stay undeclared`);
    }
    for (const id of all) {
      assert.ok(id.length <= 50, `${id} fits the Homey flow id limit`);
    }
  });

  it('presence + lux edges fire the declared zg205za triggers (and no psr id)', async () => {
    const d = fakeDevice(ZgDevice, '_TZD200_sjq0qok6', 'TS0225');
    await d.safeSetCapabilityValue('alarm_motion', true);
    await d.safeSetCapabilityValue('alarm_motion', false);
    await d.safeSetCapabilityValue('measure_luminance', 321);
    const firedIds = d._fired.map((f) => f.id);
    assert.deepStrictEqual([...new Set(firedIds)].sort(), [...DECLARED_TRIGGERS].sort());
    assert.ok(!firedIds.some((id) => id.startsWith('presence_sensor_radar_') && !id.startsWith(`${PREFIX}_`)),
      'no presence_sensor_radar_* id may fire on this driver');
    const lux = d._fired.find((f) => f.id === `${PREFIX}_illuminance_changed`);
    assert.strictEqual(lux.tokens.lux, 321);
  });

  it('negative control: the base class fires the psr ids, never the zg205za ids', async () => {
    // This is what a re-exported device would do: the declared zg205za cards
    // would never fire. If this assertion ever passes for zg205za ids, the
    // test above has lost its power to catch a re-export regression.
    const d = fakeDevice(BaseDevice, '_TZD200_sjq0qok6', 'TS0225');
    await d.safeSetCapabilityValue('alarm_motion', true);
    await d.safeSetCapabilityValue('alarm_motion', false);
    await d.safeSetCapabilityValue('measure_luminance', 321);
    const firedIds = d._fired.map((f) => f.id);
    assert.ok(firedIds.length > 0, 'base class fires something');
    assert.ok(firedIds.every((id) => id.startsWith('presence_sensor_radar_') && !id.startsWith(`${PREFIX}_`)),
      `base fires psr ids only, got ${firedIds.join(', ')}`);
    assert.ok(!firedIds.some((id) => DECLARED_TRIGGERS.includes(id)), 'base never fires a zg205za id');
  });

  it('driver onInit warms the declared triggers and registers conditions + action', async () => {
    const { flow, warmed, conditions, actions } = fakeFlow();
    const drv = Object.create(ZgDriver.prototype);
    drv.log = () => {};
    drv.error = () => {};
    drv.homey = { flow };
    drv.developerDebugMode = false;
    await drv.onInit();
    for (const id of DECLARED_TRIGGERS) {
      assert.ok(warmed.includes(id), `trigger warmed: ${id}`);
    }
    assert.ok(!warmed.some((id) => id.startsWith('presence_sensor_radar_') && !id.startsWith(`${PREFIX}_`)),
      'no psr trigger warmed by this driver');
    for (const id of DECLARED_CONDITIONS) {
      assert.ok(conditions.has(id), `condition registered: ${id}`);
    }
    assert.ok(actions.has(`${PREFIX}_clear_presence`), 'clear_presence action registered');
    // Condition behaviour on a fake device.
    const caps = new Map([['alarm_motion', true], ['alarm_human', false], ['measure_luminance', 250]]);
    const dev = { getCapabilityValue: (c) => caps.get(c) ?? null };
    assert.strictEqual(await conditions.get(`${PREFIX}_is_present`)({ device: dev }), true);
    assert.strictEqual(await conditions.get(`${PREFIX}_motion_active`)({ device: dev }), true);
    assert.strictEqual(await conditions.get(`${PREFIX}_illuminance_above`)({ device: dev, lux: 100 }), true);
    assert.strictEqual(await conditions.get(`${PREFIX}_illuminance_above`)({ device: dev, lux: 300 }), false);
    // Action behaviour: returns true when the device can clear, false without one.
    let cleared = false;
    const clearing = { forceClearPresence: async () => { cleared = true; } };
    assert.strictEqual(await actions.get(`${PREFIX}_clear_presence`)({ device: clearing }), true);
    assert.strictEqual(cleared, true);
    assert.strictEqual(await actions.get(`${PREFIX}_clear_presence`)({ device: {} }), false);
  });
});

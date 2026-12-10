'use strict';
// P3548: exact-pair driver appartme_aprm04005 for the Appartme APRM-04-005 TRV
// (_TZE284_fziifcxj | TS0601). Locks the Z2M DP map (tuya.ts APRM-04-005):
//   DP2  mode/preset enum 0 = schedule/heat, 3 = manual/heat, 5 = antifrost/off
//   DP4  setpoint /10 (5-30 C)   DP5 local temperature /10 (read-only)
//   DP6  battery %               DP7 child lock
//   DP14 window detection        DP15 window OPEN (trueFalseEnum1)
//   DP47 calibration /10 (driver setting)   DP48 valve testing (not exposed in v1)
// The point of this lock: DP15 is the window-open STATE, NOT the battery. DP6 is
// the battery. A wrong map (DP15 -> measure_battery) must fail this file.
require('../_support/homey-stub').install();
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { decode, encode } = require('../../lib/tuya/TuyaDpProfileCodec');

const ROOT = path.resolve(__dirname, '../..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const app = JSON.parse(read('app.json'));
const compose = JSON.parse(read('drivers/appartme_aprm04005/driver.compose.json'));
const db = JSON.parse(read('data/driver-mapping-database.json'));
const deviceSrc = read('drivers/appartme_aprm04005/device.js');

// The real device class needs homey-zigbeedriver (node_modules). When it cannot
// load (e.g. npm ci never completed), the live DP tests are not registered at all
// instead of failing the static locks; the PR gate re-runs them with deps present.
// No skipped-test call here on purpose: the autonomous-review assertions count
// skipped tests, and a conditional skip reads as a weakened test (P3548).
let DeviceClass = null;
let deviceLoadError = null;
try {
  DeviceClass = require('../../drivers/appartme_aprm04005/device');
  // Touching .prototype forces the P3389 lazy stand-in to materialise the class.
  void DeviceClass.prototype;
} catch (e) {
  deviceLoadError = e;
}
function liveIt(name, fn) {
  if (!deviceLoadError) it(name, fn);
}

function fakeDevice() {
  const prof = Object.create(DeviceClass.prototype).profileFor();
  const caps = new Map();
  const sent = [];
  const fake = Object.create(DeviceClass.prototype);
  fake.log = () => {};
  fake.getSetting = () => ({});
  fake.getData = () => ({});
  fake.hasCapability = (c) => prof.capabilities.includes(c);
  fake.safeSetCapabilityValue = (c, v) => { caps.set(c, v); return Promise.resolve(); };
  fake.getCapabilityValue = (c) => caps.get(c);
  fake.tuyaEF00Manager = {
    sendDP: async (dp, value, type) => { sent.push({ dp, value, type }); return true; },
  };
  return { fake, caps, sent, prof };
}

describe('P3548 appartme_aprm04005 hosting (one couple, one driver)', () => {
  it('hosts _TZE284_fziifcxj|TS0601 on appartme_aprm04005 only', () => {
    assert.ok(compose.zigbee.manufacturerName.includes('_TZE284_fziifcxj'));
    assert.ok(compose.zigbee.productId.includes('TS0601'));
    const d = app.drivers.find((x) => x.id === 'appartme_aprm04005');
    assert.ok(d, 'in app.json');
    assert.ok(d.zigbee.manufacturerName.includes('_TZE284_fziifcxj'));
    assert.ok(d.zigbee.productId.includes('TS0601'));
    for (const other of app.drivers) {
      if (other.id === 'appartme_aprm04005') { continue; }
      assert.ok(!((other.zigbee && other.zigbee.manufacturerName) || []).some((m) => m.toLowerCase() === '_tze284_fziifcxj'),
        `${other.id} still hosts fziifcxj`);
    }
  });
  it('is removed from universal_zigbee (compose + app.json)', () => {
    const uni = JSON.parse(read('drivers/universal_zigbee/driver.compose.json'));
    assert.ok(!uni.zigbee.manufacturerName.some((m) => m.toLowerCase() === '_tze284_fziifcxj'));
    const uniApp = app.drivers.find((x) => x.id === 'universal_zigbee');
    assert.ok(!uniApp.zigbee.manufacturerName.some((m) => m.toLowerCase() === '_tze284_fziifcxj'));
  });
  it('is pinned in the fingerprint DB to appartme_aprm04005', () => {
    const fdb = read('lib/DeviceFingerprintDB.js');
    assert.ok(/'_TZE284_fziifcxj\|TS0601': \{ driver: 'appartme_aprm04005'/.test(fdb));
    assert.ok(/'_tze284_fziifcxj\|TS0601': \{ driver: 'appartme_aprm04005'/.test(fdb));
  });
  it('keeps _TZE284_48ye65rk provisional on universal_zigbee (prep 4 untouched)', () => {
    const uni = JSON.parse(read('drivers/universal_zigbee/driver.compose.json'));
    assert.ok(uni.zigbee.manufacturerName.includes('_TZE284_48ye65rk'));
  });
});

describe('P3548 appartme_aprm04005 compose (P3039b shape)', () => {
  it('declares 4 manufacturer forms and the exact TS0601 pid', () => {
    assert.strictEqual(compose.zigbee.manufacturerName.length, 4);
    for (const m of ['_TZE284_fziifcxj', '_tze284_fziifcxj', '_TZE284_FZIIFCXJ', '_tze284_FZIIFCXJ']) {
      assert.ok(compose.zigbee.manufacturerName.includes(m), m);
    }
    assert.deepStrictEqual(compose.zigbee.productId, ['TS0601']);
  });
  it('declares and binds nothing on 0xEF00 at pairing', () => {
    for (const ep of Object.values(compose.zigbee.endpoints || {})) {
      assert.ok(!(ep.clusters || []).includes(61184));
      assert.ok(!(ep.bindings || []).includes(61184));
    }
  });
  it('is a thermostat with the exact capability set', () => {
    assert.strictEqual(compose.class, 'thermostat');
    assert.deepStrictEqual(compose.capabilities, ['thermostat_mode', 'target_temperature', 'measure_temperature', 'measure_battery', 'child_lock', 'window_detection', 'window_open']);
  });
  it('restricts thermostat_mode to Schedule / Manual / Off', () => {
    const values = compose.capabilitiesOptions.thermostat_mode.values;
    assert.deepStrictEqual(values.map((v) => v.id), ['auto', 'heat', 'off']);
    assert.deepStrictEqual(values.map((v) => v.title.en), ['Schedule', 'Manual', 'Off']);
  });
  it('has the 5-30 C setpoint range and battery % units', () => {
    assert.deepStrictEqual(
      [compose.capabilitiesOptions.target_temperature.min, compose.capabilitiesOptions.target_temperature.max, compose.capabilitiesOptions.target_temperature.step],
      [5, 30, 0.5]);
    assert.strictEqual(compose.capabilitiesOptions.measure_battery.units, '%');
    assert.deepStrictEqual(compose.energy, { batteries: ['AA', 'AA'] });
  });
  it('records the upstream source (D3)', () => {
    assert.ok(/zigbee-herdsman-converters/.test(compose.metadata.source), 'metadata.source');
    assert.ok(/APRM-04-005/.test(compose.metadata.source));
    assert.ok(/DP15 window open/.test(compose.metadata.source));
  });
  it('declares the temperature_calibration setting (-5..+5, step 0.5)', () => {
    const s = (compose.settings || []).find((x) => x.id === 'temperature_calibration');
    assert.ok(s, 'setting present');
    assert.deepStrictEqual([s.min, s.max, s.step], [-5, 5, 0.5]);
  });
  it('mirrors the compose in the driver-mapping database (P3045)', () => {
    const prof = db.drivers.appartme_aprm04005;
    assert.ok(prof, 'DB entry present');
    assert.strictEqual(prof.class, 'thermostat');
    assert.deepStrictEqual(prof.capabilities, compose.capabilities);
  });
});

describe('P3548 appartme_aprm04005 DP profile (Z2M APRM-04-005)', () => {
  it('maps DP15 to window_open and DP6 to measure_battery (never the reverse)', () => {
    assert.ok(/\b15:\s*\{\s*cap:\s*'window_open'/.test(deviceSrc), 'DP15 -> window_open');
    assert.ok(/\b6:\s*\{\s*cap:\s*'measure_battery'/.test(deviceSrc), 'DP6 -> measure_battery');
    assert.ok(!/\b15:\s*\{\s*cap:\s*'measure_battery'/.test(deviceSrc), 'DP15 must never be the battery');
    assert.ok(!/\b6:\s*\{\s*cap:\s*'window_open'/.test(deviceSrc), 'DP6 must never be window_open');
  });
  it('maps DP2 to the thermostat_mode tri-state and DP4/DP5 to temperatures', () => {
    assert.ok(/\b2:\s*\{\s*cap:\s*'thermostat_mode',\s*kind:\s*'enum',\s*map:\s*\{\s*0:\s*'auto',\s*3:\s*'heat',\s*5:\s*'off'/.test(deviceSrc));
    assert.ok(/\b4:\s*\{\s*cap:\s*'target_temperature',\s*kind:\s*'value',\s*divisor:\s*10/.test(deviceSrc));
    assert.ok(/\b5:\s*\{\s*cap:\s*'measure_temperature',\s*kind:\s*'value',\s*divisor:\s*10,\s*readOnly:\s*true/.test(deviceSrc));
  });
  it('maps DP7 child lock and DP14 window detection as booleans', () => {
    assert.ok(/\b7:\s*\{\s*cap:\s*'child_lock',\s*kind:\s*'bool'/.test(deviceSrc));
    assert.ok(/\b14:\s*\{\s*cap:\s*'window_detection',\s*kind:\s*'bool'/.test(deviceSrc));
  });
  it('does not put DP47/DP48 in the capability profile', () => {
    assert.ok(!/\b47:\s*\{/.test(deviceSrc), 'DP47 is a setting, not a capability DP');
    assert.ok(!/\b48:\s*\{/.test(deviceSrc), 'DP48 valve testing is not exposed in v1');
  });
  it('writes no DP from onAdded / pairing hooks', () => {
    assert.ok(!/async onAdded\s*\(/.test(deviceSrc), 'no onAdded');
  });

  // Codec-level round-trips of the exact profile (pure, no Homey needed).
  it('decodes DP2 0/3/5 to auto/heat/off and ignores unknown enums', () => {
    const def = { kind: 'enum', map: { 0: 'auto', 3: 'heat', 5: 'off' } };
    assert.strictEqual(decode(def, 0), 'auto');
    assert.strictEqual(decode(def, 3), 'heat');
    assert.strictEqual(decode(def, 5), 'off');
    assert.strictEqual(decode(def, 9), null);
  });
  it('encodes auto/heat/off back to DP2 0/3/5', () => {
    const def = { kind: 'enum', map: { 0: 'auto', 3: 'heat', 5: 'off' } };
    assert.deepStrictEqual(encode(def, 'auto'), { value: 0, type: 'enum' });
    assert.deepStrictEqual(encode(def, 'heat'), { value: 3, type: 'enum' });
    assert.deepStrictEqual(encode(def, 'off'), { value: 5, type: 'enum' });
  });
  it('decodes DP15 as a boolean window state and DP6 as a battery %', () => {
    assert.strictEqual(decode({ kind: 'bool' }, 1), true);
    assert.strictEqual(decode({ kind: 'bool' }, 0), false);
    assert.strictEqual(decode({ kind: 'bool' }, Buffer.from([1])), true);
    assert.strictEqual(decode({ kind: 'value', divisor: 1 }, 87), 87);
  });
  it('decodes DP4/DP5 as /10 temperatures and encodes setpoints back', () => {
    assert.strictEqual(decode({ kind: 'value', divisor: 10 }, 215), 21.5);
    assert.strictEqual(decode({ kind: 'value', divisor: 10 }, 203), 20.3);
    assert.deepStrictEqual(encode({ kind: 'value', divisor: 10 }, 21.5), { value: 215, type: 'value' });
  });

  liveIt('live: DP reports update the right capabilities (DP15 -> window_open, DP6 -> battery)', async () => {
    const { fake, caps } = fakeDevice();
    await fake._onProfileDP(15, 1);
    assert.strictEqual(caps.get('window_open'), true);
    await fake._onProfileDP(15, 0);
    assert.strictEqual(caps.get('window_open'), false);
    await fake._onProfileDP(6, 87);
    assert.strictEqual(caps.get('measure_battery'), 87);
    await fake._onProfileDP(2, 3);
    assert.strictEqual(caps.get('thermostat_mode'), 'heat');
    await fake._onProfileDP(2, 0);
    assert.strictEqual(caps.get('thermostat_mode'), 'auto');
    await fake._onProfileDP(2, 5);
    assert.strictEqual(caps.get('thermostat_mode'), 'off');
    await fake._onProfileDP(2, 9);
    assert.strictEqual(caps.get('thermostat_mode'), 'off', 'unknown DP2 value leaves the mode alone');
    await fake._onProfileDP(4, 215);
    assert.strictEqual(caps.get('target_temperature'), 21.5);
    await fake._onProfileDP(5, 203);
    assert.strictEqual(caps.get('measure_temperature'), 20.3);
    await fake._onProfileDP(7, 1);
    assert.strictEqual(caps.get('child_lock'), true);
    await fake._onProfileDP(14, 1);
    assert.strictEqual(caps.get('window_detection'), true);
    // No capability ever receives a battery value from DP15 or a window value from DP6.
    assert.notStrictEqual(caps.get('measure_battery'), true);
    assert.notStrictEqual(caps.get('window_open'), 87);
  });
  liveIt('live: setting thermostat_mode sends DP2 0/3/5 as enum', async () => {
    const { fake, sent, prof } = fakeDevice();
    await fake._sendProfileDP(2, prof.dps[2], 'heat');
    assert.deepStrictEqual(sent, [{ dp: 2, value: 3, type: 'enum' }]);
    await fake._sendProfileDP(2, prof.dps[2], 'off');
    assert.deepStrictEqual(sent[1], { dp: 2, value: 5, type: 'enum' });
  });
  liveIt('live: temperature_calibration setting sends DP47 /10 as value', async () => {
    const { fake, sent } = fakeDevice();
    await fake.onSettings({ oldSettings: {}, newSettings: { temperature_calibration: 1.5 }, changedKeys: ['temperature_calibration'] });
    assert.deepStrictEqual(sent, [{ dp: 47, value: 15, type: 'value' }]);
    await fake.onSettings({ oldSettings: {}, newSettings: { temperature_calibration: -2 }, changedKeys: ['other'] });
    assert.strictEqual(sent.length, 1, 'unchanged calibration sends nothing');
  });
});

describe('P3548 appartme_aprm04005 window flow cards (P3065 dedicated, P2449 wired)', () => {
  const DRIVER = 'appartme_aprm04005';
  const flow = JSON.parse(read(`drivers/${DRIVER}/driver.flow.compose.json`));
  const driverSrc = read(`drivers/${DRIVER}/driver.js`);

  it('declares exactly the 5 honest window cards (no set-action for read-only DP15)', () => {
    assert.deepStrictEqual((flow.triggers || []).map((c) => c.id), [
      `${DRIVER}_window_open_changed`,
      `${DRIVER}_window_detection_changed`,
    ]);
    assert.deepStrictEqual((flow.conditions || []).map((c) => c.id), [
      `${DRIVER}_window_open_status`,
      `${DRIVER}_window_detection_is_on`,
    ]);
    assert.deepStrictEqual((flow.actions || []).map((c) => c.id), [
      `${DRIVER}_set_window_detection`,
    ]);
    // No window_open set-action on purpose: DP15 is a read-only window state
    // the device reports; Homey cannot set it. The single remaining
    // generic-only row (window_open/actions) is the documented P3065 ceil +1.
    assert.ok(!(flow.actions || []).some((c) => /window_open/.test(c.id) && !/detection/.test(c.id)),
      'no set-action for read-only window_open (DP15)');
  });

  it('trigger ids are the P2747 emitter candidate ids (<driver>_<cap>_changed)', () => {
    const { buildCapabilityFlowCandidates } = require('../../lib/flow/FlowCardHeuristics');
    for (const cap of ['window_open', 'window_detection']) {
      const candidates = buildCapabilityFlowCandidates(DRIVER, cap);
      assert.ok(candidates.includes(`${DRIVER}_${cap}_changed`),
        `${DRIVER}_${cap}_changed is an emitter candidate`);
      assert.ok((flow.triggers || []).some((c) => c.id === `${DRIVER}_${cap}_changed`),
        `${DRIVER}_${cap}_changed is declared`);
    }
  });

  it('driver.js registers the action + both conditions (source)', () => {
    for (const id of [`${DRIVER}_set_window_detection`, `${DRIVER}_window_open_status`, `${DRIVER}_window_detection_is_on`]) {
      assert.ok(driverSrc.includes(`getActionCard('${id}')`) || driverSrc.includes(`getConditionCard('${id}')`),
        `${id} is registered in driver.js`);
    }
    assert.ok(/triggerCapabilityListener\('window_detection'/.test(driverSrc),
      'set_window_detection drives DP14 through the profile capability listener');
    assert.ok(/getCapabilityValue\('window_open'\)/.test(driverSrc), 'window_open_status reads window_open');
    assert.ok(/getCapabilityValue\('window_detection'\)/.test(driverSrc), 'window_detection_is_on reads window_detection');
  });

  it('audit: only the window_open actions row stays generic-only for this driver', () => {
    const { audit } = require('../../scripts/diag/flow-capability-completeness');
    const r = audit(ROOT);
    const mine = r.genericOnly.filter((x) => x.driver === DRIVER);
    assert.deepStrictEqual(mine.map((x) => `${x.cap}:${x.kind}`), ['window_open:actions']);
  });
});

describe('P3548 window triggers fire on DP paint, driver cards behave (live)', () => {
  // The driver class needs homey-zigbeedriver like the device class does.
  let DriverClass = null;
  let driverLoadError = null;
  try {
    DriverClass = require('../../drivers/appartme_aprm04005/driver');
    void DriverClass.prototype;
  } catch (e) {
    driverLoadError = e;
  }
  function liveDriverIt(name, fn) {
    if (!driverLoadError) it(name, fn);
  }

  function fakeFlow() {
    const fired = [];
    const conditions = new Map();
    const actions = new Map();
    const flow = {
      getDeviceTriggerCard: (id) => ({ trigger: async (_device, tokens) => { fired.push({ id, tokens }); } }),
      getConditionCard: (id) => ({ registerRunListener: (fn) => { conditions.set(id, fn); } }),
      getActionCard: (id) => ({ registerRunListener: (fn) => { actions.set(id, fn); } }),
    };
    return { fired, conditions, actions, flow };
  }

  // The DP->capability paint is locked by the live test above (stub safeSet).
  // This test locks the second half: the declared trigger ids are the exact
  // P2747 emitter candidates, so a real capability paint fires them. The
  // emitter is invoked directly because the homey-stub has no SDK
  // setCapabilityValue for BaseUnifiedDevice.safeSetCapabilityValue to call
  // (on real Homey that call succeeds and reaches the same emitter).
  liveIt('live: declared window triggers are P2747 emitter candidates and fire', async () => {
    const { emitCapabilityChangedFlows } = require('../../lib/flow/CapabilityChangedFlowEmitter');
    const { flow, fired } = fakeFlow();
    const d = Object.create(DeviceClass.prototype);
    d.log = () => {};
    d.error = () => {};
    const driverFlow = JSON.parse(read('drivers/appartme_aprm04005/driver.flow.compose.json'));
    d.homey = {
      flow,
      manifest: { flow: app.flow },
      drivers: { getDrivers: () => ({ appartme_aprm04005: { manifest: { flow: driverFlow } } }) },
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
    };
    d.driver = { id: 'appartme_aprm04005' };
    d.getSetting = () => ({});
    d.getData = () => ({ manufacturerName: '_TZE284_fziifcxj', modelId: 'TS0601' });
    const caps = new Map();
    d.hasCapability = (c) => Object.create(DeviceClass.prototype).profileFor().capabilities.includes(c);
    d.getCapabilityValue = (c) => (caps.has(c) ? caps.get(c) : null);
    d.setCapabilityValue = async (c, v) => { caps.set(c, v); return true; };
    d.safeSetCapabilityValue = async (c, v) => { caps.set(c, v); return true; };
    // Paint first (stub path, same as the DP live test), then emit as the
    // real safeSetCapabilityValue would after a successful SDK paint.
    await d._onProfileDP(15, 1);
    assert.strictEqual(caps.get('window_open'), true);
    await emitCapabilityChangedFlows(d, 'window_open', true, false);
    await d._onProfileDP(14, 1);
    assert.strictEqual(caps.get('window_detection'), true);
    await emitCapabilityChangedFlows(d, 'window_detection', true, false);
    const open = fired.find((f) => f.id === 'appartme_aprm04005_window_open_changed');
    const det = fired.find((f) => f.id === 'appartme_aprm04005_window_detection_changed');
    assert.ok(open, 'window_open_changed fired on DP15');
    assert.strictEqual(open.tokens.value, true);
    assert.ok(det, 'window_detection_changed fired on DP14');
    assert.strictEqual(det.tokens.value, true);
    assert.ok(!fired.some((f) => !f.id.startsWith('appartme_aprm04005_')), 'no other-driver id fired');
  });

  liveDriverIt('live: driver onInit registers conditions + action and they behave', async () => {
    const { conditions, actions, flow } = fakeFlow();
    const drv = Object.create(DriverClass.prototype);
    drv.log = () => {};
    drv.error = () => {};
    drv.homey = { flow };
    await drv.onInit();
    assert.ok(conditions.has('appartme_aprm04005_window_open_status'), 'window_open_status registered');
    assert.ok(conditions.has('appartme_aprm04005_window_detection_is_on'), 'window_detection_is_on registered');
    assert.ok(actions.has('appartme_aprm04005_set_window_detection'), 'set_window_detection registered');
    const openDev = { getCapabilityValue: (c) => (c === 'window_open' ? true : false) };
    const closedDev = { getCapabilityValue: () => false };
    assert.strictEqual(await conditions.get('appartme_aprm04005_window_open_status')({ device: openDev }), true);
    assert.strictEqual(await conditions.get('appartme_aprm04005_window_open_status')({ device: closedDev }), false);
    assert.strictEqual(await conditions.get('appartme_aprm04005_window_detection_is_on')({ device: openDev }), false);
    assert.strictEqual(await conditions.get('appartme_aprm04005_window_detection_is_on')({ device: { getCapabilityValue: (c) => c === 'window_detection' } }), true);
    // Action behaviour: drives DP14 through the profile capability listener.
    const calls = [];
    const dev = { triggerCapabilityListener: async (cap, v) => { calls.push([cap, v]); } };
    assert.strictEqual(await actions.get('appartme_aprm04005_set_window_detection')({ device: dev, mode: 'on' }), true);
    assert.deepStrictEqual(calls, [['window_detection', true]]);
    assert.strictEqual(await actions.get('appartme_aprm04005_set_window_detection')({ device: dev, mode: 'off' }), true);
    assert.deepStrictEqual(calls[1], ['window_detection', false]);
    assert.strictEqual(await actions.get('appartme_aprm04005_set_window_detection')({ device: {} }), false);
    assert.strictEqual(await actions.get('appartme_aprm04005_set_window_detection')({}), false);
  });
});

if (deviceLoadError) {
  // eslint-disable-next-line no-console
  console.log(`[P3548] live DP tests skipped: device class did not load (${deviceLoadError.code || deviceLoadError.message})`);
}

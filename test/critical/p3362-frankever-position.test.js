'use strict';

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const TuyaEF00Manager = require('../../lib/tuya/TuyaEF00Manager');
const FlowLoader = require('../../lib/flow/UniversalFlowCardLoader');
const AltControlCards = require('../../lib/altcontrol/AltControlCards');

const manufacturerName = '_TZE200_1n2zev06';

function valve(token = 'sample-a') {
  // Load during the test so other suites can register their own driver mocks.
  const Valve = require('../../drivers/water_valve_smart/device');
  const store = {};
  return Object.assign(Object.create(Valve.prototype), {
    homey: { app: {} },
    driver: { manifest: { id: 'water_valve_smart' } },
    node: { manufacturerName, modelId: 'TS0601' },
    getData: () => ({ token }),
    getSetting: () => undefined,
    getStoreValue: key => structuredClone(store[key]),
    setStoreValue: async (key, value) => { store[key] = structuredClone(value); },
    hasCapability: key => key === 'valve_position',
    registerCapabilityListener() {},
    log() {},
    error() {},
  });
}

describe('P3362 FrankEver FK_V02 feedback', () => {
  it('recovers from a lookup before the interview, without selecting a different model', () => {
    const device = valve();
    device.node = {};
    device.getSetting = key => key === 'zb_manufacturer_name' ? 'unknown' : undefined;
    assert.equal(device.isFrankeverValve, false);
    assert.notEqual(device.dpMappings[102]?.capability, 'valve_position');
    device.node.manufacturerName = manufacturerName.toLowerCase();
    assert.equal(device.isFrankeverValve, false);
    device.node.modelId = 'ts0601';
    assert.equal(device.isFrankeverValve, true);
    assert.equal(device.dpMappings[102].capability, 'valve_position');
    assert.equal(device.dpMappings[101].internal, 'target_valve_position');
    assert.equal(device.dpMappings[27].settingTransform(2), 'memory');
    device.node.modelId = 'TS0207';
    assert.equal(device.isFrankeverValve, false);
  });

  it('delivers rapid VALUE reports, including 1% and the final zero, once per frame', async () => {
    const device = valve();
    const positions = [];
    const reports = [];
    device.safeSetCapabilityValue = async (key, value) => positions.push([key, value]);
    const loader = new FlowLoader(device.homey);
    device.homey.app.universalFlowLoader = loader;
    device.homey.flow = { getTriggerCard: () => ({
      trigger: async tokens => reports.push(tokens.value),
    }) };
    const manager = new TuyaEF00Manager(device);
    device.tuyaEF00Manager = manager;
    device._tuyaListeners = { legacyManager: true };
    manager.on('dpReport', ({ dpId, value }) => device._handleDP(dpId, value));
    const frame = n => ({ dp: 102, datatype: 2, length: 4, transid: n + 1, data: Buffer.from([0, 0, 0, n]) });
    for (const n of [50, 1, 0, 0, 100]) {
      await device._processTuyaPayload(frame(n));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(device.getStoreValue('lastDPValues')[102], n);
    }
    await manager.handleDatapoint(frame(101));
    await manager.handleDatapoint({ ...frame(0), transid: 11, data: Buffer.alloc(1) });
    await manager.handleDatapoint({ ...frame(0), transid: 12, datatype: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(positions, [0.5, 0.01, 0, 1].map(n => ['valve_position', n]));
    assert.deepEqual(reports, ['50', '1', '0', '100']);
    assert.equal(device.getStoreValue('lastDPValues')[102], 100);
  });

  it('matches only the selected valve on both DP cards without exposing its token', async () => {
    const device = valve();
    const other = valve('sample-b');
    for (const id of ['tuya_dp_received', 'alt_tuya_dp_received']) {
      const card = {
        registerRunListener(fn) { this.run = fn; },
        async getArgumentValues() { return [{ device, dp: 102 }]; },
        async trigger(tokens, state) { this.state = state; },
      };
      const homey = { flow: { getTriggerCard: key => key === id ? card : null } };
      if (id === 'tuya_dp_received') {
        const loader = new FlowLoader(homey);
        await loader._registerGenericDPCards();
        await loader.triggerDPReceived(device, 102, 0);
      } else {
        const alt = new AltControlCards(homey);
        alt.register();
        device.node = {};
        await alt.onDp(other, 102, 0);
        assert.equal(card.state, undefined);
        device.node = { manufacturerName, modelId: 'TS0601' };
        await alt.onDp(device, 102, 0);
      }
      assert.ok(card.state.deviceId);
      assert.ok(!JSON.stringify(card.state).includes(device.getData().token));
      assert.equal(await card.run({ device, dp: 102 }, card.state), true);
      assert.equal(await card.run({ device: other, dp: 102 }, card.state), false);
      assert.equal(await card.run({ device: valve(''), dp: 102 }, { deviceId: '', dp: 102 }), false);
    }
  });

  it('adds the position control when the interview completes after startup', async () => {
    const device = valve();
    device.node = {};
    const caps = new Set();
    const listeners = [];
    device.hasCapability = key => caps.has(key);
    device.addCapability = async key => caps.add(key);
    device.registerCapabilityListener = key => listeners.push(key);
    await device._onZigbeeIdentityResolved({ zb_manufacturer_name: manufacturerName, zb_model_id: 'TS0207' });
    assert.equal(caps.size, 0);
    const identity = { zb_manufacturer_name: manufacturerName, zb_model_id: 'TS0601' };
    await device._onZigbeeIdentityResolved(identity);
    await device._onZigbeeIdentityResolved(identity);
    assert.ok(caps.has('valve_position'));
    assert.deepEqual(listeners, ['valve_position']);
  });

  it('retries a failed listener on the next report and binds only once', async () => {
    const device = valve();
    let attempts = 0;
    device.registerCapabilityListener = () => {
      if (++attempts === 1) {throw new Error('unavailable');}
    };
    const positions = [];
    device.safeSetCapabilityValue = async (key, value) => positions.push(value);
    await device.refreshValveStatus();
    assert.equal(attempts, 1);
    await device._handleDP(102, 20);
    await device._handleDP(102, 0);
    assert.equal(attempts, 2);
    assert.deepEqual(positions, [0.2, 0]);
  });

  it('shares setup across rapid reports when the identity hook was missed', async () => {
    const device = valve();
    let adds = 0;
    let listeners = 0;
    let present = false;
    const positions = [];
    device.hasCapability = () => present;
    device.addCapability = async () => {
      adds++;
      await new Promise(resolve => setImmediate(resolve));
      present = true;
    };
    device.registerCapabilityListener = () => { listeners++; };
    device.safeSetCapabilityValue = async (key, value) => { if (present) {positions.push(value);} };
    await Promise.all([device._handleDP(102, 1), device._handleDP(102, 0)]);
    assert.equal(adds, 1);
    assert.equal(listeners, 1);
    assert.deepEqual(positions, [0.01, 0]);
  });

  it('returns the read-only query result without replaying a stored zero', async () => {
    const device = valve();
    await device.setStoreValue('lastDPValues', { 102: 0 });
    const updates = [];
    device._handleDP = dp => updates.push(dp);
    device.safeSetCapabilityValue = async key => updates.push(key);
    for (const sent of [false, true]) {
      device.tuyaEF00Manager = { async requestAllDPs(options) {
        assert.deepEqual(options, { readOnly: true, awake: true });
        return sent;
      } };
      assert.equal(await device.refreshValveStatus(), sent);
    }
    assert.deepEqual(updates, []);
  });
});

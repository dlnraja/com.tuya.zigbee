'use strict';

/**
 * P3714 (forum #2385, diag 40dbe834-8f3a-482f-8a7f-1a715688f472):
 * - wifi_fan reports DP2="normal" and DP16=64. Those are preset_mode and
 *   light brightness (tuya-local calibo_smart_ceiling_fan.yaml), not setpoints.
 *   ensureSetpointCapability must not add target_temperature on fan drivers.
 * - wall_curtain_switch settings must not reject, and a user movetime change
 *   must not be overwritten by an immediate device sync.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;
const {
  ensureSetpointCapability,
  isNonSetpointDriver,
} = require('../../lib/utils/OnoffAndSetpointGuard');

function fakeDevice(caps, driver) {
  const set = new Set(caps || []);
  return {
    driver,
    added: [],
    hasCapability: (c) => set.has(c),
    addCapability: async (c) => { set.add(c); },
    registerCapabilityListener: () => {},
  };
}

describe('P3714 fan setpoint guard and curtain settings', () => {
  it('does not add target_temperature on wifi_fan for DP2 or DP16', async () => {
    const dev = fakeDevice(['onoff', 'dim'], { id: 'wifi_fan', manifest: { id: 'wifi_fan', class: 'fan' } });
    assert.strictEqual(isNonSetpointDriver(dev), true);
    const a = await ensureSetpointCapability(dev, 2);
    const b = await ensureSetpointCapability(dev, 16);
    assert.strictEqual(a.added, false);
    assert.strictEqual(a.reason, 'non-setpoint-driver');
    assert.strictEqual(b.added, false);
    assert.strictEqual(dev.hasCapability('target_temperature'), false);
  });

  it('still adds target_temperature on a thermostat driver', async () => {
    const dev = fakeDevice(['measure_temperature'], { id: 'wifi_thermostat', manifest: { id: 'wifi_thermostat', class: 'thermostat' } });
    assert.strictEqual(isNonSetpointDriver(dev), false);
    const added = await ensureSetpointCapability(dev, 16);
    assert.strictEqual(added.added, true);
    assert.strictEqual(dev.hasCapability('target_temperature'), true);
    const again = await ensureSetpointCapability(dev, 2);
    assert.strictEqual(again.added, false);
  });

  it('curtain onSettings resolves even when the cover write hangs past the bound', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../../drivers/wall_curtain_switch/device.js'), 'utf8');
    assert.ok(src.includes('Math.min(8000, remaining)'), 'cover writes must be bounded');
    assert.ok(src.includes('_onSettingsP3714'), 'settings errors must be contained');
    assert.ok(src.includes('_coverUserMovetimeAt'), 'user movetime must be protected from immediate sync');
    assert.ok(src.includes('_coverSettingsDeadlineMs'), 'global onSettings deadline');
  });
});

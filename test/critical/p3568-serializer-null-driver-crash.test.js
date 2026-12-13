'use strict';
// P3568: Gmail crash on 9.0.1693 (Homey Pro mini 2025, Homey 13.6.0):
//   TypeError: Cannot read properties of null (reading 'getDeviceById')
//     at Object.fromJSON (homey-apps-sdk-v3/lib/SDK.js) <- homey-serializer traverse <- HomeyClient._onMessage
// The P2351/P2481 soft-fail returned null to the SDK Device reviver, which dereferences it. Inside the
// serializer a null-safe stub driver is returned; every other caller keeps the null contract.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');

const P = require(path.join(__dirname, '..', '..', 'lib', 'utils', 'safe-get-driver-patch.js'));

function fakeManager({ initialised = false } = {}) {
  const state = { initialised };
  const real = { getDeviceById: (id) => ({ id, real: true }) };
  const m = {
    getDriver(id) {
      if (id === 'motionsensor') { throw new Error('Invalid Driver ID: ' + id); }
      if (!state.initialised) { throw new Error('Driver Not Initialized: ' + id); }
      return real;
    },
  };
  P.installSafeGetDriver(m, () => {}, { force: true });
  return { m, state };
}

// Same call shape as the SDK reviver: a function named fromJSON dereferencing getDriver()
const reviver = {
  fromJSON(m, driverId, deviceId) { return m.getDriver(driverId).getDeviceById(deviceId); },
};

describe('P3568 null getDriver inside HomeySerializer.parse no longer crashes', () => {
  it('null soft-fail outside the serializer is unchanged (P2351/P2481 contract)', () => {
    const { m } = fakeManager();
    assert.strictEqual(m.getDriver('motionsensor'), null);
    assert.strictEqual(m.getDriver('plug_energy_monitor'), null);
  });

  it('foreign driver id inside fromJSON resolves to a null device instead of a TypeError', () => {
    const { m } = fakeManager();
    assert.doesNotThrow(() => reviver.fromJSON(m, 'motionsensor', 'dev-1'));
    assert.strictEqual(reviver.fromJSON(m, 'motionsensor', 'dev-1'), null);
  });

  it('own driver not yet initialised: null device now, real device once the driver is ready', () => {
    const { m, state } = fakeManager();
    assert.strictEqual(reviver.fromJSON(m, 'plug_energy_monitor', 'dev-2'), null);
    const holder = { fromJSON() { return m.getDriver('plug_energy_monitor'); } };
    const drv = holder.fromJSON();
    assert.strictEqual(drv.__p3568StubDriver, true);
    assert.deepStrictEqual(drv.getDevices(), []);
    state.initialised = true;
    assert.deepStrictEqual(drv.getDeviceById('dev-2'), { id: 'dev-2', real: true });
  });

  it('a working driver is returned untouched', () => {
    const { m } = fakeManager({ initialised: true });
    assert.deepStrictEqual(reviver.fromJSON(m, 'plug_energy_monitor', 'dev-3'), { id: 'dev-3', real: true });
  });
});

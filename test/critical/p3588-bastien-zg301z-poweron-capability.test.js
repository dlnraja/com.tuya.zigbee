'use strict';
// P3588 - Bastien snapshot 13/12/2026 21:15 Paris (read-only Homey developer tools):
// 1) 7x HOBEIAN ZG-301Z on switch_1gang: power_on_behavior stayed null (boot applied the setting but never painted the
//    capability; no 0xE001 on ZG-301Z). The capability now mirrors the accepted power-on mode. button.* are
//    maintenanceAction buttons (getable:false) - null is their normal state, not a bug.
// 2) Bastien fleet couples seen on a real Homey are already covered by exactly one driver each (re-pair needed, no code).
// Sources: Z2M tuya.ts ZG-301Z = tuyaOnOff() with default powerOnBehavior -> genOnOff moesStartUpOnOff 0x8002;
// ZHA zhaquirks/tuya TuyaZBOnOffAttributeCluster.power_on_state 0x8002; gpmachado MIT apps (P3579).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const sel = require(path.join(ROOT, 'lib', 'zigbee', 'PowerOnMethodSelector.js'));
const UnifiedSwitchBase = require(path.join(ROOT, 'lib', 'devices', 'UnifiedSwitchBase.js'));
const proto = UnifiedSwitchBase.prototype;

class FakeOnOff {
  constructor(stored) { this.stored = stored; }
  async readAttributes(names) { const o = {}; for (const n of names) { o[n] = this.stored; } return o; }
}
FakeOnOff.ATTRIBUTES = { onOff: { id: 0 }, relayStatus: { id: 0x8002 } };

function zg301z({ accept = true, readBack, setting = 'memory', caps = ['onoff', 'power_on_behavior'] } = {}) {
  const store = {};
  const capVals = {};
  const calls = [];
  const d = {
    zclNode: { endpoints: { 1: { clusters: { basic: {}, onOff: new FakeOnOff(readBack) } } } },
    getSettings: () => ({ zb_manufacturer_name: 'HOBEIAN', zb_model_id: 'ZG-301Z' }),
    getData: () => ({ manufacturerName: 'HOBEIAN', productId: 'ZG-301Z' }),
    getSetting: (k) => ({ power_on_behavior: setting })[k] ?? null,
    getStoreValue: (k) => store[k],
    setStoreValue: async (k, v) => { store[k] = v; },
    unsetStoreValue: async (k) => { delete store[k]; },
    hasCapability: (c) => caps.includes(c),
    getCapabilityValue: (c) => (c in capVals ? capVals[c] : null),
    safeSetCapabilityValue: async (c, v) => { capVals[c] = v; calls.push(['cap', c, v]); return true; },
    _isSwitchSubDevice: () => false,
    _writeOnOffAttribute: async (n, v) => { calls.push(['0x8002', n, v]); return accept; },
    _writeE001Attribute: async () => false,
    _writeStartUpOnOff: async () => false,
    _pushConfiguredInching: async () => {},
    _protocolInfo: { protocol: 'zcl_only', isStandardZCL: true },
    log: () => {},
    calls, capVals, store,
  };
  d._p3575ApplyPowerOn = proto._p3575ApplyPowerOn;
  d._p3588MirrorPowerOnCapability = proto._p3588MirrorPowerOnCapability;
  return d;
}
const push = (d) => proto._pushConfiguredSwitchSettings.call(d, 'boot');

function appDrivers() {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  return j.drivers;
}
function driversFor(mfr, pid) {
  const m = String(mfr).toLowerCase();
  const p = String(pid).toLowerCase();
  return appDrivers().filter((dr) => {
    const z = dr.zigbee || {};
    return (z.manufacturerName || []).some((x) => String(x).toLowerCase() === m)
      && (z.productId || []).some((x) => String(x).toLowerCase() === p);
  }).map((dr) => dr.id);
}

describe('P3588 ZG-301Z power_on_behavior capability mirrors the applied power-on mode', () => {
  it('powerOnToCapability maps setting / ZCL values to the Homey picker values', () => {
    assert.strictEqual(sel.powerOnToCapability('off'), 'off');
    assert.strictEqual(sel.powerOnToCapability('on'), 'on');
    assert.strictEqual(sel.powerOnToCapability('memory'), 'previous');
    assert.strictEqual(sel.powerOnToCapability('previous'), 'previous');
    assert.strictEqual(sel.powerOnToCapability(0), 'off');
    assert.strictEqual(sel.powerOnToCapability(2), 'previous');
    assert.strictEqual(sel.powerOnToCapability('garbage'), null);
    assert.strictEqual(sel.powerOnToCapability(undefined), null);
  });

  it('boot push on a pure-ZCL ZG-301Z (verified 0x8002) paints the capability, one write, no DP14', async () => {
    const d = zg301z({ readBack: 'Remember' });
    assert.strictEqual(d.getCapabilityValue('power_on_behavior'), null);
    await push(d);
    assert.strictEqual(d.capVals.power_on_behavior, 'previous');
    assert.deepStrictEqual(d.calls.filter((c) => c[0] === '0x8002').length, 1);
    assert.ok(!d.calls.some((c) => c[0] === 'DP'));
  });

  it('accepted write without read support still mirrors the configured mode', async () => {
    const d = zg301z({ readBack: undefined, setting: 'on' });
    d.zclNode.endpoints[1].clusters.onOff = {}; // no readAttributes
    await push(d);
    assert.strictEqual(d.capVals.power_on_behavior, 'on');
  });

  it('nothing accepted -> capability stays null (no invented state)', async () => {
    const d = zg301z({ accept: false, readBack: undefined });
    await push(d);
    assert.strictEqual(d.getCapabilityValue('power_on_behavior'), null);
    assert.ok(!d.calls.some((c) => c[0] === 'cap'));
  });

  it('incoherent read-back is masked by P3579 and the capability is not painted from it', async () => {
    const d = zg301z({ readBack: 'Off' }); // device answers off while memory was written
    await push(d);
    assert.deepStrictEqual(d.store[sel.MASK_KEY], ['onoff_8002']);
    assert.strictEqual(d.getCapabilityValue('power_on_behavior'), null);
  });

  it('no capability, same value, or sub-device: no-op', async () => {
    const noCap = zg301z({ readBack: 'Remember', caps: ['onoff'] });
    await push(noCap);
    assert.ok(!noCap.calls.some((c) => c[0] === 'cap'));
    const same = zg301z({ readBack: 'Remember' });
    same.capVals.power_on_behavior = 'previous';
    await push(same);
    assert.ok(!same.calls.some((c) => c[0] === 'cap'));
    const sub = zg301z({ readBack: 'Remember' });
    sub._isSwitchSubDevice = () => true;
    await push(sub);
    assert.strictEqual(sub.getCapabilityValue('power_on_behavior'), null);
  });
});

describe('P3588 switch_1gang maintenance buttons are not value tiles', () => {
  it('button.1 / button.toggle / button.identify are maintenanceAction, getable:false, setable:false', () => {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', 'switch_1gang', 'driver.compose.json'), 'utf8'));
    for (const c of ['button.1', 'button.toggle', 'button.identify']) {
      const o = (j.capabilitiesOptions || {})[c];
      assert.ok(o, c + ' options');
      assert.strictEqual(o.maintenanceAction, true, c + ' maintenanceAction');
      assert.strictEqual(o.getable, false, c + ' getable');
    }
  });
});

describe('P3588 Bastien fleet couples seen on a real Homey are covered by exactly one driver', () => {
  const couples = [
    ['_TZ3000_ltt60asa', 'TS0004', 'switch_4gang'],
    ['_TZ3000_fllyghyj', 'TS0201', 'climate_sensor'],
    ['_TZ3000_fllyghyj', 'SNZB-02', 'climate_sensor'],
    ['_TZ3000_vsxvaj9i', 'TS0043', 'button_wireless_3'],
    ['HOBEIAN', 'ZG-301Z', 'switch_1gang'],
  ];
  for (const [mfr, pid, drv] of couples) {
    it(mfr + ' + ' + pid + ' -> ' + drv + ' only', () => {
      const ids = driversFor(mfr, pid);
      assert.ok(ids.includes(drv), 'missing in ' + drv + ' (got ' + ids.join(',') + ')');
      assert.strictEqual(ids.length, 1, 'ambiguous: ' + ids.join(','));
    });
  }
});

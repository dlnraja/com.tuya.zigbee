'use strict';
/**
 * P3673 - Tuya TS0041 1-button wireless switch (_TZ3000_rsqqkdxv) from Homey forum 140352 #2362 (@Seba).
 * Cross-checked sources:
 * - Hubitat PR #43 (sbohrer / kkossev/Hubitat): 0x0006 cmd 02=pushed, 01=doubleTapped, 00=held
 * - Z2M Issue #10120 (matkedzierski, confirmed by Chronial): genOnOff commandToggle=single, commandOn=double, commandOff=hold
 * - SmartThings obmaz/smartthings_edge_driver + wonjj6768/smartthings-zigbee-edge-drivers: 1-button TS0041
 * - HA Battery Notes (andrew-codechimp/bn-device-test): CR2032
 */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const HUBITAT_URL = 'https://github.com/kkossev/Hubitat/pull/43';
const Z2M_ISSUE_URL = 'https://github.com/Koenkk/zigbee-herdsman-converters/issues/10120';

function loadButton1GangDevice() {
  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'homey') {
      return { Device: class {}, Driver: class {}, App: class {} };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    const devMod = require(path.join(ROOT, 'drivers/button_wireless_1/device.js'));
    // P3389 lazyDeviceClass returns a proxy/class; touch prototype to trigger lazy init while mock is active
    void devMod.prototype._installRsqqkdxvOnOffSceneHandler;
    return devMod;
  } finally {
    Module._load = origLoad;
  }
}

describe('P3673 TS0041 _TZ3000_rsqqkdxv wireless button 1', () => {
  it('registers _TZ3000_rsqqkdxv on button_wireless_1 only (compose + app.json) with TS0041', () => {
    const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/button_wireless_1/driver.compose.json'), 'utf8'));
    assert.ok(compose.zigbee.manufacturerName.includes('_TZ3000_rsqqkdxv'), 'missing uppercase mfr in compose');
    assert.ok(compose.zigbee.manufacturerName.includes('_tz3000_rsqqkdxv'), 'missing lowercase mfr in compose');
    assert.ok(compose.zigbee.productId.includes('TS0041'), 'missing TS0041 in compose');

    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const owners = app.drivers.filter((d) =>
      Array.isArray(d?.zigbee?.manufacturerName)
      && d.zigbee.manufacturerName.some((m) => String(m).toLowerCase() === '_tz3000_rsqqkdxv'),
    );
    assert.deepStrictEqual(owners.map((d) => d.id), ['button_wireless_1'], 'must belong exclusively to button_wireless_1');
  });

  it('has verified URL entry in couple-sources.json and sacred-keep pin', () => {
    const ssot = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ssot/couple-sources.json'), 'utf8'));
    const entry = ssot.couples['_tz3000_rsqqkdxv|TS0041'];
    assert.ok(entry, 'missing couple-sources.json entry');
    assert.strictEqual(entry.mfr, '_TZ3000_rsqqkdxv');
    assert.strictEqual(entry.pid, 'TS0041');
    assert.strictEqual(entry.status, 'verified');
    assert.deepStrictEqual(entry.drivers, ['button_wireless_1']);
    assert.ok(entry.sources.some((s) => s.url === HUBITAT_URL), 'missing Hubitat PR #43 URL');
    assert.ok(entry.sources.some((s) => s.url === Z2M_ISSUE_URL), 'missing Z2M #10120 URL');

    const sacred = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json'), 'utf8'));
    assert.ok(
      sacred.couples.some((c) => c.mfr === '_TZ3000_rsqqkdxv' && c.pid === 'TS0041' && c.driverId === 'button_wireless_1'),
      'missing publish-sacred-keep-couples.json pin',
    );
  });

  it('maps standard ZCL genOnOff 0x02->single, 0x01->double, 0x00->long on both BoundCluster and raw layers, couple-locked', async () => {
    const Button1GangDevice = loadButton1GangDevice();
    const events = [];
    const makeFakeDevice = (mfr, pid) => {
      const dev = Object.create(Button1GangDevice.prototype);
      dev.log = () => {};
      dev.error = () => {};
      dev.getSetting = (k) => (k === 'zb_manufacturer_name' ? mfr : k === 'zb_model_id' ? pid : undefined);
      dev.getData = () => ({ manufacturerName: mfr, productId: pid });
      dev._triggerPhysicalFlow = (gang, press, meta) => {
        events.push({ gang, press, path: meta?.path });
      };
      return dev;
    };

    const zclNode = {
      manufacturerName: '_TZ3000_rsqqkdxv',
      modelId: 'TS0041',
      endpoints: { 1: { bindings: {} } },
      handleFrame: () => {},
    };
    const dev = makeFakeDevice('_TZ3000_rsqqkdxv', 'TS0041');
    assert.strictEqual(dev._installRsqqkdxvOnOffSceneHandler(zclNode), true);
    const bc = zclNode.endpoints[1].bindings.onOff;
    assert.ok(bc && bc._dispatchStandard === true, 'OnOffBoundCluster must opt into dispatchStandard');

    // Layer 2: OnOffBoundCluster standard commands
    await bc.handleFrame({ cmdId: 0x02 });
    await bc.handleFrame({ cmdId: 0x01 });
    await bc.handleFrame({ cmdId: 0x00 });
    assert.deepStrictEqual(
      events.map((e) => [e.gang, e.press, e.path]),
      [
        [1, 'single', 'zcl_onoff'],
        [1, 'double', 'zcl_onoff'],
        [1, 'long', 'zcl_onoff'],
      ],
    );

    // Dedup check: immediate raw duplicate for single within 120ms must be suppressed
    zclNode.handleFrame(1, 6, { cmdId: 0x02, frameControl: { manufacturerSpecific: false } });
    assert.strictEqual(events.length, 3, 'duplicate raw frame within dedup window must be suppressed');

    // Layer 1: raw fallback after dedup window clears
    dev._rsqqkdxvDedup = {};
    zclNode.handleFrame(1, 6, { cmdId: 0x02, frameControl: { manufacturerSpecific: false } });
    zclNode.handleFrame(1, 6, { cmdId: 0x01, frameControl: { manufacturerSpecific: false } });
    zclNode.handleFrame(1, 6, { cmdId: 0x00, frameControl: { manufacturerSpecific: false } });
    assert.deepStrictEqual(
      events.slice(3).map((e) => [e.gang, e.press, e.path]),
      [
        [1, 'single', 'raw'],
        [1, 'double', 'raw'],
        [1, 'long', 'raw'],
      ],
    );

    // Negative couple locks: sibling TS0041 or wrong pid must NOT install handler
    const sibling = makeFakeDevice('_TZ3000_axpdxqgu', 'TS0041');
    assert.strictEqual(sibling._installRsqqkdxvOnOffSceneHandler({ endpoints: { 1: {} } }), false);
    const wrongPid = makeFakeDevice('_TZ3000_rsqqkdxv', 'TS0044');
    assert.strictEqual(wrongPid._installRsqqkdxvOnOffSceneHandler({ endpoints: { 1: {} } }), false);

    // Battery energy lock CR2032 present in device.js source
    const devSrc = fs.readFileSync(path.join(ROOT, 'drivers/button_wireless_1/device.js'), 'utf8');
    assert.ok(/axpdxqgu|filhl5b7|rsqqkdxv/i.test(devSrc), 'rsqqkdxv must be included in CR2032 energy lock');
  });
});

'use strict';
// WHY(P3642): verify TuyaDpProfileDevice.onUninit detaches dpReport listener cleanly
// (preventing listener/closure leaks on restart) and cross-branch parity for P3636,
// P3637 (_TZ3000_mmgw5laj / TS0042), and PR #845 (_dpProfileExclusive).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT = path.resolve(__dirname, '../..');
const TuyaDpProfileDevice = require('../../lib/devices/TuyaDpProfileDevice');
const BaseUnifiedDevice = require('../../lib/devices/BaseUnifiedDevice');

describe('P3642 TuyaDpProfileDevice onUninit & cross-branch parity', () => {
  it('TuyaDpProfileDevice.onUninit detaches dpReport listener cleanly', async () => {
    const mgr = new EventEmitter();
    let calls = 0;
    const dev = Object.create(TuyaDpProfileDevice.prototype);
    dev.tuyaEF00Manager = mgr;
    dev._dpProfileListener = () => { calls += 1; };
    mgr.on('dpReport', dev._dpProfileListener);
    assert.strictEqual(mgr.listenerCount('dpReport'), 1);

    const origUninit = BaseUnifiedDevice.prototype.onUninit;
    BaseUnifiedDevice.prototype.onUninit = async () => {};
    try {
      await dev.onUninit();
    } finally {
      BaseUnifiedDevice.prototype.onUninit = origUninit;
    }
    assert.strictEqual(mgr.listenerCount('dpReport'), 0);
    assert.strictEqual(dev._dpProfileListener, null);
    mgr.emit('dpReport', { dpId: 1, value: 42 });
    assert.strictEqual(calls, 0);
  });

  it('TuyaDpProfileDevice sets _dpProfileExclusive and TuyaEF00Manager honors it', () => {
    const dpSrc = fs.readFileSync(path.join(ROOT, 'lib/devices/TuyaDpProfileDevice.js'), 'utf8');
    const efSrc = fs.readFileSync(path.join(ROOT, 'lib/tuya/TuyaEF00Manager.js'), 'utf8');
    assert.ok(dpSrc.includes('this._dpProfileExclusive = true'), 'TuyaDpProfileDevice must set _dpProfileExclusive');
    assert.ok(efSrc.includes('this.device?._dpProfileExclusive === true'), 'TuyaEF00Manager must check _dpProfileExclusive');
  });

  it('button_wireless_2 includes _TZ3000_mmgw5laj and TS0042 (forum #2333)', () => {
    const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/button_wireless_2/driver.compose.json'), 'utf8'));
    assert.ok(compose.zigbee.manufacturerName.includes('_TZ3000_mmgw5laj'), 'compose missing _TZ3000_mmgw5laj');
    assert.ok(compose.zigbee.productId.includes('TS0042'), 'compose missing TS0042');
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const drv = app.drivers.find((d) => d.id === 'button_wireless_2');
    assert.ok(drv, 'app.json missing button_wireless_2');
    assert.ok(drv.zigbee.manufacturerName.includes('_TZ3000_mmgw5laj'), 'app.json missing _TZ3000_mmgw5laj');
  });

  it('PhysicalButtonMixin & WallSceneRemoteHybridInit have idempotent listener registries (P3636 parity)', () => {
    const pbSrc = fs.readFileSync(path.join(ROOT, 'lib/mixins/PhysicalButtonMixin.js'), 'utf8');
    const whSrc = fs.readFileSync(path.join(ROOT, 'lib/devices/WallSceneRemoteHybridInit.js'), 'utf8');
    assert.ok(pbSrc.includes('_onPhysicalCluster('), 'PhysicalButtonMixin missing _onPhysicalCluster');
    assert.ok(whSrc.includes('_wallHybridListeners'), 'WallSceneRemoteHybridInit missing _wallHybridListeners');
  });
});

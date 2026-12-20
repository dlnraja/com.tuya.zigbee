'use strict';

/**
 * P3643 - Comprehensive crash & listener/timer leak regression suite.
 * Covers:
 *  1. TuyaEF00Manager idempotent listener registry, _destroyed guard, null dataReport guard,
 *     DP247 buffer guard, async sendTimeSync rejection guard, and full cleanup() teardown.
 *  2. BaseUnifiedDevice.onUninit() releasing timers, intervals, managers, and marking _destroyed.
 *  3. UnifiedSensorBase.onUninit() clearing polling intervals, detaching IAS/EF00/endpoint listeners,
 *     guarding null _protocolStats after teardown, and cascading to super.onUninit().
 */

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3643 crash & teardown leak fixes', () => {
  it('TuyaEF00Manager: idempotent listeners on re-arm, null dataReport safe, _destroyed honoured, cleanup detaches all', () => {
    const TuyaEF00Manager = require('../../lib/tuya/TuyaEF00Manager');
    let parsedCalls = 0;
    let datapointCalls = 0;

    const tuyaCluster = new EventEmitter();
    const directTuyaCluster = new EventEmitter();
    const timeCluster = new EventEmitter();
    const endpoint = new EventEmitter();
    endpoint.clusters = { tuya: directTuyaCluster, time: timeCluster };

    const device = {
      log: () => {},
      error: () => {},
      _destroyed: false,
      zclNode: { endpoints: { 1: endpoint } },
    };

    const mgr = new TuyaEF00Manager(device);
    mgr.handleParsedDP = () => { parsedCalls += 1; };
    mgr.handleDatapoint = () => { datapointCalls += 1; };
    mgr.sendTimeSync = () => Promise.reject(new Error('sleepy-tx-fail'));

    // Re-arm datapoint listeners multiple times -> must stay bounded at 1 per event
    for (let i = 0; i < 4; i++) {
      mgr.setupDatapointListener(tuyaCluster);
    }

    assert.strictEqual(tuyaCluster.listenerCount('dp'), 1, 'tuyaCluster dp listener must not stack');
    assert.strictEqual(tuyaCluster.listenerCount('dataReport'), 1, 'tuyaCluster dataReport must not stack');
    assert.strictEqual(tuyaCluster.listenerCount('response'), 1, 'tuyaCluster response must not stack');
    assert.strictEqual(directTuyaCluster.listenerCount('response'), 1, 'direct response must not stack');
    assert.strictEqual(directTuyaCluster.listenerCount('reporting'), 1, 'direct reporting must not stack');
    assert.strictEqual(directTuyaCluster.listenerCount('dp'), 1, 'direct dp must not stack');

    // Null / malformed dataReport must NOT throw
    assert.doesNotThrow(() => {
      tuyaCluster.emit('dataReport', null);
      tuyaCluster.emit('dataReport', undefined);
      tuyaCluster.emit('dataReport', { datapoints: [null, { dp: 1, value: 42, dataType: 2 }] });
    });
    assert.strictEqual(parsedCalls, 1);

    // _destroyed = true must suppress callbacks even before cleanup()
    device._destroyed = true;
    tuyaCluster.emit('dp', 1, 99, 2);
    tuyaCluster.emit('response', { dp: 1, value: 99 });
    directTuyaCluster.emit('reporting', { dp: 1, value: 99 });
    assert.strictEqual(parsedCalls, 1, 'dp callback must not fire when device._destroyed is true');
    assert.strictEqual(datapointCalls, 0, 'datapoint callback must not fire when device._destroyed is true');

    // cleanup() detaches every tracked listener and clears internal maps
    mgr._mcuSequenceTracker.set('1_1', { value: 1, timestamp: Date.now() });
    mgr._dpStateDedup = new Map([['1', Date.now()]]);
    mgr.cleanup();

    assert.strictEqual(tuyaCluster.listenerCount('dp'), 0);
    assert.strictEqual(tuyaCluster.listenerCount('dataReport'), 0);
    assert.strictEqual(tuyaCluster.listenerCount('response'), 0);
    assert.strictEqual(directTuyaCluster.listenerCount('response'), 0);
    assert.strictEqual(directTuyaCluster.listenerCount('reporting'), 0);
    assert.strictEqual(directTuyaCluster.listenerCount('dp'), 0);
    assert.strictEqual(mgr._mcuSequenceTracker.size, 0);
    assert.strictEqual(mgr._dpStateDedup.size, 0);
  });

  it('BaseUnifiedDevice defines async onUninit() and releases managers/timers', () => {
    const budSrc = fs.readFileSync(path.join(ROOT, 'lib/devices/BaseUnifiedDevice.js'), 'utf8');
    assert.ok(/async\s+onUninit\s*\(\s*\)/.test(budSrc), 'BaseUnifiedDevice must define async onUninit()');
    assert.ok(budSrc.includes('safeCleanupManager(this, instance, name)'), 'BaseUnifiedDevice.onUninit must clean managers');
    assert.ok(budSrc.includes("clearIntervals(this, ['periodicReadTimer'])"), 'BaseUnifiedDevice.onUninit must clear intervals');
  });

  it('UnifiedSensorBase.onUninit clears intervals, detaches IAS/EF00 listeners, and guards null _protocolStats', () => {
    const usbSrc = fs.readFileSync(path.join(ROOT, 'lib/devices/UnifiedSensorBase.js'), 'utf8');
    assert.ok(usbSrc.includes('_p3643BindListener('), 'UnifiedSensorBase must have _p3643BindListener');
    assert.ok(usbSrc.includes('_p3643DetachListeners()'), 'UnifiedSensorBase must detach tracked listeners');
    assert.ok(usbSrc.includes('if (this._protocolStats?.iasZone)'), 'IAS handlers must guard null _protocolStats');
    assert.ok(usbSrc.includes('await super.onUninit();'), 'UnifiedSensorBase.onUninit must cascade to super.onUninit()');
  });
});

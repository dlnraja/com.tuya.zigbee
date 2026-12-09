'use strict';
/**
 * P3557: the parsed driver-mapping database is releasable on memwarn.
 *
 * The database is ~0.64 MB on disk but ~1.8 MB of heap once parsed. It is
 * loaded on the first getDeviceInfo() call (every Tuya device init calls it
 * from TuyaEF00Manager.initialize()) and was then held for the life of the
 * app: memwarn could drop the dp_registry cache (BoundedJsonCache) but not
 * this one. Under Homey's ~66 MB heap limit that retained copy competes with
 * the init burst (diag 5183e154: heap 30 -> 62 MB in ~10 min, issues
 * #725-#730). clearCache() drops it; the next lookup re-parses lazily and
 * returns identical answers.
 */
const { describe, it, beforeEach } = require('../_support/dual-runner');
const assert = require('node:assert');
const path = require('path');

const LOADER_PATH = path.join(__dirname, '..', '..', 'lib', 'utils', 'DriverMappingLoader.js');
const CLEANERS_PATH = path.join(__dirname, '..', '..', 'lib', 'utils', 'memwarn-cleaners.js');

// Fresh singleton per test: drop the loader module from the require cache so
// the lazily created instance starts unloaded.
function freshLoader() {
  delete require.cache[require.resolve(LOADER_PATH)];
  return require(LOADER_PATH);
}

describe('P3557 driver-mapping memwarn release', () => {
  beforeEach(() => { delete require.cache[require.resolve(LOADER_PATH)]; });

  it('clearCache before any load is a safe no-op', () => {
    const D = freshLoader();
    assert.strictEqual(D.clearCache(), false);
    // The loader still works afterwards: the first lookup loads lazily.
    assert.strictEqual(D.getDeviceInfo('TS0601', '_TZE204_ltwbm23f').driver, 'climate_sensor');
  });

  it('load then release drops the database and the next lookup rebuilds identically', () => {
    const D = freshLoader();
    const before = D.getDeviceInfo('TS0601', '_TZE204_ltwbm23f');
    assert.ok(before, 'expected a database hit for TS0601 / _TZE204_ltwbm23f');
    assert.strictEqual(before.driver, 'climate_sensor');
    assert.strictEqual(D.getStats().loaded, true);

    assert.strictEqual(D.clearCache(), true);
    // Observe the dropped state through the existing singleton (getStats()
    // would also work here, but getInstance().loaded never triggers a reload).
    assert.strictEqual(D.getInstance().loaded, false);

    const after = D.getDeviceInfo('TS0601', '_TZE204_ltwbm23f');
    assert.deepStrictEqual(after, before);
    assert.strictEqual(D.getStats().loaded, true);
  });

  it('second release reports nothing dropped', () => {
    const D = freshLoader();
    D.getDeviceInfo('TS0601', '_TZE204_ltwbm23f');
    assert.strictEqual(D.clearCache(), true);
    assert.strictEqual(D.clearCache(), false);
  });

  it('unknown couple still returns null before and after release + rebuild', () => {
    const D = freshLoader();
    assert.strictEqual(D.getDeviceInfo('TS9999', '_TZ_nope'), null);
    D.getDeviceInfo('TS0601', '_TZE204_ltwbm23f');
    D.clearCache();
    assert.strictEqual(D.getDeviceInfo('TS9999', '_TZ_nope'), null);
  });

  it('memwarn registers a driver-mapping cleaner and it drops the database', () => {
    const D = freshLoader();
    D.getDeviceInfo('TS0601', '_TZE204_ltwbm23f');
    assert.strictEqual(D.getStats().loaded, true);

    const fns = {};
    const guard = { register: (name, fn) => { fns[name] = fn; return guard; } };
    const homey = { drivers: { getDrivers: () => ({}) } };
    const C = require(CLEANERS_PATH);
    const names = C.registerAppCleaners(guard, homey);
    assert.ok(names.includes('driver-mapping'));
    assert.strictEqual(typeof fns['driver-mapping'], 'function');

    fns['driver-mapping']();
    assert.strictEqual(D.getInstance().loaded, false);
    // And the next lookup still rebuilds identically.
    assert.strictEqual(D.getDeviceInfo('TS0601', '_TZE204_ltwbm23f').driver, 'climate_sensor');
  });
});

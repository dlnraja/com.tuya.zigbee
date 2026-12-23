'use strict';

/**
 * P3678 — Prevent self-sustaining Tuya dataQuery (0x03) re-arm loop on siren/temp-humid drivers.
 * Source: JohanBendz/com.tuya.zigbee#1668 (jrevillard / JohanBendz 0.4.4 #1669),
 * cross-checked in our three drivers sharing the same pattern:
 * - drivers/sirentemphumidsensor/device.js
 * - drivers/siren_sirentemphumidsensor/device.js
 * - drivers/air_purifier_siren/device.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const DRIVERS = [
  'drivers/sirentemphumidsensor/device.js',
  'drivers/siren_sirentemphumidsensor/device.js',
  'drivers/air_purifier_siren/device.js',
];

function loadDriverClass(relPath) {
  const full = path.join(ROOT, relPath);
  const src = fs.readFileSync(full, 'utf8');
  class FakeBase {
    constructor() {
      this._destroyed = false;
      this.timers = [];
      this.nextTimerId = 1;
      this.homey = {
        setTimeout: (fn, ms) => {
          const id = this.nextTimerId++;
          this.timers.push({ id, fn, ms, cleared: false });
          return id;
        },
        clearTimeout: (id) => {
          const t = this.timers.find((x) => x.id === id);
          if (t) t.cleared = true;
        },
      };
      this.logs = [];
      this.errors = [];
    }
    log(...a) { this.logs.push(a); }
    error(...a) { this.errors.push(a); }
    onDeleted() { this._superDeleted = true; }
  }
  const mod = { exports: {} };
  const fakeRequire = (id) => {
    if (id.includes('LazyDeviceClass')) {
      return { lazyDeviceClass: (m, factory) => { m.exports = factory(); } };
    }
    if (id.includes('TuyaSpecificClusterDevice')) return FakeBase;
    if (id === 'zigbee-clusters') {
      return { Cluster: { addCluster: () => {} }, BoundCluster: class {} };
    }
    if (id.includes('tuyaUtils')) {
      return { safeMultiply: (a, b) => a * b, safeParse: (v) => v };
    }
    if (id === 'homey') return { Device: FakeBase };
    return new Proxy({}, { get: (_t, prop) => (prop === '__esModule' ? false : () => {}) });
  };
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', src);
  fn(fakeRequire, mod, mod.exports, full, path.dirname(full));
  return mod.exports;
}

for (const rel of DRIVERS) {
  describe('P3678 ' + rel, () => {
    it('removes 500ms queryAll re-arm timers from source', () => {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.equal(/this\.queryAll\(\)[^\n]*,\s*500\)/.test(src), false, '500ms queryAll re-arm must be removed');
      assert.equal(/this\.homey\.setTimeout\(\(\) => \{[^\n]*this\.queryAll\(\)/.test(src), false, 'unguarded queryAll setTimeout must be removed');
      assert.match(src, /DATA_QUERY_COOLDOWN_MS/);
      assert.match(src, /_scheduleQueryAll\(1200\)/);
      assert.match(src, /_clearQueryAllTimer\(\)/);
    });

    it('executes real driver class: no dataQuery loop on timeSync/mcuVersionRsp, cooldown active, coalesced timer cleared on delete', async () => {
      const Driver = loadDriverClass(rel);
      assert.equal(typeof Driver, 'function', 'must load real driver class (not fallback)');

      const inst = new Driver();
      let dataQueryCalls = 0;
      let timeSyncCalls = 0;
      inst.zclNode = {
        endpoints: {
          1: {
            clusters: {
              tuya: {
                dataQuery: async () => { dataQueryCalls++; },
                timeSync: async () => { timeSyncCalls++; },
              },
            },
          },
        },
      };

      await inst.onTuyaTimeSync({ sequenceNumber: 1 });
      await inst.onMcuVersionResponse({ payload: Buffer.from([0x00, 0x01]) });
      assert.equal(timeSyncCalls, 1, 'timeSync response must still be sent');
      assert.equal(inst.timers.length, 0, 'neither timeSync nor mcuVersionRsp may arm queryAll timer');
      assert.equal(dataQueryCalls, 0, 'neither handler may call dataQuery');

      // Cooldown check: two rapid queryAll() calls send only 1 dataQuery
      await inst.queryAll();
      await inst.queryAll();
      assert.equal(dataQueryCalls, 1, 'second rapid queryAll must be suppressed by cooldown');

      // Force bypass works when explicitly requested
      await inst.queryAll(true);
      assert.equal(dataQueryCalls, 2, 'forced queryAll bypasses cooldown');

      // Coalescing & cleanup on delete
      inst._scheduleQueryAll(1200);
      inst._scheduleQueryAll(1200);
      assert.equal(inst.timers.filter((t) => !t.cleared).length, 1, 'duplicate timers must be coalesced');
      inst.onDeleted();
      assert.equal(inst.timers.filter((t) => !t.cleared).length, 0, 'onDeleted must clear pending queryAll timer');
      assert.equal(inst._superDeleted, true, 'onDeleted must invoke super.onDeleted()');

      // Destroyed device never sends dataQuery
      inst._destroyed = true;
      await inst.queryAll(true);
      assert.equal(dataQueryCalls, 2, 'destroyed device must not send dataQuery');
    });
  });
}

'use strict';
// P3615: Verify 19074e52 completion - Tuya TimeSync custom GMT offset, Epoch 2000 getTimestamps(),
// and _setupTuyaTimeListeners / syncTime / queryMcuVersion parity across both TuyaSpecificClusterDevice bases.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function extractBraceBlock(src, startIdx) {
  const open = src.indexOf('{', startIdx);
  assert.ok(open >= 0, 'Opening brace not found');
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (!inDouble && !inTemplate && ch === "'" ) { inSingle = !inSingle; continue; }
    if (!inSingle && !inTemplate && ch === '"' ) { inDouble = !inDouble; continue; }
    if (!inSingle && !inDouble && ch === '`' ) { inTemplate = !inTemplate; continue; }
    if (inSingle || inDouble || inTemplate) { continue; }
    if (ch === '{') { depth++; }
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return src.slice(open + 1, i);
      }
    }
  }
  throw new Error('Matching closing brace not found');
}

describe('P3615 Tuya TimeSync / Custom GMT Offset / Epoch2000 Parity', () => {
  it('all three TuyaSpecificCluster variants implement getTimestamps(mfr, customTzOffsetSec) and Epoch 2000', () => {
    for (const rel of [
      'lib/TuyaSpecificCluster.js',
      'lib/tuya/TuyaSpecificCluster.js',
      'lib/clusters/TuyaSpecificCluster.js',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(/TuyaSpecificCluster\.getTimestamps\s*=\s*function\s*\(\s*mfr\s*,\s*customTzOffsetSec\s*=\s*null\s*\)/.test(src),
        `${rel} missing customTzOffsetSec param on getTimestamps`);
      assert.ok(/TuyaSpecificCluster\.EPOCH_2000\s*=\s*946684800/.test(src),
        `${rel} missing EPOCH_2000`);
      assert.ok(/_TZE204_qyr2m29i/.test(src), `${rel} missing Epoch 2000 mfr table`);

      const fakeCtor = { EPOCH_2000: 946684800, EPOCH_2000_MFRS: ['_TZE204_qyr2m29i'] };
      fakeCtor.needsEpoch2000 = function (mfr) {
        if (!mfr) { return false; }
        const l = String(mfr).toLowerCase();
        return fakeCtor.EPOCH_2000_MFRS.some((e) => l.includes(e.toLowerCase()));
      };
      const fnIdx = src.indexOf('TuyaSpecificCluster.getTimestamps = function');
      const body = extractBraceBlock(src, fnIdx);
      fakeCtor.getTimestamps = new Function('mfr', 'customTzOffsetSec = null', body);

      const e2k = fakeCtor.getTimestamps('_TZE204_qyr2m29i', 7200);
      assert.strictEqual(e2k.epoch, 2000);
      assert.strictEqual(e2k.tz, 7200);
      assert.strictEqual(e2k.local - e2k.utc, 7200);
      assert.strictEqual(e2k.utc, e2k.unix - 946684800);

      const e1970 = fakeCtor.getTimestamps('_TZE200_other', -18000);
      assert.strictEqual(e1970.epoch, 1970);
      assert.strictEqual(e1970.tz, -18000);
      assert.strictEqual(e1970.local - e1970.utc, -18000);
    }
  });

  it('TuyaTimeSync honors gmtOffsetHours and tzOffsetSeconds in both ZCL and Tuya EF00 sync paths', async () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib', 'tuya', 'TuyaTimeSync.js'), 'utf8');
    assert.ok(src.includes('options.tzOffsetSeconds'), 'Missing tzOffsetSeconds support');
    assert.ok(src.includes('options.gmtOffsetHours'), 'Missing gmtOffsetHours support');

    const matches = src.match(/options\.gmtOffsetHours/g) || [];
    assert.ok(matches.length >= 2, `Expected gmtOffsetHours in both ZCL and Tuya paths, found ${matches.length}`);

    const writtenZcl = [];
    const { syncDeviceTimeZCL } = require(path.join(ROOT, 'lib', 'tuya', 'TuyaTimeSync'));
    const fakeDevice = {
      log: () => {},
      zclNode: {
        endpoints: {
          1: {
            clusters: {
              time: {
                writeAttributes: async (attrs) => { writtenZcl.push(attrs); },
              },
            },
          },
        },
      },
    };
    const okZcl = await syncDeviceTimeZCL(fakeDevice, { gmtOffsetHours: 2 });
    assert.strictEqual(okZcl, true);
    assert.strictEqual(writtenZcl.length, 1);
    assert.strictEqual(writtenZcl[0].timeZone, 7200);
    assert.strictEqual(writtenZcl[0].localTime - writtenZcl[0].time, 7200);
  });

  it('both TuyaSpecificClusterDevice bases expose _setupTuyaTimeListeners, syncTime, queryMcuVersion without double-wiring', async () => {
    for (const rel of ['lib/TuyaSpecificClusterDevice.js', 'lib/tuya/TuyaSpecificClusterDevice.js']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(src.includes('_setupTuyaTimeListeners(zclNode)'), `${rel} missing _setupTuyaTimeListeners`);
      assert.ok(src.includes('async syncTime(options = {})'), `${rel} missing syncTime`);
      assert.ok(src.includes('async queryMcuVersion()'), `${rel} missing queryMcuVersion`);

      const fnStart = src.indexOf('_setupTuyaTimeListeners(zclNode) {');
      const body = extractBraceBlock(src, fnStart);
      const wireFn = new Function('zclNode', body);

      const events = {};
      const syncCalls = [];
      const dev = {
        _tuyaCluster: { on: (ev, cb) => { events[ev] = (events[ev] || 0) + 1; dev[`_cb_${ev}`] = cb; } },
        _resolveTuyaCluster: function () { return this._tuyaCluster; },
        log: () => {},
        syncTime: async (opts) => { syncCalls.push(opts); return true; },
      };
      wireFn.call(dev, null);
      wireFn.call(dev, null);
      assert.strictEqual(events.mcuSyncTime, 1, `${rel} double-wired mcuSyncTime`);
      assert.strictEqual(events.timeSync, 1, `${rel} double-wired timeSync`);

      await dev._cb_mcuSyncTime({ sequenceNumber: 42 });
      assert.deepStrictEqual(syncCalls[0], { preferTuya: true, sequenceNumber: 42 });
    }
  });
});
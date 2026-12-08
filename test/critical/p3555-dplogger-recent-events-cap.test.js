'use strict';
// P3555 (heap, R21 "every cache/map has a cap or TTL"):
// TuyaDPDataLogger._isDuplicateDPEvent kept every distinct (dpId, value) key
// in _recentDPEvents; the purge only removed entries older than 2 s once the
// size passed 80, so a burst of distinct keys inside one 2 s window grew the
// map without bound - the last unbounded map on the DP path. This locks the
// hard cap: 500 entries, oldest-first eviction. The 250 ms dedupe window is
// unchanged. Not proven as the cause of the #725/#727 crashes (no data);
// this is hardening (R21), and the real lead for those crashes stays the
// info requests for a diagnostic UUID, app/Homey version, uptime, device
// count, heap at crash and stack trace.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const TuyaDPDataLogger = require(path.join(__dirname, '..', '..', 'lib', 'tuya', 'TuyaDPDataLogger.js'));

function fakeDevice() {
  return {
    homey: {},
    log() {},
    tuyaEF00Manager: null,
    zclNode: undefined,
    getData: () => ({ ieeeAddress: '00:00:00:00:00:00:00:00', manufacturerName: '_TZE204_p3555tst', modelId: 'TS0601' }),
    getCapabilities: () => [],
    hasCapability: () => false,
    getSetting: () => undefined,
    getStoreValue: () => null,
    setStoreValue: async () => {},
  };
}

function newLogger() {
  return new TuyaDPDataLogger(fakeDevice());
}

test('P3555: 600 distinct keys stay capped at 500, oldest evicted first', () => {
  const logger = newLogger();
  const now = 1000000;
  for (let i = 0; i < 600; i++) {
    logger._isDuplicateDPEvent(1, i, now);
  }
  assert.ok(logger._recentDPEvents.size <= 500, `size must stay <= 500, got ${logger._recentDPEvents.size}`);
  assert.strictEqual(logger._recentDPEvents.size, 500, 'size must be exactly 500 after 600 distinct keys');
  assert.strictEqual(logger._recentDPEvents.has('1:0'), false, 'oldest key must have been evicted');
  assert.strictEqual(logger._recentDPEvents.has('1:599'), true, 'newest key must still be present');
});

test('P3555: duplicate detection unchanged inside/outside the 250 ms window', () => {
  const logger = newLogger();
  const now = 2000000;
  assert.strictEqual(!!logger._isDuplicateDPEvent(4, 80, now), false, 'first sighting is not a duplicate');
  assert.strictEqual(!!logger._isDuplicateDPEvent(4, 80, now + 100), true, 'same key within 250 ms is a duplicate');
  assert.strictEqual(!!logger._isDuplicateDPEvent(4, 80, now + 400), false, 'same key after 250 ms is not a duplicate');
  assert.strictEqual(!!logger._isDuplicateDPEvent(4, 81, now + 400), false, 'different value is not a duplicate');
});

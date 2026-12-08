'use strict';
// P3541 (heap, R21 "no duplicate listener registration", same class as P2915):
// TuyaDPDataLogger.initialize() registered 202 listeners on the per-device
// EF00 manager (datapoint + dpReport + dp-1..dp-200) plus the ZCL cluster
// listeners, with no idempotency guard and no destroy(). A second attach -
// same instance re-initialized, or a second logger instance created by the
// background init - would double every handler, so each DP report would be
// logged twice and the old handlers never released. This locks both halves:
// initialize() is idempotent (second call attaches nothing) and
// BaseUnifiedDevice reuses the existing logger (P2915 pattern).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');
const TuyaDPDataLogger = require(path.join(__dirname, '..', '..', 'lib', 'tuya', 'TuyaDPDataLogger.js'));

function fakeDevice(manager) {
  return {
    homey: {},
    log() {},
    tuyaEF00Manager: manager || null,
    zclNode: undefined,
    getData: () => ({ ieeeAddress: '00:00:00:00:00:00:00:00', manufacturerName: '_TZE204_p3541tst', modelId: 'TS0601' }),
    getCapabilities: () => [],
    hasCapability: () => false,
    getSetting: () => undefined,
    getStoreValue: () => null,
    setStoreValue: async () => {},
  };
}

test('P3541: second initialize() attaches no more listeners, each report logged once', async () => {
  const manager = new EventEmitter();
  const device = fakeDevice(manager);
  const logger = new TuyaDPDataLogger(device);

  let logCalls = 0;
  const origLogDP = logger._logDP.bind(logger);
  logger._logDP = (...args) => { logCalls += 1; return origLogDP(...args); };

  assert.strictEqual(await logger.initialize(), true, 'first initialize must succeed');
  assert.strictEqual(manager.listenerCount('datapoint'), 1, 'datapoint must have exactly 1 listener');
  assert.strictEqual(manager.listenerCount('dpReport'), 1, 'dpReport must have exactly 1 listener');
  assert.strictEqual(manager.listenerCount('dp-42'), 1, 'dp-42 must have exactly 1 listener');
  assert.strictEqual(manager.listenerCount('dp-200'), 1, 'dp-200 must have exactly 1 listener');

  assert.strictEqual(await logger.initialize(), true, 'second initialize must succeed (idempotent)');
  assert.strictEqual(manager.listenerCount('datapoint'), 1, 'second initialize must not add a datapoint listener');
  assert.strictEqual(manager.listenerCount('dpReport'), 1, 'second initialize must not add a dpReport listener');
  assert.strictEqual(manager.listenerCount('dp-42'), 1, 'second initialize must not add a dp-42 listener');

  // Each emitted report must reach _logDP exactly once, not twice.
  manager.emit('dpReport', { dpId: 4, value: 80, dpType: 2 });
  assert.strictEqual(logCalls, 1, `one dpReport emit must log once, logged ${logCalls} times`);
  manager.emit('datapoint', { dp: 4, value: 81, dpType: 2 });
  assert.strictEqual(logCalls, 2, `one datapoint emit must log once, logged ${logCalls} times total`);
  manager.emit('dp-42', 1);
  assert.strictEqual(logCalls, 3, `one dp-42 emit must log once, logged ${logCalls} times total`);
});

test('P3541: failed first initialize (no manager) does not block a later retry', async () => {
  const device = fakeDevice(null);
  const logger = new TuyaDPDataLogger(device);
  assert.strictEqual(await logger.initialize(), false, 'initialize without a manager must fail');
  assert.strictEqual(logger._initialized, false, 'failed initialize must not set the flag');

  const manager = new EventEmitter();
  device.tuyaEF00Manager = manager;
  assert.strictEqual(await logger.initialize(), true, 'retry with a manager must succeed');
  assert.strictEqual(manager.listenerCount('dp-42'), 1, 'retry must attach exactly 1 dp-42 listener');
  assert.strictEqual(await logger.initialize(), true, 'third initialize must still be idempotent');
  assert.strictEqual(manager.listenerCount('dp-42'), 1, 'third initialize must not add a listener');
});

test('P3541: BaseUnifiedDevice reuses the existing dpLogger (P2915 pattern, source lock)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'devices', 'BaseUnifiedDevice.js'), 'utf8');
  assert.ok(
    src.includes('if (!this.dpLogger) { this.dpLogger = new TuyaDPDataLogger(this); }'),
    'background init must reuse the existing dpLogger instead of creating a second instance',
  );
});

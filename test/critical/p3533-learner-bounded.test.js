'use strict';
// P3533 (GH#698/#700/#699/#701 heap OOM): IntelligentDeviceLearner grew 1:1 with
// every DP/ZCL report for the life of the device (values/rawValues/timestamps
// arrays, never capped, rawValues never read). This locks the bounded window:
// at most 20 samples kept per DP / per ZCL attribute, ever-seen counts preserved.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { IntelligentDeviceLearner } = require(path.join(__dirname, '..', '..', 'lib', 'IntelligentDeviceLearner.js'));
const { BoundedFifoMap } = require(path.join(__dirname, '..', '..', 'lib', 'memory', 'BoundedCollections.js'));

function fakeDevice() {
  return {
    homey: {},
    log() {},
    getData: () => ({ ieeeAddress: '00:00:00:00:00:00:00:00', manufacturerName: '_TZE200_p3533tst', modelId: 'TS0601' }),
    getStoreValue: () => null,
    setStoreValue: async () => {},
  };
}

test('P3533: recordDP keeps at most 20 samples per DP, total count survives', () => {
  const learner = new IntelligentDeviceLearner(fakeDevice());
  for (let i = 0; i < 5000; i++) { learner.recordDP(2, 20 + (i % 10), 200 + (i % 10)); }
  const record = learner._observedDPs.get(2);
  assert.ok(record, 'DP2 record exists');
  assert.ok(record.values.length <= 20, `values length ${record.values.length} must be <= 20`);
  assert.ok(record.timestamps.length <= 20, `timestamps length ${record.timestamps.length} must be <= 20`);
  assert.strictEqual(record.total, 5000, 'ever-seen total must be preserved');
  assert.strictEqual(record.rawValues, undefined, 'rawValues was written but never read; it must be gone');
  assert.strictEqual(learner._getTotalSamples(), 5000, 'total samples must use the counter, not the window');
  // Inference still works with a 20-sample window (>= 2 samples needed).
  assert.ok(record.min <= 20 && record.max >= 29, 'min/max must still be tracked incrementally');
});

test('P3533: recordZCL keeps at most 20 samples per attribute, total count survives', () => {
  const learner = new IntelligentDeviceLearner(fakeDevice());
  for (let i = 0; i < 5000; i++) { learner.recordZCL(1026, 'msTemperatureMeasurement', 'measuredValue', 210 + (i % 5)); }
  const cluster = learner._observedZCL.get(1026);
  const attr = cluster.attributes.get('measuredValue');
  assert.ok(attr.values.length <= 20, `values length ${attr.values.length} must be <= 20`);
  assert.strictEqual(attr.total, 5000);
  assert.strictEqual(learner._getTotalSamples(), 5000);
});

test('P3533: _buildDPMappings reports the ever-seen sampleCount, not the window', () => {
  const learner = new IntelligentDeviceLearner(fakeDevice());
  for (let i = 0; i < 100; i++) { learner.recordDP(1, i % 2, i % 2); }
  const record = learner._observedDPs.get(1);
  record.inferred = 'alarm_motion';
  record.valueType = 'boolean';
  const mappings = learner._buildDPMappings();
  assert.strictEqual(mappings[1].sampleCount, 100);
});

test('P3533: destroy() clears observed maps', () => {
  const learner = new IntelligentDeviceLearner(fakeDevice());
  learner.recordDP(2, 21, 210);
  learner.recordZCL(1026, 'msTemperatureMeasurement', 'measuredValue', 210);
  learner.destroy();
  assert.strictEqual(learner._observedDPs.size, 0);
  assert.strictEqual(learner._observedZCL.size, 0);
});

test('P3533: DiagnosticAPI / AdvancedAnalytics use BoundedFifoMap (source lock)', () => {
  // These modules require 'homey' at load time, so lock the wiring by source
  // instead of importing them in a bare node:test run.
  const fs = require('fs');
  const diag = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'diagnostics', 'DiagnosticAPI.js'), 'utf8');
  assert.match(diag, /new BoundedFifoMap\(256\)/, 'DiagnosticAPI errors must be a BoundedFifoMap(256)');
  assert.match(diag, /new BoundedFifoMap\(200\)/, 'DiagnosticAPI devices must be a BoundedFifoMap(200)');
  assert.match(diag, /error\.devices\.length < 20/, 'per-error device list must be capped');
  const analytics = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'analytics', 'AdvancedAnalytics.js'), 'utf8');
  assert.match(analytics, /new BoundedFifoMap\(200\)/, 'AdvancedAnalytics deviceMetrics must be a BoundedFifoMap(200)');
  assert.match(analytics, /metrics\.timestamp = Date\.now\(\)/, 'cleanup() reads metrics.timestamp; it must be set');
  const fifo = new BoundedFifoMap(3);
  fifo.set('a', 1); fifo.set('b', 2); fifo.set('c', 3); fifo.set('d', 4);
  assert.strictEqual(fifo.size, 3);
  assert.strictEqual(fifo.has('a'), false, 'oldest key must be evicted first');
});

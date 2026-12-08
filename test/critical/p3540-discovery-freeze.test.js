'use strict';
// P3540 (GH#698/#700 heap OOM, diag 5183e154): IntelligentDPAutoDiscovery ran
// its full learning pipeline on EVERY DP report for the life of the device,
// even though the learning window is 15 min by design: sample push + the
// 14-candidate inference over up to 240 samples + profile recompute + a
// (throttled) store write, per report, forever. The `learningPhase` flag was
// computed but never consulted by recordDP. This locks the freeze: after the
// window, a DP that already has an inference keeps only cheap scalar updates
// (lastValue/lastUpdate/counters, so applyDiscoveredValue keeps working);
// a DP with no inference yet (late-appearing DP) keeps learning, but its
// inference is throttled to at most once per 5 min.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const IntelligentDPAutoDiscovery = require(path.join(__dirname, '..', '..', 'lib', 'sensors', 'IntelligentDPAutoDiscovery.js'));

const WINDOW_MS = 15 * 60 * 1000;
const REINFER_MS = 5 * 60 * 1000;

function fakeDevice() {
  return {
    homey: {},
    log() {},
    getData: () => ({ ieeeAddress: '00:00:00:00:00:00:00:00', manufacturerName: '_TZE204_p3540tst', modelId: 'TS0601' }),
    getCapabilities: () => [],
    getSetting: () => undefined,
    getStoreValue: () => null,
    setStoreValue: async () => {},
  };
}

function countInferences(discovery) {
  let count = 0;
  const orig = discovery._inferDPType.bind(discovery);
  discovery._inferDPType = (...args) => { count += 1; return orig(...args); };
  return () => count;
}

// Feed DP4 (battery 78-82) over a full 15-min window: it must learn.
function learnBattery(discovery, t0) {
  for (let i = 0; i < 100; i++) {
    discovery.recordDP(4, 78 + (i % 5), { dpType: 'number', direction: 'rx', source: 'tuya_dp', timestamp: t0 + i * 9000 });
  }
  const rec = discovery.discoveredDPs.get(4);
  assert.strictEqual(rec.inferredType, 'battery_percent', `DP4 must infer battery_percent, got ${rec.inferredType}`);
  assert.ok(rec.confidence >= 35, `DP4 confidence ${rec.confidence} must be >= 35`);
  return rec;
}

test('P3540: in-window learning still works (battery DP infers)', () => {
  const t0 = Date.now();
  const discovery = new IntelligentDPAutoDiscovery(fakeDevice(), { startTime: t0 });
  learnBattery(discovery, t0);
});

test('P3540: post-window, a learned DP is frozen (no samples, no inference, scalars live)', () => {
  const t0 = Date.now();
  const discovery = new IntelligentDPAutoDiscovery(fakeDevice(), { startTime: t0 });
  const rec = learnBattery(discovery, t0);
  const samplesBefore = rec.samples.length;
  const inferCount = countInferences(discovery);

  // 1000 more reports after the window, 1 s apart, values varying.
  for (let i = 0; i < 1000; i++) {
    discovery.recordDP(4, 78 + (i % 5), { dpType: 'number', direction: 'rx', source: 'tuya_dp', timestamp: t0 + WINDOW_MS + 1000 + i * 1000 });
  }

  assert.strictEqual(rec.samples.length, samplesBefore, `frozen DP samples must stay at ${samplesBefore}, got ${rec.samples.length}`);
  assert.strictEqual(inferCount(), 0, `frozen DP must run 0 inferences post-window, ran ${inferCount()}`);
  assert.strictEqual(rec.inferredType, 'battery_percent', 'inference must be preserved');
  assert.ok(rec.confidence >= 35, 'confidence must be preserved');
  assert.strictEqual(rec.lastValue, 78 + (999 % 5), 'lastValue must keep tracking live values');
  assert.strictEqual(rec.lastUpdate, t0 + WINDOW_MS + 1000 + 999 * 1000, 'lastUpdate must keep tracking');
  assert.strictEqual(discovery.learningPhase, false, 'learningPhase must be false after the window');
  // applyDiscoveredValue still works from the frozen inference.
  const applied = discovery.applyDiscoveredValue(4, 81);
  assert.ok(applied && applied.value === 81, `applyDiscoveredValue must keep working from frozen inference, got ${JSON.stringify(applied)}`);
  assert.strictEqual(applied.capability, 'measure_battery', 'frozen inference must keep its capability');
});

test('P3540: post-window, an unlearned DP (schedule buffer) keeps samples but inference is throttled to 5 min', () => {
  const t0 = Date.now();
  const discovery = new IntelligentDPAutoDiscovery(fakeDevice(), { startTime: t0 });
  const sched = Buffer.alloc(25, 0x12);
  // 100 in-window reports: stays unknown (buffers never infer).
  for (let i = 0; i < 100; i++) {
    discovery.recordDP(102, sched, { dpType: 'raw', direction: 'rx', source: 'tuya_dp', timestamp: t0 + i * 9000 });
  }
  const rec = discovery.discoveredDPs.get(102);
  assert.strictEqual(rec.inferredType, 'unknown', 'schedule DP must stay unknown');
  assert.strictEqual(rec.confidence, 0, 'schedule DP confidence must stay 0');
  const samplesBefore = rec.samples.length;
  const inferCount = countInferences(discovery);

  // 1000 post-window reports, 1 s apart (1000 s < 4 x 5 min).
  const postStart = t0 + WINDOW_MS + 1000;
  for (let i = 0; i < 1000; i++) {
    discovery.recordDP(102, sched, { dpType: 'raw', direction: 'rx', source: 'tuya_dp', timestamp: postStart + i * 1000 });
  }

  assert.ok(rec.samples.length > samplesBefore, `unlearned DP samples must keep growing (${samplesBefore} -> ${rec.samples.length})`);
  // At most one inference per 5 min over the 1000 s post-window flood.
  assert.ok(inferCount() <= 4, `unlearned DP inferences must be throttled to <= 4 over 1000 s, ran ${inferCount()}`);
});

test('P3540: a late DP with fewer than 20 samples never freezes on a thin inference', () => {
  const t0 = Date.now() - WINDOW_MS - 5 * 60 * 1000; // window already over
  const discovery = new IntelligentDPAutoDiscovery(fakeDevice(), { startTime: t0 });
  const lateStart = Date.now();
  // 15 reports, 1 s apart: the 1-sample inference already says battery, but
  // with < 20 samples the DP must keep accumulating (no freeze).
  for (let i = 0; i < 15; i++) {
    discovery.recordDP(4, 78 + (i % 5), { dpType: 'number', direction: 'rx', source: 'tuya_dp', timestamp: lateStart + i * 1000 });
  }
  let rec = discovery.discoveredDPs.get(4);
  assert.strictEqual(rec.inferredType, 'battery_percent', 'even 1 sample infers battery (thin evidence)');
  assert.strictEqual(rec.samples.length, 15, `thin DP must keep sampling, got ${rec.samples.length}`);
  // One report 6 min later re-infers over 16 samples; then 10 more reports:
  // the freeze only engages once 20 samples back the inference.
  discovery.recordDP(4, 81, { dpType: 'number', direction: 'rx', source: 'tuya_dp', timestamp: lateStart + 15 * 1000 + REINFER_MS + 1000 });
  for (let i = 0; i < 10; i++) {
    discovery.recordDP(4, 78 + (i % 5), { dpType: 'number', direction: 'rx', source: 'tuya_dp', timestamp: lateStart + 16 * 1000 + REINFER_MS + 2000 + i * 1000 });
  }
  rec = discovery.discoveredDPs.get(4);
  assert.strictEqual(rec.samples.length, 20, `DP must freeze once 20 samples back the inference, got ${rec.samples.length}`);
  assert.strictEqual(rec.inferredType, 'battery_percent', 'frozen inference must be preserved');
});

test('P3540: a late DP first seen after the window still learns', () => {
  const t0 = Date.now() - WINDOW_MS - 5 * 60 * 1000; // window already over at construction
  const discovery = new IntelligentDPAutoDiscovery(fakeDevice(), { startTime: t0 });
  const lateStart = Date.now();
  // 100 samples spaced over 15 min of (simulated) time, all post-window.
  for (let i = 0; i < 100; i++) {
    discovery.recordDP(4, 78 + (i % 5), { dpType: 'number', direction: 'rx', source: 'tuya_dp', timestamp: lateStart + i * 9000 });
  }
  // One more report 6 min later so the 5-min re-inference runs over the full set.
  discovery.recordDP(4, 81, { dpType: 'number', direction: 'rx', source: 'tuya_dp', timestamp: lateStart + 100 * 9000 + REINFER_MS + 1000 });
  const rec = discovery.discoveredDPs.get(4);
  assert.strictEqual(rec.inferredType, 'battery_percent', `late DP must still learn, got ${rec.inferredType}`);
  assert.ok(rec.confidence >= 35, `late DP confidence ${rec.confidence} must be >= 35`);
});

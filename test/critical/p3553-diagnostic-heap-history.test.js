'use strict';
/**
 * P3553 (GH#698 #699 #700 #701 #702): diagnostic reports must carry heap history.
 *
 * WHY: OOM/crash reports arrive with no heap context (diag log 5183e154: heap
 * 30 -> 62 MB in 10 min, no stack, no uptime, no version). The JSON report had
 * only an instant memoryUsage snapshot and the text export had NO performance
 * section at all, so a pasted report was useless for OOM triage. The fix
 * attaches the MemoryBudget snapshot (level, last sample, heap history,
 * thresholds, stats) to performance.memoryBudget and adds a Performance
 * section (heap, uptime, Homey version, budget level, history trail) to the
 * text export.
 *
 * Negative control (P2469): on unpatched code performance.memoryBudget is
 * undefined and the text export has no Performance section, so tests 1 and 3
 * fail. Verified by running this file with lib/features/DiagnosticReportExport.js
 * reverted (git stash): 2/3 fail.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const DiagnosticReportExport = require('../../lib/features/DiagnosticReportExport');
const { shared, _resetShared } = require('../../lib/memory/MemoryBudget');

function stubHomey() {
  return {
    version: '12.9.0',
    ManagerDevices: { getDevices: () => ({}) },
  };
}

test('P3553: JSON report carries the MemoryBudget snapshot (level, history, thresholds)', async () => {
  _resetShared();
  const budget = shared();
  budget.sample();
  budget.sample();
  budget.sample();
  const exporter = new DiagnosticReportExport(stubHomey());
  const report = await exporter.generateReport();

  assert.ok(report.performance, 'performance section must exist');
  const mb = report.performance.memoryBudget;
  assert.ok(mb, 'performance.memoryBudget must be present (P3553)');
  assert.ok(['ok', 'elevated', 'high', 'critical'].includes(mb.level), `level must be a known level, got ${mb.level}`);
  assert.equal(typeof mb.thresholdsMB.elevated, 'number', 'thresholds must be present');
  assert.equal(mb.thresholdsMB.elevated, 45);
  assert.equal(mb.thresholdsMB.high, 60);
  assert.equal(mb.thresholdsMB.critical, 75);
  assert.ok(Array.isArray(mb.history), 'history must be an array');
  assert.ok(mb.history.length >= 3, `history must record the samples taken, got ${mb.history.length}`);
  for (const entry of mb.history) {
    assert.equal(entry.length, 2, 'each history entry is [timestamp, heapMB]');
    assert.equal(typeof entry[0], 'number');
    assert.equal(typeof entry[1], 'number');
    assert.ok(entry[1] > 0, 'heapMB must be positive');
  }
  assert.ok(mb.last && typeof mb.last.heapMB === 'number', 'last sample must carry heapMB');
  assert.ok(mb.stats && typeof mb.stats.samples === 'number', 'stats must be present');
  _resetShared();
});

test('P3553: instant memoryUsage and uptime are still present', async () => {
  const exporter = new DiagnosticReportExport(stubHomey());
  const report = await exporter.generateReport();
  assert.ok(report.performance.memoryUsage, 'memoryUsage must still be present');
  assert.equal(typeof report.performance.memoryUsage.heapUsed, 'number');
  assert.equal(typeof report.performance.uptime, 'number');
  assert.ok(report.metadata.appVersion, 'app version must be present');
  assert.equal(report.metadata.homeyVersion, '12.9.0');
  _resetShared();
});

test('P3553: text export has a Performance section with heap, uptime, version and budget trail', async () => {
  _resetShared();
  const exporter = new DiagnosticReportExport(stubHomey());
  const text = await exporter.exportAsText();
  assert.ok(text.includes('--- Performance ---'), 'text export must have a Performance section');
  assert.ok(text.includes('Homey Version: 12.9.0'), 'text export must show the Homey version');
  assert.ok(text.includes('Uptime:'), 'text export must show uptime');
  assert.ok(text.includes('Heap:'), 'text export must show the heap');
  assert.ok(text.includes('Memory budget:'), 'text export must show the memory budget level');
  assert.ok(text.includes('Heap history'), 'text export must show the heap history trail');
  _resetShared();
});

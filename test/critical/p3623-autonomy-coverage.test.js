'use strict';
/**
 * P3623 - autonomy coverage anti-regression locks.
 * Token-free: deterministic code only, no network, inline fixtures.
 * Locks: weekend detection, core-gap reporting, #557 never relanced,
 * no relance at J+1, Test confirmation only on exact Test match,
 * harvest-email plan matches only the digest notifications.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const A = require('../../scripts/autonomy/coverage-audit');
const H = require('../../scripts/autonomy/coverage-helpers');

test('firesWeekend: daily, weekday-only, weekend, ranges', () => {
  assert.equal(A.firesWeekend('17 8 * * *'), true);
  assert.equal(A.firesWeekend('23 8 * * 1-5'), false);
  assert.equal(A.firesWeekend('40 5 * * 0'), true);
  assert.equal(A.firesWeekend('20 6 * * 0'), true);
  assert.equal(A.firesWeekend('0 5 * * 1'), false);
  assert.equal(A.firesWeekend('25 5 * * 2,5'), false);
  assert.equal(A.firesWeekend('bad'), false);
});

test('parseWorkflow ignores cron strings in comments', () => {
  const w = A.parseWorkflow(
    '# Triggers: cron: 17 2 * * * + workflow_dispatch\n' +
    'name: X\non:\n  workflow_dispatch:\njobs: {}\n');
  assert.deepEqual(w.crons, []);
  assert.deepEqual(w.triggers, ['workflow_dispatch']);
});

test('audit flags core weekend gap and undocumented dispatch-only', () => {
  const files = [
    { file: 'daily-digest.yml', text: 'name: D\non:\n  schedule:\n' +
      "    - cron: '23 8 * * 1-5'\n  workflow_dispatch:\n" },
    { file: 'harvest-leads-autointegrate.yml', text: 'name: H\non:\n' +
      "  schedule:\n    - cron: '17 8 * * *'\n  workflow_dispatch:\n" +
      'permissions:\n  contents: read\nconcurrency:\n  group: h\n' +
      'jobs:\n  x:\n    timeout-minutes: 5\n' },
    { file: 'mystery.yml', text: 'name: M\non:\n  workflow_dispatch:\n' },
    { file: 'mega-crawl.yml', text: 'name: C\non:\n  workflow_dispatch:\n' },
  ];
  const about = { 'daily-digest.yml': {}, 'harvest-leads-autointegrate.yml': {},
    'mystery.yml': {}, 'mega-crawl.yml': {} };
  const audit = A.auditWorkflows(files, about);
  assert.equal(audit.total, 4);
  assert.ok(audit.gaps.some((g) => g.file === 'daily-digest.yml' &&
    g.kind === 'core-weekend-gap'));
  assert.ok(!audit.gaps.some((g) => g.file === 'harvest-leads-autointegrate.yml'));
  assert.ok(audit.gaps.some((g) => g.file === 'mystery.yml' &&
    g.kind === 'dispatch-only-undocumented'));
  assert.ok(!audit.gaps.some((g) => g.file === 'mega-crawl.yml' &&
    g.kind === 'dispatch-only-undocumented'));
  assert.match(A.renderReport(audit, '2026-12-16'), /#557 is never closed/);
});

test('relance: never #557, never J+1, user reply blocks, cap applies', () => {
  const now = '2026-12-16T12:00:00Z';
  const issues = [
    { number: 557, state: 'open', lastCommentAt: '2026-12-01T00:00:00Z',
      lastCommentBy: 'github-actions[bot]' },
    { number: 767, state: 'open', title: 'ZG-106Z',
      lastCommentAt: '2026-12-15T12:00:00Z', lastCommentBy: 'dlnraja' },
    { number: 632, state: 'open', title: 'battery',
      lastCommentAt: '2026-12-01T00:00:00Z', lastCommentBy: 'dlnraja' },
    { number: 683, state: 'open', title: 'x',
      lastCommentAt: '2026-12-01T00:00:00Z', lastCommentBy: 'dlnraja',
      lastUserCommentAt: '2026-12-10T00:00:00Z' },
    { number: 559, state: 'closed', lastCommentAt: '2026-12-01T00:00:00Z',
      lastCommentBy: 'dlnraja' },
  ];
  const out = H.relanceCandidates(issues, { now });
  assert.deepEqual(out.map((o) => o.number), [632]);
  assert.match(out[0].draft, /Test build/);
});

test('test publish: exact Test match only, failure never confirms', () => {
  assert.equal(H.testPublishStatus('9.0.1712',
    [{ version: '9.0.1712', channel: 'test', state: 'published' }]).confirmed,
    true);
  assert.equal(H.testPublishStatus('9.0.1713',
    [{ version: '9.0.1712', channel: 'test', state: 'published' }]).confirmed,
    false);
  assert.equal(H.testPublishStatus('9.0.1712',
    [{ version: '9.0.1712', channel: 'test', state: 'failed' }]).confirmed,
    false);
  assert.equal(H.testPublishStatus('9.0.1712',
    [{ version: '9.0.1712', channel: 'live', state: 'published' }]).confirmed,
    false);
});

test('harvest email plan: digest notifications only, dry-run default, cap', () => {
  const msgs = [
    { id: '1', from: 'notifications@github.com',
      subject: 'Re: [dlnraja/com.tuya.zigbee] Forum harvest leads (auto, read-only) (#557)' },
    { id: '2', from: 'notifications@github.com',
      subject: 'Re: [dlnraja/com.tuya.zigbee] Daily digest (#557)' },
    { id: '3', from: 'someone@example.com',
      subject: 'Forum harvest leads (auto, read-only)' },
  ];
  const plan = H.harvestEmailPlan(msgs);
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.trashIds, ['1']);
  const capped = H.harvestEmailPlan(
    Array.from({ length: 60 }, (_, i) => ({ id: String(i),
      from: 'notifications@github.com',
      subject: 'Forum harvest leads (auto, read-only)' })));
  assert.equal(capped.trashIds.length, 50);
  assert.equal(capped.capped, true);
});

test('security audit: write-all, unpinned, interpolation, echo secret flagged', () => {
  const bad = 'name: B\non:\n  pull_request_target:\n' +
    'permissions: write-all\njobs:\n  x:\n    runs-on: ubuntu-latest\n' +
    '    steps:\n      - uses: actions/checkout@v5\n' +
    '      - run: |\n          echo "${{ github.event.issue.title }}"\n' +
    '          echo "${{ secrets.GH_PAT }}"\n';
  const audit = A.auditWorkflows([{ file: 'bad.yml', text: bad }], null);
  const kinds = audit.gaps.map((g) => g.kind);
  for (const k of ['security-write-all', 'security-pull-request-target',
    'security-unpinned-action', 'security-run-interpolation',
    'confidentiality-echo-secret', 'security-no-timeout',
    'security-no-concurrency']) assert.ok(kinds.includes(k), k);
  const good = 'name: G\non:\n  schedule:\n' +
    "    - cron: '17 8 * * *'\npermissions:\n  contents: read\n" +
    'concurrency:\n  group: g\njobs:\n  x:\n    timeout-minutes: 5\n' +
    '    steps:\n      - uses: actions/checkout@' +
    'fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0\n';
  const ok = A.auditWorkflows(
    [{ file: 'harvest-leads-autointegrate.yml', text: good }],
    { 'harvest-leads-autointegrate.yml': {} });
  assert.deepEqual(ok.gaps, []);
});

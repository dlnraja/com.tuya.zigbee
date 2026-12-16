'use strict';
/**
 * P3623 - autonomy coverage audit (token-free, deterministic, no network).
 *
 * Dylan, 2026-12-16: "Automatisé tout concernant homey via les workflows
 * github action gratuit". This script is the daily proof layer: it reads
 * .github/workflows/*.yml + .github/workflow-about.json from the checkout
 * and reports, per workflow, triggers, schedules, weekend coverage and
 * secret usage, plus the gaps that still need a human/agent layer.
 * It never writes, never posts, never closes anything (issue #557 intact).
 */
const fs = require('fs');
const path = require('path');

// Core treatment workflows that must run every day, weekends included.
// A core workflow whose schedules never fire on Sat/Sun is a gap.
const CORE_DAILY = [
  'forum-poll.yml',
  'harvest-leads-autointegrate.yml',
  'crash-triage.yml',
  'crash-watch.yml',
  'daily-digest.yml',
  'bot-data-fold.yml',
  'gmail-diagnostics.yml',
  'fetch-diags.yml',
];

// Schedule intentionally off (documented in each file's about header):
// covered by another workflow, or manual by design. Not gaps.
const SCHEDULE_OFF_OK = new Set([
  'build-error-diag.yml', 'knowledge-graph-sync.yml', 'mega-crawl.yml',
  'monthly-tuya-intelligence.yml', 'offline-crash-analyzer.yml',
  'smart-update.yml', 'temporal-monitor.yml', 'monthly-community-sync.yml',
  'monthly-device-enrichment.yml', 'monthly-enrichment.yml',
  'draft-to-test.yml', 'publish.yml', 'verified-publish-and-diagnostics.yml',
  'delete-own-upstream-comments.yml', 'delete-johan-comments.yml',
]);

function parseWorkflow(text) {
  const name = (text.match(/^name:\s*(.+)$/m) || [])[1] || '';
  const triggers = new Set();
  for (const k of ['schedule', 'workflow_dispatch', 'push', 'pull_request',
    'issues', 'issue_comment', 'workflow_run', 'workflow_call', 'release',
    'discussion', 'label', 'watch', 'delete', 'merge_group']) {
    if (new RegExp(`^\\s{2,4}${k}:`, 'm').test(text) ||
        new RegExp(`^on:.*\\b${k}\\b`, 'm').test(text)) triggers.add(k);
  }
  // Only real schedule entries, not cron strings in comments/headers.
  const crons = [...text.matchAll(/^\s*-\s*cron:\s*['"]([^'"]+)['"]/gm)]
    .map((m) => m[1]);
  const secrets = [...new Set(
    [...text.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort();
  // P3623 security/confidentiality checks (Dylan: securite, confidentialite,
  // CI/CD). Deterministic text checks, no network.
  const security = {
    permissionsDeclared: /^permissions:/m.test(text),
    writeAll: /\bwrite-all\b/.test(text),
    // Real trigger only: a mention in a comment is not a trigger.
    pullRequestTarget: /^\s{2,4}pull_request_target:/m.test(text),
    unpinnedActions: [...text.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)]
      .map((m) => m[1])
      .filter((u) => !u.startsWith('./') && !/@[0-9a-f]{40}$/.test(u)),
    untrustedInterpolation: [...text.matchAll(/run:\s*\|?\n((?:[ ]{6,}.*\n)+)/g)]
      .some((m) => /\$\{\{\s*github\.event\.(issue|comment|pull_request|discussion)\.(title|body)/
        .test(m[1])),
    echoSecret: /echo[^\n]*secrets\./.test(text),
    timeout: /timeout-minutes:/.test(text),
    concurrency: /^\s*concurrency:/m.test(text),
  };
  return { name: name.trim(), triggers: [...triggers].sort(), crons, secrets,
    security };
}

// Does a 5-field cron fire on Saturday (6) or Sunday (0/7)?
function firesWeekend(cron) {
  const p = cron.trim().split(/\s+/);
  if (p.length !== 5) return false;
  const dow = p[4];
  if (dow === '*') return true;
  const days = new Set();
  for (const part of dow.split(',')) {
    const range = part.match(/^(\d)-(\d)$/);
    if (range) {
      for (let d = +range[1]; d <= +range[2]; d++) days.add(d % 7);
    } else if (/^\d+$/.test(part)) days.add(+part % 7);
    else if (part.includes('/')) return true; // step forms: assume covered
  }
  return days.has(0) || days.has(6);
}

function auditWorkflows(files, about) {
  // files: [{file, text}] ; about: workflow-about.json object or null
  const rows = files
    .filter((f) => f.file.endsWith('.yml'))
    .map((f) => ({ file: f.file, ...parseWorkflow(f.text) }))
    .sort((a, b) => a.file.localeCompare(b.file));
  const gaps = [];
  for (const r of rows) {
    const scheduled = r.crons.length > 0;
    r.weekend = scheduled && r.crons.some(firesWeekend);
    if (CORE_DAILY.includes(r.file) && scheduled && !r.weekend) {
      gaps.push({ file: r.file, kind: 'core-weekend-gap',
        detail: 'core treatment workflow never fires Sat/Sun' });
    }
    if (CORE_DAILY.includes(r.file) && !scheduled &&
        !r.triggers.includes('workflow_run')) {
      gaps.push({ file: r.file, kind: 'core-no-schedule',
        detail: 'core treatment workflow has no schedule' });
    }
    if (!scheduled && r.triggers.length === 1 &&
        r.triggers[0] === 'workflow_dispatch' &&
        !SCHEDULE_OFF_OK.has(r.file)) {
      gaps.push({ file: r.file, kind: 'dispatch-only-undocumented',
        detail: 'manual-only and not in the documented schedule-off list' });
    }
    if (about && !about[r.file] && !r.triggers.includes('workflow_call')) {
      gaps.push({ file: r.file, kind: 'missing-about-entry',
        detail: 'no .github/workflow-about.json entry (P3069)' });
    }
    const s = r.security || {};
    if (!s.permissionsDeclared) gaps.push({ file: r.file,
      kind: 'security-no-permissions',
      detail: 'no explicit top-level permissions (least privilege)' });
    if (s.writeAll) gaps.push({ file: r.file, kind: 'security-write-all',
      detail: 'write-all permissions are forbidden' });
    if (s.pullRequestTarget) gaps.push({ file: r.file,
      kind: 'security-pull-request-target',
      detail: 'pull_request_target must never check out untrusted code' });
    if (s.unpinnedActions && s.unpinnedActions.length) gaps.push({
      file: r.file, kind: 'security-unpinned-action',
      detail: `actions not pinned by SHA: ${s.unpinnedActions.join(', ')}` });
    if (s.untrustedInterpolation) gaps.push({ file: r.file,
      kind: 'security-run-interpolation',
      detail: 'issue/comment title or body interpolated in run: (use env:)' });
    if (s.echoSecret) gaps.push({ file: r.file,
      kind: 'confidentiality-echo-secret',
      detail: 'a step echoes a secret value into logs' });
    if (!s.timeout) gaps.push({ file: r.file, kind: 'security-no-timeout',
      detail: 'no timeout-minutes on jobs' });
    if (!s.concurrency) gaps.push({ file: r.file,
      kind: 'security-no-concurrency',
      detail: 'no concurrency group (runs can collide)' });
  }
  const secretUse = {};
  for (const r of rows) for (const s of r.secrets) {
    secretUse[s] = (secretUse[s] || 0) + 1;
  }
  return {
    total: rows.length,
    scheduled: rows.filter((r) => r.crons.length).length,
    weekendScheduled: rows.filter((r) => r.weekend).length,
    dispatchOnly: rows.filter((r) => r.triggers.length === 1 &&
      r.triggers[0] === 'workflow_dispatch').map((r) => r.file),
    secretUse,
    gaps,
    rows,
  };
}

function renderReport(audit, dateIso) {
  const lines = [
    `# Autonomy coverage audit (P3623) — ${dateIso}`,
    '',
    `- Workflows: ${audit.total} (${audit.scheduled} scheduled, ` +
      `${audit.weekendScheduled} firing on weekends)`,
    `- Dispatch-only: ${audit.dispatchOnly.length}` +
      (audit.dispatchOnly.length ? ` (${audit.dispatchOnly.join(', ')})` : ''),
    `- Gaps: ${audit.gaps.length}`,
  ];
  for (const g of audit.gaps) lines.push(`  - ${g.file}: ${g.kind} — ${g.detail}`);
  lines.push('', 'Secrets referenced (existing repo secrets only; ' +
    'this audit creates none):');
  for (const [s, n] of Object.entries(audit.secretUse).sort()) {
    lines.push(`- ${s}: ${n} workflow(s)`);
  }
  lines.push('', 'Never automated by CI on purpose: public forum/GitHub ' +
    'replies (anti-flood queue, candidates only), closing issues, ' +
    'announcing a fix before master + published Test build, creating ' +
    'secrets/PATs. Issue #557 is never closed.');
  return lines.join('\n') + '\n';
}

function main(argv) {
  const root = argv[2] || '.';
  const wfDir = path.join(root, '.github', 'workflows');
  const files = fs.readdirSync(wfDir).map((file) => ({
    file, text: fs.readFileSync(path.join(wfDir, file), 'utf8'),
  }));
  let about = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(
      path.join(root, '.github', 'workflow-about.json'), 'utf8'));
    about = parsed.workflows || parsed;
  } catch { /* registry optional for the audit */ }
  const audit = auditWorkflows(files, about);
  const report = renderReport(audit, new Date().toISOString().slice(0, 10));
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ...audit, rows: undefined }, null, 2));
  } else console.log(report);
  return audit.gaps.some((g) => g.kind.startsWith('core-')) ? 1 : 0;
}

if (require.main === module) process.exit(main(process.argv));
module.exports = { parseWorkflow, firesWeekend, auditWorkflows, renderReport,
  CORE_DAILY, SCHEDULE_OFF_OK };

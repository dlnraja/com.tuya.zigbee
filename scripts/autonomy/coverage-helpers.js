'use strict';
/**
 * P3623 - issue relance candidates + Test-publish confirmation +
 * harvest-email cleanup plan. Token-free, deterministic, no network,
 * no posting: these functions only prepare decisions for the workflow
 * (artifact / tracking comment gated by BOT_PUBLIC) or the agent layer.
 * Public replies stay in the anti-flood queue; CI never posts them.
 * Issue #557 (daily digest) is never a relance candidate, never closed.
 */

// --- Relance candidates -------------------------------------------------
// issues: [{number, title, state, updatedAt, lastCommentAt, lastCommentBy,
//           lastUserCommentAt}] ; owner/bot logins count as "us".
function relanceCandidates(issues, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const minDays = opts.minDays ?? 7;      // never relaunch at J+1
  const cap = opts.cap ?? 5;              // bounded per run
  const us = new Set(opts.us || ['dlnraja', 'github-actions[bot]']);
  const out = [];
  for (const i of issues || []) {
    if (i.state !== 'open' || i.number === 557) continue;
    if (!i.lastCommentAt || !us.has(i.lastCommentBy)) continue;
    // A user reply after our last comment means the ball is ours, not theirs.
    if (i.lastUserCommentAt &&
        new Date(i.lastUserCommentAt) > new Date(i.lastCommentAt)) continue;
    const days = (now - new Date(i.lastCommentAt)) / 86400000;
    if (days < minDays) continue;
    out.push({
      number: i.number,
      title: i.title || '',
      waitingDays: Math.floor(days),
      draft: 'Hi, a fix for this is in the current Test build. ' +
        'Could you update and let us know if it works on your device? ' +
        'A fresh diagnostic report helps if it still fails. Thanks!',
    });
  }
  return out.sort((a, b) => b.waitingDays - a.waitingDays).slice(0, cap);
}

// --- Test publish confirmation ------------------------------------------
// masterVersion: app.json version on master. builds: Athom build history
// entries [{version, channel, state}] fetched by the workflow (public or
// existing HOMEY_PAT read). Confirm only on an exact Test-channel match:
// never announce a fix before master + published Test build.
function testPublishStatus(masterVersion, builds) {
  const list = Array.isArray(builds) ? builds : [];
  const test = list.filter((b) =>
    String(b.channel || '').toLowerCase().includes('test'));
  const match = test.find((b) => b.version === masterVersion &&
    !/fail|error|reject/i.test(String(b.state || '')));
  if (match) return { confirmed: true, version: masterVersion,
    detail: `Test build ${masterVersion} published on Athom` };
  const latest = test[0] ? test[0].version : null;
  return { confirmed: false, version: masterVersion, latestTest: latest,
    detail: latest
      ? `master ${masterVersion} not yet in Test (latest Test ${latest}); ` +
        'do not announce yet'
      : `no Test build visible for master ${masterVersion}; do not announce` };
}

// --- Harvest email cleanup plan ------------------------------------------
// messages: [{id, from, subject}] metadata only. Selects ONLY GitHub
// notification mail for the harvest digest. The workflow executes the
// trash step only when vars.HARVEST_EMAIL_CLEANUP=1 (default off, dry-run
// plan in the artifact otherwise); existing Gmail secrets only, no new
// secret is created by this layer.
function harvestEmailPlan(messages, opts = {}) {
  const cap = opts.cap ?? 50;
  const selected = (messages || []).filter((m) =>
    /notifications@github\.com/i.test(m.from || '') &&
    /Forum harvest leads \(auto, read-only\)/.test(m.subject || ''));
  return {
    dryRun: opts.execute !== true,
    matched: selected.length,
    trashIds: selected.slice(0, cap).map((m) => m.id),
    capped: selected.length > cap,
  };
}

module.exports = { relanceCandidates, testPublishStatus, harvestEmailPlan };

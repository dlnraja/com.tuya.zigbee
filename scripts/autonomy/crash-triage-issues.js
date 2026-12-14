#!/usr/bin/env node
'use strict';
// P3097: one tracking issue per crash signature in this repo; updates only when counts change; max 5 new/run.
// P3605: (1) dedup also against crash-triage issues CLOSED in the last 7 days (auto-bot-issue-triage closes
// bot issues the next day, so open-only dedup recreated the same signature daily); (2) the
// 'user-report: diag-log-unfetched' pseudo-signature is not a crash (a cited diag Log ID that could not be
// fetched; Athom has no API to fetch a diag by Log ID, see P3208): no issue is opened for it, it is only
// recorded in the ledger crash-triage-unfetched.json and the job step summary.
const fs = require('fs');
const { execFileSync } = require('child_process');

const gh = (a, input) => execFileSync('gh', a, { encoding: 'utf8', input });
const CLOSED_DEDUP_DAYS = 7;
const UNFETCHED_ID = 'a8994dc2f3';
const LEDGER = 'crash-triage-unfetched.json';

function body(c) {
  return [`Crash signature \`${c.id}\` (normalized, no user data):`, '', '```', c.signature, '```', '',
    `- Occurrences: ${c.count}, distinct installs: ${c.users}, impact: ${c.impact}`,
    `- Versions: ${c.versions.join(', ') || 'n/a'}; apps: ${c.apps.join(', ') || 'n/a'}`,
    `- Proposed fix: ${c.proposal}${c.safePattern ? ` (safe pattern \`${c.safePattern}\`, still gated by the full tests)` : ''}`].join('\n');
}
function isUnfetched(c) {
  return !!c && (c.symptom === 'diag-log-unfetched' || c.signature === 'user-report: diag-log-unfetched' || c.id === UNFETCHED_ID);
}
function matches(issue, c) {
  const title = `[crash] ${c.id}`;
  return String(issue.title || '').startsWith(title) || String(issue.body || '').includes(`Crash signature \`${c.id}\``);
}
function recentlyClosed(issue, now) {
  const t = Date.parse(issue.closedAt || '');
  return Number.isFinite(t) && now - t <= CLOSED_DEDUP_DAYS * 864e5;
}
// Pure planner: returns the actions to take, no I/O.
function plan(list, open, closed, now = Date.now()) {
  const actions = []; const ledger = [];
  let created = 0;
  for (const c of Array.isArray(list) ? list : []) {
    if (isUnfetched(c)) { ledger.push({ id: c.id, signature: c.signature, count: c.count, users: c.users, versions: c.versions || [], apps: c.apps || [] }); continue; }
    const b = body(c);
    const ex = (open || []).find((i) => matches(i, c));
    if (ex) { if (String(ex.body || '').trim() !== b.trim()) actions.push({ type: 'edit', number: ex.number, body: b }); continue; }
    const rc = (closed || []).find((i) => matches(i, c) && recentlyClosed(i, now));
    if (rc) { actions.push({ type: 'skip-closed', number: rc.number, id: c.id }); continue; }
    if (created < 5) { actions.push({ type: 'create', title: `[crash] ${c.id} (${c.safePattern || 'review'})`, body: b }); created++; }
  }
  return { actions, ledger, created };
}
function recordLedger(ledger, now = new Date()) {
  if (!ledger.length) return;
  const entry = { at: now.toISOString(), note: 'diag Log ID cited but not fetched: not a crash, no issue opened (P3605)', signatures: ledger };
  let prev = [];
  try { prev = JSON.parse(fs.readFileSync(LEDGER, 'utf8')); if (!Array.isArray(prev)) prev = []; } catch { /* none */ }
  fs.writeFileSync(LEDGER, JSON.stringify([...prev, entry].slice(-60), null, 2) + '\n');
  const line = `P3605: ${ledger.map((l) => `\`${l.id}\` ${l.signature} x${l.count}`).join(', ')} recorded in ${LEDGER} (not a crash, no issue opened)`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`); } catch { /* summary unavailable */ } }
}
function main() {
  if (!fs.existsSync('crash-triage.json')) return;
  const list = JSON.parse(fs.readFileSync('crash-triage.json', 'utf8'));
  const open = JSON.parse(gh(['issue', 'list', '--state', 'open', '--label', 'crash-triage', '--limit', '200', '--json', 'number,title,body']));
  let closed = [];
  try { closed = JSON.parse(gh(['issue', 'list', '--state', 'closed', '--label', 'crash-triage', '--limit', '300', '--json', 'number,title,body,closedAt'])); } catch (e) { console.log(`closed-issue list unavailable, open-only dedup: ${String(e.message).slice(0, 80)}`); }
  const p = plan(list, open, closed);
  if (p.actions.some((a) => a.type === 'create')) { try { gh(['label', 'create', 'crash-triage', '--color', 'B60205', '--description', 'P3097 crash signature']); } catch { /* exists */ } }
  for (const a of p.actions) {
    if (a.type === 'edit') gh(['issue', 'edit', String(a.number), '--body-file', '-'], a.body);
    else if (a.type === 'create') gh(['issue', 'create', '--title', a.title, '--label', 'crash-triage', '--body-file', '-'], a.body);
  }
  recordLedger(p.ledger);
  console.log(`signatures ${list.length}, new issues ${p.created}, skipped (closed < ${CLOSED_DEDUP_DAYS} d) ${p.actions.filter((a) => a.type === 'skip-closed').length}, unfetched (no issue) ${p.ledger.length}`);
}
if (require.main === module) main();
module.exports = { body, plan, isUnfetched, matches, recentlyClosed, CLOSED_DEDUP_DAYS, UNFETCHED_ID };

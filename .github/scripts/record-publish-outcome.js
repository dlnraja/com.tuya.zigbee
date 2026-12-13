#!/usr/bin/env node
'use strict';
// P3584 (13/12/2026 Paris): record every Athom-confirmed Test build in docs/knowledge/athom-publish-outcomes.jsonl.
// WHY: the ledger only got rows from transient-publish-retry.js, which runs on the NON-Test path of the final gate
// and appends after the bot commit step (the row was never committed), so successful master publishes were only
// recorded by the external mail routine; it stopped after 9.0.1677 (#3755, 07/12) and 9.0.1678-1697 went missing.
// version-writeback.sh already reads the Athom build list (confirmed state "test"): it now feeds it here and commits
// the row (idempotent on app_id + version), also when the branch version needs no write-back.
// Usage: node record-publish-outcome.js <branch> <appId> <version>   (stdin: homey-build-status.js JSON lines)
// Exit 0 = row appended, 3 = already recorded / nothing to record. Never throws (logging never blocks a publish).
const fs = require('fs');
const path = require('path');

const APP_KEY = { master: 'master', 'stable-v5': 'stable', 'bastien-home': 'bastien' };
const LEDGER = path.join('docs', 'knowledge', 'athom-publish-outcomes.jsonl');

function parseRows(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    try { const r = JSON.parse(l); if (r && typeof r === 'object' && r.version) out.push(r); } catch (_e) { /* not a row */ }
  }
  return out;
}

function alreadyRecorded(ledgerText, appId, version) {
  return String(ledgerText || '').split('\n').some((l) => {
    try { const r = JSON.parse(l); return r && r.app_id === appId && String(r.version) === String(version); } catch (_e) { return false; }
  });
}

function buildRow({ branch, appId, version, rows, env, now }) {
  const b = rows.find((r) => String(r.version) === String(version) && String(r.state).toLowerCase() === 'test');
  if (!b) return null;
  const sha = String((env && env.GITHUB_SHA) || '').slice(0, 10);
  const id = Number(b.id);
  return {
    at: b.at || now,
    app: APP_KEY[branch] || branch,
    app_id: appId,
    version: String(version),
    build: b.id !== null && b.id !== undefined && Number.isFinite(id) ? id : null,
    state: 'test',
    kind: 'ok',
    run: (env && env.GITHUB_RUN_ID) || null,
    source_sha: sha || null,
    note: 'Recorded by version-writeback.sh (P3584) from the Athom build list (state test). Live untouched; no retry.',
  };
}

function record({ root, branch, appId, version, statusText, env, now }) {
  const file = path.join(root, LEDGER);
  const ledger = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!version || alreadyRecorded(ledger, appId, version)) return { appended: false, reason: 'already recorded or no version' };
  const row = buildRow({ branch, appId, version, rows: parseRows(statusText), env, now });
  if (!row) return { appended: false, reason: 'no Athom build in state test for ' + version };
  const sep = ledger && !ledger.endsWith('\n') ? '\n' : '';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, sep + JSON.stringify(row) + '\n');
  return { appended: true, row };
}

module.exports = { parseRows, alreadyRecorded, buildRow, record, APP_KEY, LEDGER };

if (require.main === module) {
  try {
    const [branch, appId, version] = process.argv.slice(2);
    const statusText = fs.readFileSync(0, 'utf8');
    const r = record({ root: process.cwd(), branch, appId, version, statusText, env: process.env, now: new Date().toISOString() });
    console.log('[P3584 ledger] ' + (r.appended ? 'recorded ' + JSON.stringify(r.row) : 'skip: ' + r.reason));
    process.exit(r.appended ? 0 : 3);
  } catch (e) {
    console.log('[P3584 ledger] skip: ' + e.message);
    process.exit(3);
  }
}

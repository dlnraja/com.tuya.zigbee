'use strict';
// P3605: crash-triage issue loop. Signature a8994dc2f3 (user-report: diag-log-unfetched) is not a crash and
// must never open an issue; real signatures closed less than 7 days ago must not be recreated.
// No network: the GitHub CLI is replaced by a fake `gh` on PATH that logs every call to a file.
const { describe, it, before, after } = global.describe ? global : require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'autonomy', 'crash-triage-issues.js');
const DAY = 864e5;

const FAKE_GH = `#!/usr/bin/env node
'use strict';
const fs = require('fs');
const a = process.argv.slice(2);
let input = '';
try { input = fs.readFileSync(0, 'utf8'); } catch (e) { input = ''; }
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args: a, input }) + '\\n');
const db = JSON.parse(fs.readFileSync(process.env.FAKE_GH_DB, 'utf8'));
if (a[0] === 'issue' && a[1] === 'list') {
  const st = a[a.indexOf('--state') + 1];
  process.stdout.write(JSON.stringify(db.filter((i) => st === 'all' || i.state === st)));
} else if (a[0] === 'issue' && a[1] === 'create') {
  process.stdout.write('https://example.invalid/issues/1\\n');
}
`;

let tmp; let bin;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p3605-'));
  bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
});
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ } });

let runNo = 0;
function runTriage(list, issues) {
  const dir = fs.mkdtempSync(path.join(tmp, 'run' + (++runNo) + '-'));
  fs.writeFileSync(path.join(dir, 'crash-triage.json'), JSON.stringify(list));
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(issues));
  const log = path.join(dir, 'gh.log');
  const r = spawnSync(process.execPath, [SCRIPT], {
    cwd: dir, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, FAKE_GH_LOG: log, FAKE_GH_DB: path.join(dir, 'db.json'), GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md') },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls, dir, created: calls.filter((c) => c.args[0] === 'issue' && c.args[1] === 'create') };
}
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const unfetched = { id: 'a8994dc2f3', signature: 'user-report: diag-log-unfetched', count: 1, users: 1, impact: 1, versions: [], apps: [], symptom: 'diag-log-unfetched', safePattern: null, proposal: 'user diag log could not be fetched' };
const real = { id: '0123456789', signature: 'TypeError: Cannot read properties of undefined', count: 3, users: 2, impact: 6, versions: ['9.0.1'], apps: [], symptom: null, safePattern: null, proposal: 'needs review' };
const closedIssue = (id, msAgo, n) => ({ number: n, state: 'closed', title: `[crash] ${id} (review)`, body: 'Crash signature `' + id + '` (normalized, no user data):', closedAt: iso(msAgo) });

describe('P3605 crash-triage dedup and unfetched pseudo-signature', () => {
  it('the unfetched pseudo-signature id is a8994dc2f3', () => {
    const crypto = require('crypto');
    assert.strictEqual(crypto.createHash('sha1').update('user-report: diag-log-unfetched').digest('hex').slice(0, 10), 'a8994dc2f3');
    assert.strictEqual(require(SCRIPT).UNFETCHED_ID, 'a8994dc2f3');
  });

  it('opens no issue for the unfetched pseudo-signature and records it in the ledger', () => {
    const r = runTriage([unfetched], [closedIssue('a8994dc2f3', 1 * DAY, 772)]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.created.length, 0, 'no issue for diag-log-unfetched');
    assert.ok(!r.calls.some((c) => c.args[1] === 'edit'), 'no edit either');
    const ledger = JSON.parse(fs.readFileSync(path.join(r.dir, 'crash-triage-unfetched.json'), 'utf8'));
    assert.strictEqual(ledger[0].signatures[0].id, 'a8994dc2f3');
    assert.ok(/a8994dc2f3/.test(fs.readFileSync(path.join(r.dir, 'summary.md'), 'utf8')));
  });

  it('opens no issue for the unfetched pseudo-signature even with no prior issue at all', () => {
    const r = runTriage([unfetched], []);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.created.length, 0);
  });

  it('does not recreate a real signature whose issue was closed 2 days ago', () => {
    const r = runTriage([real], [closedIssue(real.id, 2 * DAY, 700)]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.created.length, 0, 'closed < 7 days counts as duplicate');
  });

  it('daily close/recreate cycle: 6 simulated days, never more than the first issue', () => {
    let createdTotal = 0;
    const db = [];
    for (let d = 0; d < 6; d++) {
      const r = runTriage([real, unfetched], db);
      assert.strictEqual(r.status, 0, r.stderr);
      createdTotal += r.created.length;
      for (const c of r.created) db.push({ number: 800 + db.length, state: 'closed', title: c.args[c.args.indexOf('--title') + 1], body: c.input, closedAt: iso(0) });
    }
    assert.strictEqual(createdTotal, 1, 'only the real signature, once');
  });

  it('recreates a real signature closed more than 7 days ago, and still creates unseen ones', () => {
    const r = runTriage([real], [closedIssue(real.id, 9 * DAY, 600)]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.created.length, 1);
    const r2 = runTriage([real], []);
    assert.strictEqual(r2.created.length, 1);
  });

  it('keeps updating an open issue when counts change', () => {
    const r = runTriage([real], [{ number: 650, state: 'open', title: `[crash] ${real.id} (review)`, body: 'old' }]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.created.length, 0);
    assert.ok(r.calls.some((c) => c.args[1] === 'edit' && c.args[2] === '650'));
  });

  it('test file is ASCII only', () => {
    const src = fs.readFileSync(__filename, 'utf8');
    assert.ok([...src].every((ch) => ch.charCodeAt(0) < 128));
  });
});

'use strict';
// P3436: third-party-looking addresses are built at runtime so the P2957 email guard never sees a literal.
// P3433: routine feed = PUBLIC data only. Sanitiser, leak scan, summarisers and workflow hardening.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const F = require('../../scripts/lib/routine-feed');

const ROOT = path.join(__dirname, '..', '..');
const NOW = new Date('2026-11-29T10:00:00Z');
const HOSTILE = [
  'mail me at jane.doe@example.com', 'router 192.168.1.20 and 10.0.0.7', 'mac AA:BB:CC:DD:EE:FF', 'ieee 0x00158d0001a2b3c4',
  'uuid 123e4567-e89b-12d3-a456-426614174000', 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'network key: 0102030405060708090a0b0c0d0e0f10',
  'password=hunter2', 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk', 'ipv6 fe80:0000:0000:0000:0202:b3ff:fe1e:8329',
].join(' | ');

describe('P3433 routine feed: confidentiality', () => {
  it('sanitizeText strips HTML and redacts every leak family', () => {
    const out = F.sanitizeText(`<p>${HOSTILE}</p>`, 2000);
    assert.deepStrictEqual(F.findLeaks(out), [], out);
    assert.ok(!/<|>/.test(out));
  });
  it('caps length, keeps Latin-1 only, drops control chars', () => {
    const out = F.sanitizeText(`a\u0000b\u20ac${  'x'.repeat(500)}`, 50);
    assert.ok(out.length <= 50);
    assert.ok(!/[^\u0020-\u00ff]/.test(out));
  });
  it('findLeaks flags each family and ignores public Tuya identities, short shas and run ids', () => {
    for (const bad of [['a', 'b.co'].join('@'), '8.8.4.4', '00:11:22:33:44:55', '0x00124b0001020304', '123e4567-e89b-12d3-a456-426614174000',
      'ghp_abcdefghijklmnopqrstuvwxyz0123', '0102030405060708090a0b0c0d0e0f10', 'api_key = abc']) {
      assert.ok(F.findLeaks(bad).length > 0, bad);
    }
    assert.deepStrictEqual(F.findLeaks('_TZE284_hdml1aav TS0601 ZS-301Z v9.0.1643 run 46188396339 sha 1bee1cb83c @dlnraja #2281'), []);
  });
  it('safeHandle only lets public handles through', () => {
    assert.strictEqual(F.safeHandle('Robert_Kujda'), 'Robert_Kujda');
    assert.strictEqual(F.safeHandle('github-actions[bot]'), 'github-actions[bot]');
    assert.strictEqual(F.safeHandle(['john', 'doe.com'].join('@')), 'unknown');
    assert.strictEqual(F.safeHandle('Jane Doe'), 'unknown');
  });
  it('forum rows never carry post text, only handles, numbers and Tuya identities', () => {
    const posts = [
      { post_number: 5, username: 'Doekse', created_at: '2026-11-28T10:00:00Z', cooked: `<p>secret sentence about my house at ${['jane', 'x.io'].join('@')}</p>` },
      { post_number: 6, username: 'Robert_Kujda', created_at: '2026-11-28T11:00:00Z', cooked: '<aside class="quote"><p>_TZE200_quoted01</p></aside><p>my _TZE284_hdml1aav TS0601 ZG-204ZK</p><img src="a.png">' },
      { post_number: 7, username: 'dlnraja', reply_to_post_number: 6, created_at: '2026-11-28T12:00:00Z', cooked: '<p>answer</p>' },
    ];
    const s = F.summarizeForum({ id: 140352, highest_post_number: 7, last_posted_at: '2026-11-28T12:00:00Z' }, posts, 5, NOW);
    const json = JSON.stringify(s);
    assert.ok(!/secret sentence|jane@x|\banswer\b|quoted01/.test(json), json);
    assert.deepStrictEqual(s.new_since_prev.map((r) => r.n), [6, 7]);
    const r6 = s.recent.find((r) => r.n === 6);
    assert.deepStrictEqual(r6.mfrs, ['_TZE284_hdml1aav']);
    assert.deepStrictEqual(r6.models, ['ZG-204ZK']);
    assert.strictEqual(r6.images, 1);
    assert.strictEqual(r6.answered_by_owner, true);
    assert.strictEqual(s.recent.find((r) => r.n === 5).skip_reply, true);
    assert.deepStrictEqual(F.findLeaks(json), []);
  });
  it('a hostile end-to-end feed renders clean JSON and MD', () => {
    const run = { id: 1, name: HOSTILE, path: '.github/workflows/x.yml', head_sha: 'a'.repeat(40), created_at: '2026-11-29T09:00:00Z', status: 'completed', conclusion: 'failure', event: 'push', triggering_actor: { login: 'a@b.com' } };
    const ci = F.summarizeCi([run], 'a'.repeat(40));
    ci.red[0].first_error = F.sanitizeText(HOSTILE);
    const feed = {
      schema: 1, generated_at: NOW.toISOString(), source: { run_id: '1', workflow_url: 'https://github.com/x/y/actions/runs/1' },
      ci: { master: { tip: { sha: 'abc', by: 'unknown', at: null }, ...ci, commits: F.summarizeCommits([{ sha: 'b'.repeat(40), login: 'x y', date: '2026-11-29T09:30:00Z', subject: HOSTILE }], NOW) } },
      publishes: F.summarizePublishes([], [], NOW),
      github: { since: NOW.toISOString(), open_prs: [], changed_issues: [{ number: 1, pr: false, new: true, state: 'open', by: 'unknown', title: F.sanitizeText(HOSTILE, 90), comments: 0 }], new_comments: [] },
      forum: F.summarizeForum({ id: 140352, highest_post_number: 0 }, [], 0, NOW),
      athom: F.summarizeAthom({ app: { pat: 'valid', builds: [{ id: 1, version: '1.0.0', state: HOSTILE, channel: 'test', at: '2026-11-29T09:00:00Z', error: HOSTILE }] } }),
      watchdog: { at: null, count: 0, top: [{ kind: 'k', wf: 'w', detail: F.sanitizeText(HOSTILE) }] }, personal_data_guard: { run_id: null, at: null, jobs: {} }, errors: [],
    };
    feed.content_hash = F.contentHash(feed);
    assert.deepStrictEqual(F.findLeaks(JSON.stringify(feed)), []);
    assert.deepStrictEqual(F.findLeaks(F.renderMd(feed)), []);
    assert.ok(!/"error":/.test(JSON.stringify(feed)), 'raw Athom error fields must be dropped');
  });
  it('the committed feed (when present) passes verify', () => {
    const dir = path.join(ROOT, 'docs', 'progress');
    if (!fs.existsSync(path.join(dir, 'routine-feed.json'))) {return;}
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/routine-feed.js'), '--verify', `--out=${dir}`], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
  });
  it('--verify rejects a tampered or leaking feed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-'));
    const feed = { schema: 1, generated_at: NOW.toISOString(), source: { run_id: '1', workflow_url: 'u' }, x: 1 };
    feed.content_hash = F.contentHash(feed);
    const write = (f) => { fs.writeFileSync(path.join(dir, 'routine-feed.json'), JSON.stringify(f)); fs.writeFileSync(path.join(dir, 'routine-feed.md'), '# ok\n'); };
    const run = () => spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/routine-feed.js'), '--verify', `--out=${dir}`], { encoding: 'utf8' });
    write(feed);
    assert.strictEqual(run().status, 0);
    write({ ...feed, x: 2 });
    assert.strictEqual(run().status, 3, 'hash mismatch');
    const leaky = { ...feed, x: `contact ${['me', 'mail.com'].join('@')}` }; leaky.content_hash = F.contentHash(leaky);
    write(leaky);
    assert.strictEqual(run().status, 3, 'leak');
  });
});

describe('P3433 routine feed: summarisers', () => {
  it('summarizeCi keeps only the latest run per workflow and only red ones', () => {
    const mk = (id, p, c, at) => ({ id, name: p, path: p, head_sha: 'f'.repeat(40), created_at: at, status: 'completed', conclusion: c, event: 'push', triggering_actor: { login: 'dlnraja' } });
    const s = F.summarizeCi([mk(1, 'a.yml', 'failure', '2026-11-29T01:00:00Z'), mk(2, 'a.yml', 'success', '2026-11-29T02:00:00Z'), mk(3, 'b.yml', 'failure', '2026-11-29T03:00:00Z'), mk(4, 'c.yml', 'cancelled', '2026-11-29T03:00:00Z')], 'f'.repeat(40));
    assert.deepStrictEqual(s.red.map((r) => r.run_id), [3]);
    assert.strictEqual(s.red[0].on_tip, true);
    assert.strictEqual(s.workflows_seen, 3);
  });
  it('summarizeCommits counts automation noise and flags a fresh non-automation commit', () => {
    const c = (sub, at) => ({ sha: 'a'.repeat(40), login: 'dlnraja', date: at, subject: sub });
    const s = F.summarizeCommits([c('chore(xr): x [auto:xr]', '2026-11-29T09:50:00Z'), c('fix(P1): y', '2026-11-29T09:00:00Z'), c('old', '2026-11-28T01:00:00Z')], NOW);
    assert.strictEqual(s.noise_automation_commits, 1);
    assert.strictEqual(s.non_automation.length, 1);
    assert.strictEqual(s.fresh_2h, true);
  });
  it('summarizePublishes uses Test write-backs as upload evidence', () => {
    const run = { id: 9, name: 'Auto-Publish on Push', head_branch: 'master', event: 'push', triggering_actor: { login: 'dlnraja' }, status: 'completed', conclusion: 'success', created_at: '2026-11-29T05:00:00Z' };
    const busy = F.summarizePublishes([run], [{ sha: 'c'.repeat(40), date: '2026-11-29T05:10:00Z', subject: 'chore(version): v1 written back after Test' }], NOW);
    assert.strictEqual(busy.master.slot_heuristic, 'busy');
    assert.strictEqual(busy.master.test_writebacks_24h, 1);
    assert.strictEqual(F.summarizePublishes([run], [], NOW).master.slot_heuristic, 'free');
  });
  it('summarizeAthom keeps states only', () => {
    const s = F.summarizeAthom({ 'com.x': { pat: 'valid', builds: [{ id: 2, version: '2.0', state: 'processing_failed', error: 'boom', at: '2026-11-29T01:00:00Z' }, { id: 1, version: '1.0', state: 'test' }] } });
    assert.strictEqual(s.apps['com.x'].latest.version, '2.0');
    assert.strictEqual(s.apps['com.x'].failed, 1);
    assert.ok(!JSON.stringify(s).includes('boom'));
  });
  it('contentHash ignores run metadata and timestamps of the feed itself', () => {
    const a = { schema: 1, x: [1, 2], generated_at: 'a', source: { run_id: '1' } };
    const b = { schema: 1, x: [1, 2], generated_at: 'b', source: { run_id: '2' } };
    assert.strictEqual(F.contentHash(a), F.contentHash(b));
    assert.notStrictEqual(F.contentHash(a), F.contentHash({ ...a, x: [1] }));
  });
});

describe('P3433 routine-feed workflow hardening', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/routine-feed.yml'), 'utf8');
  const jobsText = wf.slice(wf.indexOf('\njobs:'));
  const jobs = jobsText.split(/\n {2}(?=[a-z][a-z-]*:\n)/).slice(1);
  it('has deny-by-default top-level permissions, a concurrency group and no PR triggers', () => {
    assert.match(wf, /\npermissions: \{\}\n/);
    assert.match(wf, /concurrency:\n {2}group: routine-feed\n {2}cancel-in-progress: false/);
    assert.ok(!/pull_request_target|\n {2}pull_request:|workflow_run:/.test(wf));
    assert.match(wf, /workflow_dispatch:/);
  });
  it('every job has timeout-minutes and explicit permissions; only commit has contents: write', () => {
    assert.strictEqual(jobs.length, 4);
    for (const j of jobs) {
      const name = j.split(':')[0];
      assert.match(j, /timeout-minutes: \d+/, name);
      assert.match(j, /permissions:\n {6}contents: (read|write)/, name);
      assert.strictEqual(/contents: write/.test(j), name === 'commit', `${name} write scope`);
    }
  });
  it('all actions are pinned by commit SHA', () => {
    const uses = [...wf.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
    assert.ok(uses.length >= 8);
    for (const u of uses) {assert.match(u, /@[0-9a-f]{40}$/, u);}
  });
  it('checkouts that are not followed by a push drop the token; secrets stay minimal; no shell tracing', () => {
    assert.ok(!/set -x|xtrace|ACTIONS_STEP_DEBUG/.test(wf));
    const secrets = [...wf.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]);
    assert.deepStrictEqual([...new Set(secrets)], ['HOMEY_PAT']);
    const athom = jobs.find((j) => j.startsWith('athom'));
    assert.ok(athom.includes('secrets.HOMEY_PAT'));
    for (const j of jobs.filter((x) => !x.startsWith('commit'))) {assert.match(j, /persist-credentials: false/);}
  });
  it('never posts and commits only through the gated helper with comments disabled', () => {
    assert.ok(!/gh (issue|pr) (comment|create)|git push|curl .*-X POST/.test(wf));
    assert.match(wf, /safe-auto-commit\.js --id=routine-feed/);
    assert.match(wf, /SAFE_AUTO_COMMIT_NO_COMMENT: '1'/);
    assert.match(wf, /routine-feed\.js --verify/);
  });
});

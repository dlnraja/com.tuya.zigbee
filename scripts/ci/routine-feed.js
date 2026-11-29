#!/usr/bin/env node
'use strict';
/**
 * scripts/ci/routine-feed.js (P3433) - AI-free collector for docs/progress/routine-feed.{json,md}.
 *
 * Replaces the deterministic part of the scheduled Grok routines (CI status, publish runs, new PRs / issues /
 * comments, forum topic 140352 new posts, Athom build states) with one compact, PUBLIC-data-only summary.
 *   node scripts/ci/routine-feed.js [--branch-dir=.] [--out=docs/progress] [--athom=<athom.json>] [--dry]
 * Reads: GitHub REST via `gh api` (GITHUB_TOKEN, read scopes), public Discourse JSON, data/status/workflow-watchdog.json.
 * Never reads mail, diagnostics, the notebook or any secret. Fail closed: if the final text still matches a leak
 * pattern the feed is NOT written (exit 3). Writes nothing when the content hash is unchanged.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const F = require('../lib/routine-feed');

const ROOT = path.resolve(__dirname, '..', '..');
const REPO = process.env.GITHUB_REPOSITORY || 'dlnraja/com.tuya.zigbee';
const BRANCHES = ['master', 'stable-v5', 'bastien-home'];
const PUBLISH_WORKFLOWS = ['auto-publish-on-push.yml', 'auto-fix-and-publish.yml', 'bastien-publish.yml', 'publish-stable.yml'];
const FORUM_TOPIC = 140352;
const MAX_RED_LOGS = 4;

const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const DRY = argv.includes('--dry');
const OUT_DIR = path.resolve(ROOT, opt('out', 'docs/progress'));

function gh(p, { text = false } = {}) {
  const out = execFileSync('gh', ['api', '-H', 'Accept: application/vnd.github+json', p], { encoding: 'utf8', maxBuffer: 32 << 20, timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
  return text ? out : JSON.parse(out || 'null');
}
/** Bounded retry (3 tries, 2 s then 4 s), never throws: returns { ok, value, error }. */
async function tryGh(p, opts) {
  let last;
  for (let i = 0; i < 3; i++) {
    try { return { ok: true, value: gh(p, opts) }; } catch (e) {
      last = String(e.stderr || e.message || e).split('\n')[0];
      if (/HTTP 4(?:04|22|01|03)/.test(last) && !/rate limit/i.test(last)) {break;}
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
  return { ok: false, error: F.sanitizeText(last, 120) };
}

function loadJson(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } }

async function firstError(runId) {
  const jobs = await tryGh(`/repos/${REPO}/actions/runs/${runId}/jobs?filter=latest&per_page=30`);
  if (!jobs.ok) {return {};}
  const bad = (jobs.value.jobs || []).find((j) => j.conclusion === 'failure');
  if (!bad) {return {};}
  const step = (bad.steps || []).find((s) => s.conclusion === 'failure');
  const res = { failed_job: F.sanitizeText(bad.name, 60), failed_step: step ? F.sanitizeText(step.name, 60) : null };
  const log = await tryGh(`/repos/${REPO}/actions/jobs/${bad.id}/logs`, { text: true });
  if (log.ok) {
    const line = String(log.value).split('\n').map((l) => l.replace(/^\S+Z\s+/, '')).find((l) => /##\[error\]/.test(l));
    if (line) {res.first_error = F.sanitizeText(line.replace(/^.*##\[error\]/, ''), 160);}
  }
  return res;
}

async function forum(prevMax, now, errors) {
  const getJson = require('../progress/lib/sweep-forum').getJson;
  const topic = await getJson(`/t/${FORUM_TOPIC}.json`);
  if (!topic || topic.error || topic.rateLimited || !topic.post_stream) { errors.push(`forum: ${topic && (topic.status || 'error')}`); return null; }
  const stream = (topic.post_stream.stream || []).map(Number).sort((a, b) => a - b);
  const ids = stream.slice(-24);
  const posts = [];
  for (let i = 0; i < ids.length; i += 20) {
    const r = await getJson(`/t/${FORUM_TOPIC}/posts.json?${ids.slice(i, i + 20).map((id) => `post_ids[]=${id}`).join('&')}`);
    if (!r || r.error || r.rateLimited || !r.post_stream) { errors.push(`forum posts: ${r && (r.status || 'error')}`); break; }
    posts.push(...r.post_stream.posts || []);
    await new Promise((res) => setTimeout(res, 700));
  }
  return F.summarizeForum({ id: FORUM_TOPIC, highest_post_number: topic.highest_post_number, last_posted_at: topic.last_posted_at }, posts, prevMax, now);
}

async function collect(prev, now) {
  const errors = [];
  const sinceIso = prev && prev.generated_at ? prev.generated_at : new Date(now.getTime() - 24 * 3600e3).toISOString();
  const feed = { schema: 1, ci: {}, errors };
  let redLogs = 0;
  for (const b of BRANCHES) {
    const commits = await tryGh(`/repos/${REPO}/commits?sha=${b}&per_page=50`);
    const list = commits.ok ? commits.value.map((c) => ({ sha: c.sha, login: c.author && c.author.login, date: c.commit.committer.date, subject: c.commit.message })) : [];
    if (!commits.ok) {errors.push(`commits ${b}: ${commits.error}`);}
    const tip = list[0] || {};
    const runs = await tryGh(`/repos/${REPO}/actions/runs?branch=${encodeURIComponent(b)}&per_page=100&exclude_pull_requests=true`);
    if (!runs.ok) {errors.push(`runs ${b}: ${runs.error}`);}
    const ci = F.summarizeCi(runs.ok ? runs.value.workflow_runs : [], tip.sha);
    for (const r of ci.red.slice(0, 6)) { if (redLogs < MAX_RED_LOGS) { redLogs++; Object.assign(r, await firstError(r.run_id)); } }
    feed.ci[b] = { tip: { sha: String(tip.sha || '').slice(0, 10), by: F.safeHandle(tip.login), at: tip.date ? new Date(tip.date).toISOString() : null, subject: F.sanitizeText(String(tip.subject || '').split('\n')[0], 100) },
      ...ci, commits: F.summarizeCommits(list, now, 6) };
  }
  // Publish runs + Test write-back evidence (master commits of the last 48 h)
  const pubRuns = [];
  for (const w of PUBLISH_WORKFLOWS) {
    const r = await tryGh(`/repos/${REPO}/actions/workflows/${w}/runs?per_page=30`);
    if (r.ok) {pubRuns.push(...r.value.workflow_runs);} else {errors.push(`publish ${w}: ${r.error}`);}
  }
  const since48 = new Date(now.getTime() - 48 * 3600e3).toISOString();
  const wbc = await tryGh(`/repos/${REPO}/commits?sha=master&since=${since48}&per_page=100`);
  const writebacks = wbc.ok ? wbc.value.filter((c) => /written back after Test/.test(c.commit.message)).map((c) => ({ sha: c.sha, date: c.commit.committer.date, subject: c.commit.message.split('\n')[0] })) : [];
  feed.publishes = F.summarizePublishes(pubRuns, writebacks, now);
  // GitHub: open PRs, issues changed, new comments (metadata and identities only, never body text)
  const prs = await tryGh(`/repos/${REPO}/pulls?state=open&per_page=30`);
  const iss = await tryGh(`/repos/${REPO}/issues?state=all&since=${sinceIso}&per_page=40&sort=updated&direction=desc`);
  const com = await tryGh(`/repos/${REPO}/issues/comments?since=${sinceIso}&per_page=50&sort=created&direction=desc`);
  for (const [n, r] of [['pulls', prs], ['issues', iss], ['comments', com]]) {if (!r.ok) {errors.push(`${n}: ${r.error}`);}}
  feed.github = {
    since: sinceIso,
    open_prs: prs.ok ? prs.value.map((p) => ({ number: p.number, by: F.safeHandle(p.user && p.user.login), draft: !!p.draft, base: F.sanitizeText(p.base && p.base.ref, 30), updated_at: p.updated_at })) : [],
    changed_issues: iss.ok ? iss.value.filter((i) => i.number !== 557).slice(0, 25).map((i) => ({ number: i.number, pr: !!i.pull_request, new: new Date(i.created_at) >= new Date(sinceIso), state: i.state, by: F.safeHandle(i.user && i.user.login), title: F.sanitizeText(i.title, 90), comments: i.comments })) : [],
    new_comments: com.ok ? com.value.filter((c) => !/\[bot\]$/.test(c.user && c.user.login || '')).slice(0, 25).map((c) => {
      const id = F.extractIdentities(c.body);
      return { number: Number(String(c.issue_url).split('/').pop()), by: F.safeHandle(c.user && c.user.login), own: /^dlnraja$/i.test(c.user && c.user.login || ''), at: new Date(c.created_at).toISOString(), mfrs: id.mfrs, pids: id.pids };
    }) : [],
  };
  feed.forum = await forum(prev && prev.forum ? prev.forum.highest_post : 0, now, errors) || (prev && prev.forum) || { topic: FORUM_TOPIC, highest_post: 0, last_posted_at: null, prev_highest: 0, new_since_prev: [], recent: [], checked_before: null };
  // Athom build states (artifact produced by the separate `athom` job: states/versions only)
  const ap = opt('athom', '');
  const ath = ap ? loadJson(path.resolve(ap), null) : null;
  feed.athom = ath && ath.apps ? ath : { available: false, reason: ap ? 'no athom artifact' : 'not requested', apps: {} };
  // Existing watchdog snapshot (committed by automation-loop) instead of re-deriving it
  const wd = loadJson(path.join(ROOT, 'data/status/workflow-watchdog.json'), {});
  feed.watchdog = { at: wd.at || null, count: (wd.findings || []).length,
    top: (wd.findings || []).slice(0, 6).map((f) => ({ kind: F.sanitizeText(f.kind, 30), wf: F.sanitizeText(String(f.wf || '').replace('.github/workflows/', ''), 40), detail: F.sanitizeText(f.detail, 120) })) };
  // Personal-data guard = autonomy-watchdog jobs (3 branches, daily)
  feed.personal_data_guard = { run_id: null, at: null, jobs: {} };
  const aw = await tryGh(`/repos/${REPO}/actions/workflows/autonomy-watchdog.yml/runs?per_page=1&status=completed`);
  if (aw.ok && aw.value.workflow_runs[0]) {
    const run = aw.value.workflow_runs[0];
    const jobs = await tryGh(`/repos/${REPO}/actions/runs/${run.id}/jobs?per_page=30`);
    feed.personal_data_guard = { run_id: run.id, at: new Date(run.created_at).toISOString(), jobs: {} };
    for (const j of jobs.ok ? jobs.value.jobs : []) { const m = /Personal-data guard \((.+)\)/.exec(j.name); if (m) {feed.personal_data_guard.jobs[F.sanitizeText(m[1], 20)] = j.conclusion || j.status;} }
  }
  return feed;
}

function summarizeAthomDir(dir, outFile) {
  const byApp = {};
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const m = /^homey-build-status-(.+)\.json$/.exec(f);
    if (m) {byApp[m[1]] = loadJson(path.join(dir, f), {});}
  }
  const sum = F.summarizeAthom(byApp);
  const text = `${JSON.stringify(sum, null, 1)  }\n`;
  const leaks = F.findLeaks(text);
  if (leaks.length) { console.error(`routine-feed athom: LEAK PATTERNS (${leaks.join(', ')}) - dropped`); process.exitCode = 3; return; }
  fs.writeFileSync(outFile, text);
  console.log(`routine-feed athom: ${Object.keys(sum.apps).length} app(s) summarised`);
}

/** Integrity + confidentiality check of already generated files (used by the commit job). */
function verify(dir) {
  const jsonText = fs.readFileSync(path.join(dir, 'routine-feed.json'), 'utf8');
  const mdText = fs.readFileSync(path.join(dir, 'routine-feed.md'), 'utf8');
  const feed = JSON.parse(jsonText);
  const problems = [];
  if (feed.schema !== 1) {problems.push('schema');}
  if (!feed.generated_at || !feed.source || !feed.source.workflow_url) {problems.push('traceability fields missing');}
  if (F.contentHash(feed) !== feed.content_hash) {problems.push('content hash mismatch');}
  const leaks = [...new Set([...F.findLeaks(jsonText), ...F.findLeaks(mdText)])];
  if (leaks.length) {problems.push(`leak patterns: ${leaks.join(', ')}`);}
  // eslint-disable-next-line no-control-regex
  if (/[^\u0000-\u00ff]/.test(jsonText + mdText)) {problems.push('chars above U+00FF');}
  if (problems.length) { console.error(`routine-feed verify FAILED: ${problems.join('; ')}`); process.exitCode = 3; return; }
  console.log(`routine-feed verify OK (${feed.content_hash}, source ${feed.source.workflow_url})`);
}

async function main() {
  if (argv.includes('--verify')) {return verify(OUT_DIR);}
  if (opt('summarize-athom', '')) {return summarizeAthomDir(path.resolve(opt('summarize-athom', '')), path.resolve(opt('athom-out', 'athom-summary.json')));}
  const now = new Date();
  const jsonPath = path.join(OUT_DIR, 'routine-feed.json');
  const mdPath = path.join(OUT_DIR, 'routine-feed.md');
  const prev = loadJson(jsonPath, null);
  const feed = await collect(prev, now);
  const runId = process.env.GITHUB_RUN_ID || '';
  feed.generated_at = now.toISOString();
  feed.source = { run_id: runId || null, run_attempt: process.env.GITHUB_RUN_ATTEMPT || null, workflow: 'routine-feed.yml', workflow_sha: String(process.env.GITHUB_SHA || '').slice(0, 10) || null,
    workflow_url: runId ? `https://github.com/${REPO}/actions/runs/${runId}` : 'local', event: process.env.GITHUB_EVENT_NAME || 'local', endpoints: ['github rest (actions, commits, pulls, issues)', 'community.homey.app public JSON', 'athom build list (states only)'] };
  feed.content_hash = F.contentHash(feed);
  if (prev && prev.content_hash === feed.content_hash) { console.log(`routine-feed: unchanged (${feed.content_hash}), nothing written`); return; }
  const jsonText = `${JSON.stringify(feed, null, 1)  }\n`;
  const mdText = F.renderMd(feed);
  const leaks = [...new Set([...F.findLeaks(jsonText), ...F.findLeaks(mdText)])];
  if (leaks.length) { console.error(`routine-feed: LEAK PATTERNS (${leaks.join(', ')}) - nothing written`); process.exitCode = 3; return; }
  if (DRY) { console.log(mdText); return; }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(jsonPath, jsonText);
  fs.writeFileSync(mdPath, mdText);
  console.log(`routine-feed: written ${feed.content_hash} (${jsonText.length} B json, ${mdText.length} B md, ${feed.errors.length} gaps)`);
  if (process.env.GITHUB_OUTPUT) {fs.appendFileSync(process.env.GITHUB_OUTPUT, 'changed=true\n');}
}

if (require.main === module) {main().catch((e) => { console.error('routine-feed error:', F.sanitizeText(e.message, 200)); process.exitCode = 1; });}
module.exports = { collect };

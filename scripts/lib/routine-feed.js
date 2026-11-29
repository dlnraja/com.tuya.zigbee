'use strict';
/**
 * scripts/lib/routine-feed.js (P3433) - pure, AI-free, network-free helpers for the routine feed.
 *
 * The feed is a compact summary of PUBLIC facts (GitHub CI/PR/issue metadata, public forum handles,
 * Athom build states) that the scheduled Grok routines read instead of collecting them again.
 * The repo is public, so this module is the confidentiality gate:
 *   - sanitizeText(): strips HTML, redacts e-mail / IP / MAC / IEEE / UUID / token-like strings, caps length;
 *   - findLeaks(): the fail-closed scan run on the final JSON + MD before anything is written;
 *   - no post text, mail content, diagnostic content, Homey ids or notebook data ever enters the feed.
 * Only Tuya identities (mfr / product id) are extracted from forum posts, never the text itself.
 */
const crypto = require('crypto');

const MAX_TEXT = 160;

// Leak patterns. Order matters for redaction (specific before generic).
const LEAK = {
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  ipv4: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/,
  ipv6: /\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/i,
  mac: /\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/i,
  ieee: /\b(?:0x)?(?:00158d|a4c138|04cf8c|54ef44|5ce50c|b0ce18|d0cf5e|e0798d|00124b|f0d1b8|8c8caa|ec1bbd|842e14)[0-9a-f]{10}\b/i,
  ieee64: /\b(?:0x)?[0-9a-f]{16}\b/i,
  uuid: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  token: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|AKIA[0-9A-Z]{16})\b/,
  longsecret: /\b(?=[A-Za-z0-9+/_=-]*\d)(?=[A-Za-z0-9+/_=-]*[A-Za-z])[A-Za-z0-9+/_=-]{40,}\b/,
  zigbeekey: /\b(?:0x)?[0-9a-f]{32}\b/i,
  secretword: /\b(?:network[ _-]?key|password|passwd|secret|api[_-]?key|bearer)\s*[:=]\s*\S+/i,
};

/** Redact every leak pattern; returns the redacted string. */
function redact(s) {
  let t = String(s);
  const order = ['token', 'secretword', 'email', 'uuid', 'zigbeekey', 'ipv6', 'ipv4', 'mac', 'ieee', 'ieee64', 'longsecret'];
  for (const k of order) {
    const re = new RegExp(LEAK[k].source, LEAK[k].flags.includes('i') ? 'gi' : 'g');
    t = t.replace(re, `[${k}]`);
  }
  return t;
}

/** HTML/ANSI/control stripped, whitespace collapsed, leaks redacted, length capped, Latin-1 only. */
function sanitizeText(s, max = MAX_TEXT) {
  let t = String(s == null ? '' : s)
    .replace(/<aside class="quote[\s\S]*?<\/aside>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/[^\u0020-\u00ff]/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
  t = redact(t);
  return t.length > max ? `${t.slice(0, max - 1)}~` : t;
}

/** A public handle (GitHub login / forum username): letters, digits, . _ - and [bot]; else "unknown". */
function safeHandle(s) {
  const t = String(s == null ? '' : s).trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}(?:\[bot\])?$/.test(t) && !LEAK.email.test(t) ? t : 'unknown';
}

/** Names of the leak families found in `text` (empty array = clean). */
function findLeaks(text) {
  const t = String(text);
  const hits = [];
  for (const [k, re] of Object.entries(LEAK)) { if (re.test(t)) {hits.push(k);} }
  return hits;
}

const MFR_RE = /(?:^|[^A-Za-z0-9])(_T[A-Z0-9]{2,5}_[A-Za-z0-9]{8}|_TYZB0[12]_[A-Za-z0-9]{8}|TUYATEC-[A-Za-z0-9]{8})(?![A-Za-z0-9])/g;
const PID_RE = /(?:^|[^A-Za-z0-9])(TS[0-9]{3,4}[A-Z]?)(?![A-Za-z0-9])/g;
const MODEL_RE = /(?:^|[^A-Za-z0-9])((?:ZG|ZY|ZS|ZB|PJ|SNZB)-[0-9A-Za-z]{2,8})(?![A-Za-z0-9])/g;

function uniq(a, n) { const m = new Map(); for (const x of a) { const k = x.toLowerCase(); if (!m.has(k)) {m.set(k, x);} } return [...m.values()].slice(0, n); }

/** Tuya identities (mfr / pid / model) found in free text; the text itself is never kept. */
function extractIdentities(text) {
  const t = String(text || '');
  // eslint-disable-next-line no-cond-assign
  const grab = (re, up) => { const o = []; let m; re.lastIndex = 0; while (m = re.exec(t)) {o.push(up ? m[1].toUpperCase() : m[1]);} return o; };
  return { mfrs: uniq(grab(MFR_RE), 8), pids: uniq(grab(PID_RE, true), 6), models: uniq(grab(MODEL_RE, true), 4) };
}

const NOISE_RE = /\[auto:|^chore\((?:xr|ledger|version|automation)\)/;
const RED = new Set(['failure', 'timed_out', 'startup_failure']);
const ISO = (d) => { const t = new Date(d); return Number.isNaN(t.getTime()) ? null : t.toISOString(); };
const hoursAgo = (h, now) => new Date(now.getTime() - h * 3600e3);

/** Per branch: latest run per workflow (newest first), red ones kept; in-progress counted. */
function summarizeCi(runs, tipSha) {
  const latest = new Map();
  for (const r of runs || []) {
    const k = r.path || r.name;
    const cur = latest.get(k);
    if (!cur || new Date(r.created_at) > new Date(cur.created_at)) {latest.set(k, r);}
  }
  const all = [...latest.values()];
  const red = all.filter((r) => r.status === 'completed' && RED.has(r.conclusion))
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map((r) => ({
      workflow: sanitizeText(r.name, 60), run_id: r.id, sha: String(r.head_sha || '').slice(0, 10),
      on_tip: !!tipSha && r.head_sha === tipSha, created_at: ISO(r.created_at), event: sanitizeText(r.event, 24),
      actor: safeHandle(r.triggering_actor && r.triggering_actor.login),
    }));
  return { workflows_seen: all.length, in_progress: all.filter((r) => r.status !== 'completed').length, red };
}

/** Commits -> compact rows; automation commits are only counted. `list` = [{sha, login, date, subject}] */
function summarizeCommits(list, now, windowH = 6) {
  const since = hoursAgo(windowH, now);
  const within = (list || []).filter((c) => new Date(c.date) >= since);
  const rows = []; let noise = 0;
  for (const c of within) {
    if (NOISE_RE.test(c.subject || '')) { noise++; continue; }
    rows.push({ sha: String(c.sha).slice(0, 10), by: safeHandle(c.login), at: ISO(c.date), subject: sanitizeText(String(c.subject).split('\n')[0], 110) });
  }
  const fresh2h = rows.some((r) => new Date(r.at) >= hoursAgo(2, now));
  return { window_h: windowH, noise_automation_commits: noise, non_automation: rows.slice(0, 8), fresh_2h: fresh2h };
}

/** Publish runs of the last 48 h + master slot heuristic + Test write-back evidence. */
function summarizePublishes(runs, writebacks, now) {
  const since48 = hoursAgo(48, now); const since24 = hoursAgo(24, now);
  const rows = (runs || []).filter((r) => new Date(r.created_at) >= since48)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map((r) => ({
      run_id: r.id, workflow: sanitizeText(r.name, 40), branch: sanitizeText(r.head_branch, 30), event: sanitizeText(r.event, 20),
      by: safeHandle(r.triggering_actor && r.triggering_actor.login), status: r.status, conclusion: r.conclusion || null, at: ISO(r.created_at),
    }));
  const master = rows.filter((r) => r.branch === 'master');
  const m24 = master.filter((r) => new Date(r.at) >= since24);
  const push24 = m24.filter((r) => r.workflow === 'Auto-Publish on Push');
  const running = master.filter((r) => r.status !== 'completed' && r.workflow === 'Auto-Publish on Push').length;
  const wb = (writebacks || []).filter((w) => new Date(w.date) >= since48)
    .map((w) => ({ sha: String(w.sha).slice(0, 10), at: ISO(w.date), subject: sanitizeText(w.subject, 80) }));
  const wb24 = wb.filter((w) => new Date(w.at) >= since24).length;
  return {
    runs_48h: rows.slice(0, 24),
    master: { auto_publish_runs_24h: push24.length, auto_publish_success_24h: push24.filter((r) => r.conclusion === 'success').length,
      other_master_publish_runs_24h: m24.length - push24.length, in_progress: running, test_writebacks_24h: wb24, test_writebacks_48h: wb.slice(0, 6),
      note: 'a Test write-back commit is the evidence of an Athom upload; run success alone is not',
      slot_heuristic: wb24 === 0 && running === 0 ? 'free' : 'busy' },
  };
}

/** Forum posts (Discourse JSON rows) -> compact rows. Never keeps text. */
function summarizeForum(topic, posts, prevMax, now) {
  const rows = (posts || []).map((p) => {
    const text = String(p.cooked || '').replace(/<aside class="quote[\s\S]*?<\/aside>/g, ' ').replace(/<[^>]*>/g, ' ');
    const id = extractIdentities(text);
    const images = (String(p.cooked || '').match(/<img [^>]*>/g) || []).filter((t) => !/class="emoji|avatar/.test(t)).length;
    const author = safeHandle(p.username);
    return {
      n: Number(p.post_number), by: author, at: ISO(p.created_at), reply_to: p.reply_to_post_number || null,
      mfrs: id.mfrs, pids: id.pids, models: id.models, images,
      own: /^dlnraja$/i.test(author), skip_reply: /^(doekse|drenso)$/i.test(author),
    };
  }).sort((a, b) => a.n - b.n);
  const answered = new Set(rows.filter((r) => r.own && r.reply_to).map((r) => r.reply_to));
  for (const r of rows) {r.answered_by_owner = answered.has(r.n);}
  return {
    topic: Number(topic.id), highest_post: Number(topic.highest_post_number) || (rows.length ? rows[rows.length - 1].n : 0),
    last_posted_at: topic.last_posted_at ? ISO(topic.last_posted_at) : null, prev_highest: Number(prevMax) || 0,
    new_since_prev: rows.filter((r) => r.n > (Number(prevMax) || 0)).slice(-20),
    recent: rows.slice(-8),
    checked_before: ISO(now),
  };
}

/** Athom build rows (state/version/channel only, error text dropped) per app. */
function summarizeAthom(byApp) {
  const apps = {};
  for (const [app, d] of Object.entries(byApp || {})) {
    const rows = ((d && d.builds) || []).map((b) => ({ id: Number(b.id) || 0, version: sanitizeText(b.version, 20), state: sanitizeText(b.state, 24), channel: b.channel ? sanitizeText(b.channel, 12) : null, at: b.at ? ISO(b.at) : null }));
    rows.sort((a, b) => b.id - a.id);
    apps[sanitizeText(app, 50)] = { latest: rows[0] || null, failed: rows.filter((r) => /fail|error|revoked/i.test(r.state)).length, listed: rows.length, pat: sanitizeText(d && d.pat, 12) };
  }
  return { available: Object.keys(apps).length > 0, reason: Object.keys(apps).length ? 'ok' : 'no build files', apps };
}

const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;

/** Hash of the content that matters (run/trace metadata and timestamps of the feed itself excluded). */
function contentHash(feed) {
  const { generated_at, source, content_hash, ...rest } = feed; // eslint-disable-line no-unused-vars
  return crypto.createHash('sha256').update(JSON.stringify(sortKeys(rest))).digest('hex').slice(0, 12);
}

function renderMd(f) {
  const L = [];
  L.push(`# Routine feed (generated ${f.generated_at}, run ${f.source.run_id || 'local'}, hash ${f.content_hash})`);
  L.push(`Public data only. Read this first; collect nothing the feed already holds. Source: ${  f.source.workflow_url}`);
  L.push('', '## CI (latest run per workflow; red only)');
  for (const [b, v] of Object.entries(f.ci)) {
    L.push(`- ${b}: tip ${v.tip.sha} by ${v.tip.by} at ${v.tip.at}; in progress ${v.in_progress}; red ${v.red.length}; fresh non-automation commit <2h: ${v.commits.fresh_2h ? 'YES' : 'no'}`);
    for (const r of v.red.slice(0, 6)) {L.push(`  - RED ${r.workflow} run ${r.run_id} @${r.sha}${r.on_tip ? ' (tip)' : ''}${r.first_error ? `: ${  r.first_error}` : ''}`);}
    for (const c of v.commits.non_automation.slice(0, 4)) {L.push(`  - commit ${c.sha} ${c.by} ${c.at}: ${c.subject}`);}
  }
  const m = f.publishes.master;
  L.push('', `## Publish: master Auto-Publish runs 24h ${m.auto_publish_runs_24h} (success ${m.auto_publish_success_24h}, other publish runs ${m.other_master_publish_runs_24h}), Test write-backs 24h ${m.test_writebacks_24h}, in progress ${m.in_progress}, slot ${m.slot_heuristic}`);
  for (const r of f.publishes.runs_48h.slice(0, 10)) {L.push(`- ${r.at} ${r.workflow} ${r.branch} ${r.event} by ${r.by}: ${r.conclusion || r.status} (run ${r.run_id})`);}
  for (const w of m.test_writebacks_48h) {L.push(`- Test write-back ${w.sha} ${w.at}: ${w.subject}`);}
  L.push('', `## GitHub (since ${f.github.since})`);
  L.push(`- open PRs ${f.github.open_prs.length}: ${  f.github.open_prs.map((p) => `#${p.number} ${p.by}${p.draft ? ' draft' : ''}`).join(', ') || 'none'}`);
  for (const i of f.github.changed_issues.slice(0, 12)) {L.push(`- ${i.pr ? 'PR' : 'issue'} #${i.number} ${i.new ? 'NEW' : 'upd'} ${i.state} by ${i.by}: ${i.title}`);}
  for (const c of f.github.new_comments.slice(0, 12)) {L.push(`- comment on #${c.number} by ${c.by}${c.own ? ' (owner)' : ''} ${c.at}${c.mfrs.length || c.pids.length ? ` ids ${  [...c.mfrs, ...c.pids].join(' ')}` : ''}`);}
  const fo = f.forum;
  L.push('', `## Forum ${fo.topic}: highest #${fo.highest_post}, previous feed #${fo.prev_highest}, new ${fo.new_since_prev.length}; last 8 below (NEW = past the previous feed)`);
  for (const p of fo.recent) {L.push(`- #${p.n}${p.n > fo.prev_highest ? ' NEW' : ''} ${p.by} ${p.at}${p.skip_reply ? ' (never reply)' : ''}${p.mfrs.length || p.pids.length || p.models.length ? ` ids ${  [...p.mfrs, ...p.pids, ...p.models].join(' ')}` : ''}${p.images ? ` img${  p.images}` : ''}${p.answered_by_owner ? ' answered' : ''}`);}
  L.push('', '## Athom builds');
  if (!f.athom.available) {L.push(`- unavailable (${f.athom.reason})`);}
  else {for (const [a, v] of Object.entries(f.athom.apps)) {L.push(`- ${a}: latest ${v.latest ? `${v.latest.version} ${v.latest.state} ${v.latest.channel || ''}` : 'n/a'}; failed in list ${v.failed}`);}}
  L.push('', '## Automation watchdog', `- file written ${f.watchdog.at || 'n/a'}; findings ${f.watchdog.count}`);
  for (const w of f.watchdog.top) {L.push(`- ${w.kind} ${w.wf}: ${w.detail}`);}
  L.push(`- personal-data guard (autonomy-watchdog run ${f.personal_data_guard.run_id || 'n/a'} at ${f.personal_data_guard.at || 'n/a'}): ${Object.entries(f.personal_data_guard.jobs).map(([k, v]) => `${k}=${v}`).join(', ') || 'n/a'}`);
  if (f.errors.length) {L.push('', '## Collection gaps', ...f.errors.map((e) => `- ${e}`));}
  return `${L.join('\n')  }\n`;
}

module.exports = { sanitizeText, safeHandle, redact, findLeaks, extractIdentities, summarizeCi, summarizeCommits, summarizePublishes, summarizeAthom, summarizeForum, contentHash, renderMd, sortKeys, NOISE_RE, LEAK };

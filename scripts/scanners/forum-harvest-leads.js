#!/usr/bin/env node
'use strict';
/**
 * P3474 — weekday forum harvest (leads only). Extends Forum Poll, never posts.
 *
 * Public Discourse JSON by default. When DISCOURSE_USER_API_KEY and
 * DISCOURSE_USER_API_CLIENT_ID are both set, also GET /new.json and /unread.json
 * with User-Api-Key / User-Api-Client-Id (read scope). On 401/403, fall back
 * silently to public JSON. GET only. Never echo, log or commit the key.
 *
 * Inputs: topics 140352 + 161681, latest in Apps (7), Questions & Help (8),
 * SHS (122), plus search.json for tuya, zigbee, _TZ, TS0601, TS0, HOBEIAN, moes.
 * State: docs/knowledge/forum-harvest-state.json (last post id per topic).
 * Output: docs/knowledge/forum-leads.jsonl (dedup topic+post+couple).
 * Optional rolling comment on issue #557. Never auto-adds couples to drivers.
 *
 *   node scripts/scanners/forum-harvest-leads.js [--budget=60] [--delay=800]
 *        [--jitter=0] [--dry] [--no-ocr] [--no-github] [--root=.]
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const os = require('os');
const { spawnSync } = require('child_process');

const { extractForumSignals } = require('../../tools/ci/forum-signal-extract');
const digest = require('../lib/source-digest');

const HOST = 'community.homey.app';
const UA = 'com.tuya.zigbee-forum-harvest/1 (read-only; GET only; dlnraja)';
const MAIN_TOPICS = [140352, 161681];
const CATEGORIES = [
  { id: 7, name: 'apps' },
  { id: 8, name: 'questions-help' },
  { id: 122, name: 'shs' },
];
const SEARCHES = ['tuya', 'zigbee', '_TZ', 'TS0601', 'TS0', 'HOBEIAN', 'moes'];
const ISSUE = 557;
const MARKER = '<!-- forum-harvest-leads -->';
const MFR_RE = /\b(_TZ[A-Z0-9]{3,4}_[a-z0-9]{8})\b/gi;
const PID_RE = /\b(TS\d{4}[A-Z]?)\b/g;
const MODEL_RE = /\b(ZG-?\d{3,4}[A-Z]{0,3}|ZS-?\d{3,4}[A-Z]{0,3})\b/gi;
const IEEE_RE = /\b(?:[0-9a-f]{2}[:\-]){7}[0-9a-f]{2}\b/gi;
const IEEE0X_RE = /\b0x[0-9a-f]{16}\b/gi;
const EMAIL_RE = /\b[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}\b/gi;
const IP_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IAS_RE = /\biasCIEAddress\b\s*[:=]\s*["']?[^"' \n]+/gi;
const NWK_RE = /\b(?:zigbee\s+)?(?:network|nwk|trust\s*center)\s*key\b[^\n]{0,80}/gi;
const IMG_RE = /<img[^>]+src="(https?:\/\/[^"]+)"/gi;
const UPLOAD_OK = /https?:\/\/(?:community\.homey\.app|sea[0-9]*\.discourse-cdn\.com|cdn-internal\.discourse\.org)\//i;
const MAX_IMG = 12;
const MAX_IMG_BYTES = 1500000;

function argvOpt(k, d) {
  const a = process.argv.find((x) => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : d;
}
function hasFlag(k) { return process.argv.includes(`--${k}`); }

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function maskEnv(name) {
  const v = process.env[name];
  if (v && process.env.GITHUB_ACTIONS === 'true') {
    process.stdout.write(`::add-mask::${v}\n`);
  }
}

function authHeaders() {
  const key = process.env.DISCOURSE_USER_API_KEY || '';
  const client = process.env.DISCOURSE_USER_API_CLIENT_ID || '';
  if (key && client) {
    return { 'User-Api-Key': key, 'User-Api-Client-Id': client };
  }
  return {};
}

function stripSecrets(s) {
  return String(s || '')
    .replace(NWK_RE, '[network-key]')
    .replace(IAS_RE, 'iasCIEAddress:[redacted]')
    .replace(IEEE_RE, '[IEEE]')
    .replace(IEEE0X_RE, '[IEEE]')
    .replace(EMAIL_RE, '[email]')
    .replace(IP_RE, '[IP]');
}

function cleanText(cooked) {
  const raw = String(cooked || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return digest.redact(stripSecrets(raw)).replace(/\s+/g, ' ').trim();
}

function extractIdentities(text) {
  const src = stripSecrets(text || '');
  const mfrs = [...new Set(src.match(MFR_RE) || [])];
  const pids = [...new Set(src.match(PID_RE) || [])];
  const models = [...new Set((src.match(MODEL_RE) || []).map((m) => {
    const u = m.toUpperCase();
    return u.replace(/^(ZG|ZS)(\d)/, '$1-$2');
  }))];
  const sig = extractForumSignals(src);
  return { mfrs, pids, models, signals: sig };
}

/** Never invent cross-products when a post lists too many ids (forum-leads F1). */
function couplesFrom(idents) {
  const mfrs = idents.mfrs || [];
  const pids = idents.pids || [];
  const models = idents.models || [];
  if (mfrs.length * Math.max(pids.length, 1) > 16) { return []; }
  const out = [];
  if (mfrs.length && pids.length) {
    if (mfrs.length === 1 || pids.length === 1) {
      for (const m of mfrs) {
        for (const p of pids) { out.push({ mfr: m, pid: p, model: null }); }
      }
    } else {
      return [];
    }
  } else if (mfrs.length && !pids.length) {
    for (const m of mfrs) { out.push({ mfr: m, pid: null, model: models[0] || null }); }
  } else if (models.length && !mfrs.length) {
    for (const mo of models.slice(0, 3)) { out.push({ mfr: null, pid: null, model: mo }); }
  }
  return out;
}

function leadKey(topic, post, couple) {
  const m = (couple && (couple.mfr || '')) || '';
  const p = (couple && (couple.pid || couple.model || '')) || '';
  return `${topic}/${post}/${m}/${p}`;
}

function loadJson(p, fb) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; }
}

function loadComposeIndex(root) {
  const dir = path.join(root, 'drivers');
  const index = [];
  if (!fs.existsSync(dir)) { return index; }
  for (const name of fs.readdirSync(dir)) {
    const f = path.join(dir, name, 'driver.compose.json');
    if (!fs.existsSync(f)) { continue; }
    let d;
    try { d = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    const z = d.zigbee || {};
    const mfrs = z.manufacturerName || [];
    const pids = z.productId || [];
    index.push({
      driver: name,
      mfrs: new Set((Array.isArray(mfrs) ? mfrs : [mfrs]).map(String)),
      pids: new Set((Array.isArray(pids) ? pids : [pids]).map(String)),
      mfrsLc: new Set((Array.isArray(mfrs) ? mfrs : [mfrs]).map((s) => String(s).toLowerCase())),
      pidsLc: new Set((Array.isArray(pids) ? pids : [pids]).map((s) => String(s).toLowerCase())),
    });
  }
  return index;
}

function lookupMisattr(mfr, pid) {
  try {
    const reg = require('../../lib/pairing/UserMisattributionRegistry');
    if (typeof reg.lookup === 'function') { return reg.lookup(mfr, pid); }
  } catch { /* optional */ }
  return null;
}

function triage(couple, index) {
  if (!couple.mfr) {
    return { status: 'missing', drivers: [] };
  }
  const m = couple.mfr;
  const p = couple.pid;
  const hits = [];
  for (const d of index) {
    const hasM = d.mfrs.has(m) || d.mfrsLc.has(String(m).toLowerCase());
    if (!hasM) { continue; }
    if (p) {
      const hasP = d.pids.has(p) || d.pidsLc.has(String(p).toLowerCase());
      if (!hasP) { continue; }
    }
    hits.push(d.driver);
  }
  const mis = lookupMisattr(m, p);
  if (mis && hits.length) {
    return { status: 'misattribution', drivers: hits, registry: true };
  }
  if (hits.length === 0) { return { status: 'missing', drivers: [] }; }
  if (hits.length === 1) { return { status: 'covered-by-one-driver', drivers: hits }; }
  return { status: 'conflict', drivers: hits };
}

function makeClient(hooks) {
  const state = {
    requests: 0,
    budget: hooks.budget,
    delayMs: hooks.delayMs,
    useAuth: hooks.useAuth,
    lastStatuses: {},
    rateLimited: false,
    authMode: hooks.useAuth ? 'user-api' : 'public',
    authFailed: false,
  };

  async function getJson(urlPath, { allowAuth = true, label = urlPath } = {}) {
    if (state.rateLimited) { return { rateLimited: true, status: 429 }; }
    if (state.requests >= state.budget) { return { budgetExceeded: true, status: 0 }; }
    if (state.requests > 0 && state.delayMs) { await sleep(state.delayMs); }
    state.requests += 1;
    const headers = {
      Accept: 'application/json',
      'User-Agent': UA,
    };
    const tryAuth = allowAuth && state.useAuth && !state.authFailed;
    if (tryAuth) { Object.assign(headers, authHeaders()); }
    const result = await httpGet(urlPath, headers);
    state.lastStatuses[label] = result.status;
    if (result.status === 429) {
      state.rateLimited = true;
      return { rateLimited: true, status: 429 };
    }
    if (tryAuth && (result.status === 401 || result.status === 403)) {
      state.authFailed = true;
      state.authMode = 'public';
      // silent fallback: one public retry, counts as another request
      return getJson(urlPath, { allowAuth: false, label });
    }
    if (result.status >= 400) { return { error: true, status: result.status }; }
    try { return { status: result.status, json: JSON.parse(result.body) }; } catch {
      return { error: true, status: result.status, parse: true };
    }
  }

  return { state, getJson };
}

function httpGet(urlPath, headers) {
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: HOST,
      path: urlPath,
      method: 'GET',
      headers,
      timeout: 25000,
    };
    const req = https.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', (err) => resolve({ status: 0, body: '', error: String(err.message || err) }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '', error: 'timeout' }); });
    req.end();
  });
}

function collectTopicsFromList(json) {
  const topics = (json && (json.topic_list && json.topic_list.topics || json.topics)) || [];
  const out = [];
  for (const t of topics) {
    if (t && t.id) {
      out.push({
        id: Number(t.id),
        lastPostedAt: t.last_posted_at,
        postsCount: t.posts_count,
        title: t.title || t.fancy_title || '',
        highest: t.highest_post_number || t.posts_count,
      });
    }
  }
  return out;
}

function collectTopicsFromSearch(json) {
  const topics = collectTopicsFromList(json);
  const posts = json && json.posts || [];
  const byId = new Map(topics.map((t) => [t.id, t]));
  for (const p of posts) {
    const id = Number(p.topic_id);
    if (!id) { continue; }
    if (!byId.has(id)) {
      byId.set(id, { id, lastPostedAt: p.created_at, postsCount: null, title: '', highest: p.post_number });
    }
  }
  return [...byId.values()];
}

async function fetchNewPosts(getJson, tid, lastSeenId) {
  const topic = await getJson(`/t/${tid}.json`, { label: `t/${tid}` });
  if (!topic.json || !topic.json.post_stream) { return { posts: [], topic: null, truncated: false }; }
  const stream = (topic.json.post_stream.stream || []).map(Number);
  const pending = lastSeenId ? stream.filter((id) => id > Number(lastSeenId)) : stream.slice(-40);
  const slug = topic.json.slug;
  const title = topic.json.title;
  const posts = [];
  for (let i = 0; i < pending.length; i += 20) {
    const ids = pending.slice(i, i + 20);
    const qs = ids.map((id) => `post_ids[]=${id}`).join('&');
    const r = await getJson(`/t/${tid}/posts.json?${qs}`, { label: `t/${tid}/posts` });
    if (r.rateLimited || r.budgetExceeded) {
      return { posts, topic: { slug, title, highest: topic.json.highest_post_number }, truncated: true };
    }
    const batch = (r.json && r.json.post_stream && r.json.post_stream.posts) || (r.json && r.json.posts) || [];
    posts.push(...batch);
  }
  // also include posts already embedded in topic.json
  const embedded = (topic.json.post_stream.posts || []).filter((p) => pending.includes(Number(p.id)));
  const seen = new Set(posts.map((p) => p.id));
  for (const p of embedded) {
    if (!seen.has(p.id)) { posts.push(p); }
  }
  posts.sort((a, b) => (a.post_number || 0) - (b.post_number || 0));
  return { posts, topic: { slug, title, highest: topic.json.highest_post_number, stream }, truncated: false };
}

function imageUrls(cooked) {
  const out = [];
  const re = new RegExp(IMG_RE.source, 'gi');
  let m;
  while ((m = re.exec(String(cooked || ''))) !== null) {
    const url = m[1];
    if (/emoji|avatar|twemoji/i.test(url)) { continue; }
    if (UPLOAD_OK.test(url)) { out.push(url); }
  }
  return out;
}

function ocrImage(url, tmpDir) {
  const dest = path.join(tmpDir, `img-${crypto.randomBytes(8).toString('hex')}`);
  try {
    const dl = spawnSync('curl', ['-sS', '-L', '--max-time', '20', '--max-filesize', String(MAX_IMG_BYTES),
      '-A', UA, '-o', dest, url], { encoding: 'buffer', timeout: 25000 });
    if (dl.status !== 0 || !fs.existsSync(dest)) { return ''; }
    const st = fs.statSync(dest);
    if (st.size <= 32 || st.size > MAX_IMG_BYTES) { return ''; }
    const ocr = spawnSync('tesseract', [dest, 'stdout', '-l', 'eng+fra', '--psm', '6'], {
      encoding: 'utf8', timeout: 30000,
    });
    return ocr.status === 0 ? String(ocr.stdout || '') : '';
  } catch {
    return '';
  } finally {
    try { fs.unlinkSync(dest); } catch { /* ignore */ }
  }
}

function buildLead({ topicId, slug, title, post, couple, triageRes, symptoms, clusters, source }) {
  const pn = post.post_number;
  const url = `https://community.homey.app/t/${slug || 'topic'}/${topicId}/${pn}`;
  return {
    key: leadKey(topicId, pn, couple),
    topic: topicId,
    post: pn,
    url,
    author: String(post.username || '').slice(0, 40),
    mfr: couple.mfr || null,
    pid: couple.pid || null,
    model: couple.model || null,
    status: triageRes.status,
    drivers: triageRes.drivers || [],
    symptoms: (symptoms || []).slice(0, 8),
    clusters: (clusters || []).slice(0, 12),
    source,
    created_at: post.created_at || null,
    at: new Date().toISOString(),
  };
}

function appendJsonl(file, rows, existingKeys) {
  if (!rows.length) { return 0; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'a');
  let n = 0;
  try {
    for (const row of rows) {
      if (existingKeys.has(row.key)) { continue; }
      const line = JSON.stringify(row);
      // fail closed: never write IEEE/email/key material
      if (IEEE_RE.test(line) || EMAIL_RE.test(line) || /network-key|iasCIEAddress/i.test(line) && /[0-9a-f]{8}:[0-9a-f]{2}/i.test(line)) {
        continue;
      }
      digest.assertClean({ body: line, title: row.key });
      fs.writeSync(fd, line + '\n');
      existingKeys.add(row.key);
      n += 1;
    }
  } finally {
    fs.closeSync(fd);
  }
  return n;
}

function loadExistingKeys(file) {
  const keys = new Set();
  if (!fs.existsSync(file)) { return keys; }
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) { continue; }
    try {
      const o = JSON.parse(line);
      if (o.key) { keys.add(o.key); }
    } catch { /* skip */ }
  }
  return keys;
}

async function updateIssue557(leads, { token, repo, dry }) {
  if (dry || !token || !repo || !leads.length) { return { skipped: true }; }
  const body = formatIssueComment(leads);
  const api = `https://api.github.com/repos/${repo}/issues/${ISSUE}/comments`;
  const existing = await githubJson(`${api}?per_page=100`, token, 'GET');
  const comments = Array.isArray(existing.json) ? existing.json : [];
  const mine = comments.find((c) => String(c.body || '').startsWith(MARKER) || String(c.body || '').includes(MARKER));
  const payload = JSON.stringify({ body });
  if (mine && mine.id) {
    const r = await githubJson(issueCommentUrl(repo, mine.id), token, 'PATCH', payload);
    return { updated: true, id: mine.id, status: r.status };
  }
  const r = await githubJson(api, token, 'POST', payload);
  return { created: true, status: r.status };
}

function issueCommentUrl(repo, commentId) {
  return `https://api.github.com/repos/${repo}/issues/comments/${commentId}`;
}

async function githubJson(url, token, method, body) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const opts = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': UA,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      timeout: 25000,
    };
    if (body) {
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = https.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json = null; }
        resolve({ status: res.statusCode || 0, json });
      });
    });
    req.on('error', () => resolve({ status: 0, json: null }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, json: null }); });
    if (body) { req.write(body); }
    req.end();
  });
}

function formatIssueComment(leads) {
  const lines = [
    MARKER,
    '## Forum harvest leads (auto, read-only)',
    '',
    `Updated: ${new Date().toISOString()} (new leads only; couples are candidates, never auto-added).`,
    '',
    '| Status | Couple | Topic/post | Author | Drivers |',
    '|---|---|---|---|---|',
  ];
  for (const l of leads.slice(0, 40)) {
    const couple = [l.mfr, l.pid, l.model].filter(Boolean).join(' / ') || '(no couple)';
    const drv = (l.drivers || []).join(', ') || '-';
    lines.push(`| ${l.status} | ${couple} | [${l.topic}/${l.post}](${l.url}) | ${l.author} | ${drv} |`);
  }
  lines.push('');
  lines.push('Source: Forum Poll harvest job. Never posts on the Homey forum. Promotion is manual / Homey promotion des pistes.');
  return lines.join('\n');
}

async function run(opts = {}) {
  const root = path.resolve(opts.root || argvOpt('root', process.cwd()));
  const budget = Number(opts.budget || argvOpt('budget', '60')) || 60;
  const delayMs = Number(opts.delay || argvOpt('delay', '800')) || 800;
  const jitter = Number(opts.jitter != null ? opts.jitter : argvOpt('jitter', '0')) || 0;
  const dry = opts.dry || hasFlag('dry');
  const noOcr = opts.noOcr || hasFlag('no-ocr');
  const noGithub = opts.noGithub || hasFlag('no-github');

  maskEnv('DISCOURSE_USER_API_KEY');
  maskEnv('DISCOURSE_USER_API_CLIENT_ID');

  if (jitter > 0 && process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_EVENT_NAME === 'schedule') {
    const ms = Math.floor(Math.random() * jitter * 1000);
    await sleep(ms);
  }

  const statePath = path.join(root, 'docs/knowledge/forum-harvest-state.json');
  const leadsPath = path.join(root, 'docs/knowledge/forum-leads.jsonl');
  const state = loadJson(statePath, { version: 1, topics: {}, searches: {}, auth: {}, updatedAt: null });
  if (!state.topics) { state.topics = {}; }
  const existingKeys = loadExistingKeys(leadsPath);
  const index = loadComposeIndex(root);

  const useAuth = Object.keys(authHeaders()).length === 2;
  const client = makeClient({ budget, delayMs, useAuth });
  const { getJson, state: httpState } = client;

  const discovered = new Map();
  function addTopic(t, source) {
    if (!t || !t.id) { return; }
    const prev = discovered.get(t.id);
    if (!prev) { discovered.set(t.id, { ...t, source }); }
  }

  if (useAuth) {
    const n = await getJson('/new.json', { label: 'new' });
    if (n.json) { for (const t of collectTopicsFromList(n.json)) { addTopic(t, 'new'); } }
    if (!httpState.rateLimited && !httpState.budgetExceeded) {
      const u = await getJson('/unread.json', { label: 'unread' });
      if (u.json) { for (const t of collectTopicsFromList(u.json)) { addTopic(t, 'unread'); } }
    }
  }

  for (const id of MAIN_TOPICS) { addTopic({ id }, 'main'); }

  for (const cat of CATEGORIES) {
    if (httpState.rateLimited || httpState.requests >= budget) { break; }
    const r = await getJson(`/c/${cat.id}/l/latest.json`, { label: `cat/${cat.id}` });
    if (r.json) { for (const t of collectTopicsFromList(r.json).slice(0, 15)) { addTopic(t, `cat-${cat.id}`); } }
  }

  for (const q of SEARCHES) {
    if (httpState.rateLimited || httpState.requests >= budget) { break; }
    const r = await getJson(`/search.json?q=${encodeURIComponent(q + ' order:latest')}`, { label: `search/${q}` });
    if (r.json) { for (const t of collectTopicsFromSearch(r.json).slice(0, 12)) { addTopic(t, `search-${q}`); } }
  }

  // Always process main topics first, then others with new activity
  const order = [...MAIN_TOPICS, ...[...discovered.keys()].filter((id) => !MAIN_TOPICS.includes(id))];
  const newLeads = [];
  let imgBudget = MAX_IMG;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forum-harvest-'));

  try {
    for (const tid of order) {
      if (httpState.rateLimited || httpState.requests >= budget) { break; }
      const cur = state.topics[String(tid)] || {};
      const lastSeenId = cur.lastSeenId || 0;
      const got = await fetchNewPosts(getJson, tid, lastSeenId);
      if (!got.topic) { continue; }
      let maxId = lastSeenId;
      let maxPost = cur.lastSeenPost || 0;
      for (const post of got.posts) {
        maxId = Math.max(maxId, Number(post.id) || 0);
        maxPost = Math.max(maxPost, Number(post.post_number) || 0);
        let text = cleanText(post.cooked);
        if (!noOcr && imgBudget > 0) {
          for (const url of imageUrls(post.cooked)) {
            if (imgBudget <= 0) { break; }
            imgBudget -= 1;
            const ocr = ocrImage(url, tmpDir);
            if (ocr) { text += ' ' + cleanText(ocr); }
          }
        }
        const idents = extractIdentities(text + ' ' + stripSecrets(String(post.cooked || '')));
        const couples = couplesFrom(idents);
        const symptoms = (idents.signals && idents.signals.issues) || [];
        const clusters = (idents.signals && idents.signals.clusters) || [];
        if (!couples.length) {
          if (symptoms.length && /unavailab|unsupported|unknown|not pair|settings/i.test(symptoms.join(' '))) {
            // symptom-only, no couple: skip jsonl (promotion needs a couple)
          }
          continue;
        }
        for (const couple of couples) {
          const tr = triage(couple, index);
          newLeads.push(buildLead({
            topicId: tid,
            slug: got.topic.slug,
            title: got.topic.title,
            post,
            couple,
            triageRes: tr,
            symptoms,
            clusters,
            source: (discovered.get(tid) && discovered.get(tid).source) || 'topic',
          }));
        }
      }
      if (!got.truncated) {
        state.topics[String(tid)] = {
          lastSeenId: maxId || lastSeenId,
          lastSeenPost: maxPost,
          at: new Date().toISOString(),
        };
      }
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  state.auth = {
    lastMode: httpState.authMode,
    lastStatuses: {
      new: httpState.lastStatuses.new || null,
      unread: httpState.lastStatuses.unread || null,
    },
    requests: httpState.requests,
    rateLimited: httpState.rateLimited,
    at: new Date().toISOString(),
  };
  state.updatedAt = new Date().toISOString();

  let written = 0;
  if (!dry) {
    written = appendJsonl(leadsPath, newLeads, existingKeys);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  }

  let issueRes = { skipped: true };
  if (!noGithub && written) {
    issueRes = await updateIssue557(newLeads, {
      token: process.env.GITHUB_TOKEN,
      repo: process.env.GITHUB_REPOSITORY || 'dlnraja/com.tuya.zigbee',
      dry,
    });
  }

  const summary = {
    requests: httpState.requests,
    authMode: httpState.authMode,
    authStatuses: state.auth.lastStatuses,
    topics: discovered.size,
    newLeads: newLeads.length,
    written,
    rateLimited: httpState.rateLimited,
    issue: issueRes,
  };
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `## Forum harvest leads\n\n- auth: ${summary.authMode} (new=${summary.authStatuses.new}, unread=${summary.authStatuses.unread})\n- requests: ${summary.requests}/${budget}\n- leads written: ${written}\n- issue #557: ${JSON.stringify(issueRes)}\n`);
  }
  process.stdout.write(JSON.stringify(summary) + '\n');
  return summary;
}

if (require.main === module) {
  run().catch((err) => {
    process.stderr.write(String(err && err.stack || err) + '\n');
    process.exitCode = 1;
  });
}

module.exports = {
  extractIdentities,
  couplesFrom,
  leadKey,
  triage,
  loadComposeIndex,
  cleanText,
  stripSecrets,
  imageUrls,
  formatIssueComment,
  appendJsonl,
  loadExistingKeys,
  authHeaders,
  makeClient,
  collectTopicsFromList,
  collectTopicsFromSearch,
  buildLead,
  run,
};

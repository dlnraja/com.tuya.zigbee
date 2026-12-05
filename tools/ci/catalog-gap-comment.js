#!/usr/bin/env node
'use strict';
/**
 * P3475 - Create or edit ONE marker comment on the tracking issue (#557) with the proven
 * candidate couples from docs/knowledge/catalog-gap/catalog-gap.json. GITHUB_TOKEN only,
 * own repository only, 2-3 API calls per run (list + edit/create), no flood, no personal data.
 * Usage: GITHUB_TOKEN=.. GITHUB_REPOSITORY=owner/repo node tools/ci/catalog-gap-comment.js [--issue=557] [--dry]
 */
const fs = require('fs');
const path = require('path');

const MARKER = '<!-- catalog-gap-report:P3475 -->';
const OWN_REPO = 'dlnraja/com.tuya.zigbee';
const ID_RE = /^_T[A-Za-z0-9]{1,5}_[A-Za-z0-9]{3,16}$/;

function body(gap) {
  const m = gap._meta; const L = [MARKER, '**Weekly external catalog coverage (Z2M / ZHA / Blakadder, Tuya-family couples)**', '',
    `Generated ${m.generated}. Union ${m.totals.couples} couples.`, '', '| branch | covered | conflict | missing | candidates |', '|---|---|---|---|---|'];
  for (const [n, c] of Object.entries(m.counts)) L.push(`| ${n} | ${c.covered} | ${c.conflict} | ${c.missing} | ${(gap.candidates[n] || []).length} |`);
  const cand = [];
  for (const [n, list] of Object.entries(gap.candidates)) for (const c of list) if (ID_RE.test(c.mfr)) cand.push(`- ${n}: \`${c.mfr}|${c.pid}\` -> \`${c.driver}\` (zhc ${c.z2m.model})`);
  L.push('', cand.length ? 'New candidate couples (zhc definition siblings, still need a DP check):' : 'No new candidate couples this week.', ...cand.slice(0, 60));
  if (cand.length > 60) L.push(`- ... ${cand.length - 60} more in docs/knowledge/catalog-gap/catalog-gap.json`);
  L.push('', '_Thanks to Koen Kanters and the zigbee-herdsman-converters contributors, the zigpy / ZHA quirk authors and Blakadder._');
  return L.join('\n');
}

async function gh(method, url, token, data) {
  const r = await fetch(`https://api.github.com${url}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'catalog-gap' }, body: data ? JSON.stringify(data) : undefined });
  if (r.status === 403 || r.status === 429) { console.log(`rate limited (${r.status}), skip`); return null; }
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status}`);
  return r.json();
}

async function main() {
  const issue = Number((process.argv.find((a) => a.startsWith('--issue=')) || '--issue=557').slice(8));
  const repo = process.env.GITHUB_REPOSITORY || '';
  const gap = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'knowledge', 'catalog-gap', 'catalog-gap.json'), 'utf8'));
  const text = body(gap);
  if (process.argv.includes('--dry')) { console.log(text); return; }
  if (repo !== OWN_REPO) { console.log(`not ${OWN_REPO}, skip`); return; }
  const token = process.env.GITHUB_TOKEN;
  if (!token) { console.log('no token, skip'); return; }
  const list = [];
  for (let page = 1; page <= 10; page++) { // bounded: max 10 calls
    const chunk = await gh('GET', `/repos/${repo}/issues/${issue}/comments?per_page=100&page=${page}`, token);
    if (!chunk) return;
    list.push(...chunk);
    if (chunk.length < 100) break;
  }
  const mine = list.find((c) => c.user && c.user.login === 'github-actions[bot]' && String(c.body || '').startsWith(MARKER));
  if (mine && mine.body === text) { console.log('unchanged'); return; }
  if (mine) await gh('PATCH', `/repos/${repo}/issues/comments/${mine.id}`, token, { body: text });
  else await gh('POST', `/repos/${repo}/issues/${issue}/comments`, token, { body: text });
  console.log(mine ? 'edited' : 'created');
}

if (require.main === module) main().catch((e) => { console.log(`comment skipped: ${e.message}`); });
module.exports = { body, MARKER };

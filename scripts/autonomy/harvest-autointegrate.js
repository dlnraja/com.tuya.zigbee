#!/usr/bin/env node
'use strict';
/**
 * harvest-autointegrate.js - autonomous, token-free integration of forum
 * harvest leads (P3619).
 *
 * TOKEN-FREE BY DESIGN: no LLM call, no API key, no paid service, ever.
 * Deterministic code only, cross-checking public sources that the workflow
 * fetches beforehand (pinned by commit SHA, cached, clean fallback):
 *   - Zigbee2MQTT / zigbee-herdsman-converters (src/devices/*.ts, every
 *     vendor file: tuya.ts alone misses e.g. neo.ts NAS-WV03B valves)
 *   - ZHA quirks (zhaquirks/tuya/*.py)
 *   - deCONZ device JSONs (devices/tuya/*.json)
 *   - Blakadder database.js
 * This script itself never touches the network: it parses local files, so
 * tests run on fixtures with zero network access. LLM judgement stays in
 * the agent layer (daily Muse cron), never in CI.
 *
 * Decision levels (auditable, first match wins):
 *   L1 integrate: exact couple (mfr+pid) found in Zigbee2MQTT, the pid is
 *      declared by exactly one repo driver, and the source device type is
 *      compatible with that driver's Homey class.
 *   L2 integrate: at least two independent sources agree on the device
 *      type for this exact couple, pid declared by exactly one driver
 *      (or narrowed to one by class compatibility), class compatible.
 *   Park (ledger data/leads/harvest-parked.json, no edit): sources in
 *      conflict (a source gives this mfr a different pid), couple absent
 *      from every source, type without a matching driver, ambiguous
 *      driver, malformed identifier, manifest ceiling, per-run cap.
 *
 * Edits on integrate (idempotent, never removes anything):
 *   - drivers/<id>/driver.compose.json: exact wire manufacturerName
 *     (+ lowercase variant only if the driver already uses that pattern)
 *   - config/architecture/publish-sacred-keep-couples.json pin
 *   - data/leads/reported-couples.json entry (P3542 survival gate)
 *   app.json is resynced by the workflow with the canonical
 *   scripts/maintenance/sync-appjson-zigbee.js, then repo gates decide.
 *
 * Usage:
 *   node scripts/autonomy/harvest-autointegrate.js \
 *     [--root=.] [--dry-run] [--max=10] \
 *     [--leads=docs/knowledge/forum-leads.jsonl] \
 *     [--issue-comment=path/to/comment.md] \
 *     [--sources-dir=.cache/harvest-sources] \
 *     [--decisions-out=path.json] [--pr-body-out=path.md]
 *
 * Sources dir layout (filled by the workflow, pinned SHAs in sources.json):
 *   zhc/*.ts (legacy zhc-tuya.ts still read), zha/*.py, deconz/*.json,
 *   blakadder-database.js,
 *   sources.json {zhc:{sha}, zha:{sha}, deconz:{sha}, blakadder:{fetchedAt}}
 * Any missing source file is a clean fallback: that source simply
 * contributes no evidence (and the decision says so).
 */
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- formats
// Strict identifier formats (mirrors scripts/autonomy/sanitize.js spirit and
// constitution R16: malformed/synthetic mfrs are never added).
const MFR_RE = /^_TZ[A-Z0-9]{3,4}_[a-z0-9]{8}$/;
const PID_RE = /^[A-Z0-9][A-Z0-9_-]{1,30}$/i;
const SYNTHETIC_RE = /^_TZ[A-Z0-9]*1000000_/;

function isValidMfr(mfr) {
  return typeof mfr === 'string' && MFR_RE.test(mfr) && !SYNTHETIC_RE.test(mfr);
}
function isValidPid(pid) {
  return typeof pid === 'string' && PID_RE.test(pid) && /[A-Za-z]/.test(pid);
}
function lc(s) { return String(s || '').toLowerCase(); }
function coupleKey(mfr, pid) { return `${lc(mfr)}|${lc(pid)}`; }

// ------------------------------------------------------------------- leads
/** Parse docs/knowledge/forum-leads.jsonl rows (harvest job output). */
function parseLeadsJsonl(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) { continue; }
    try {
      const o = JSON.parse(line);
      out.push({
        mfr: o.mfr || null, pid: o.pid || null, model: o.model || null,
        status: o.status || null, topic: o.topic || null, post: o.post || null,
        author: o.author || null, url: o.url || null, source: 'forum-leads.jsonl',
      });
    } catch { /* skip malformed line, never guess */ }
  }
  return out;
}

/** Parse the rolling harvest comment table on issue #557 (live source). */
function parseIssueCommentTable(md) {
  const out = [];
  for (const line of String(md || '').split('\n')) {
    const m = line.match(/^\|\s*([a-z-]+)\s*\|\s*([^|]+?)\s*\|\s*(?:\[(\d+)\/(\d+)\]\(([^)]+)\)|(\d+)\/(\d+))\s*\|\s*([^|]*?)\s*\|/);
    if (!m) { continue; }
    const parts = m[2].split('/').map((s) => s.trim()).filter(Boolean);
    let mfr = null; let pid = null; let model = null;
    for (const p of parts) {
      if (p.startsWith('_TZ')) { mfr = p; }
      else if (/^TS\d/.test(p)) { pid = p; }
      else { model = p; }
    }
    out.push({
      mfr, pid, model, status: m[1],
      topic: Number(m[3] || m[6]) || null, post: Number(m[4] || m[7]) || null,
      url: m[5] || null, author: (m[8] || '').trim() || null,
      source: 'issue-557-comment',
    });
  }
  return out;
}

/**
 * Deterministic filter: only `missing` couples with a strict mfr+pid pair
 * are candidates. Bare productIds/models, covered and misattribution rows
 * are noise for this workflow (misattributions stay with the agent layer).
 */
function filterCandidates(leads) {
  const seen = new Map();
  const rejected = [];
  const barePidLeads = [];
  for (const lead of leads || []) {
    if (!lead || lead.status !== 'missing') {
      rejected.push({ lead, reason: `status-${(lead && lead.status) || 'unknown'}` });
      continue;
    }
    if (!lead.mfr) {
      // Bare productId/model lead: expand later against crossed sources.
      const bareId = lead.pid || lead.model;
      if (bareId && isValidPid(bareId)) { barePidLeads.push(lead); }
      else { rejected.push({ lead, reason: 'incomplete-couple' }); }
      continue;
    }
    if (!lead.pid) {
      rejected.push({ lead, reason: 'incomplete-couple' });
      continue;
    }
    if (!isValidMfr(lead.mfr) || !isValidPid(lead.pid)) {
      rejected.push({ lead, reason: 'malformed-identifier' });
      continue;
    }
    const key = coupleKey(lead.mfr, lead.pid);
    if (seen.has(key)) {
      rejected.push({ lead, reason: 'duplicate' });
      continue;
    }
    seen.set(key, lead);
  }
  return { candidates: [...seen.values()], rejected, barePidLeads };
}

// ------------------------------------------------------------ driver index
function asArray(v) { return Array.isArray(v) ? v : (v == null ? [] : [v]); }

/** Index drivers from compose files. Pure: takes [{id, compose}]. */
function indexDrivers(drivers) {
  const byId = new Map();
  const pidToDrivers = new Map();
  const coupleToDrivers = new Map();
  const mfrToCouples = new Map();
  for (const { id, compose } of drivers || []) {
    const z = (compose && compose.zigbee) || {};
    const mfrs = asArray(z.manufacturerName).map(String);
    const pids = asArray(z.productId).map(String);
    const entry = {
      id,
      class: (compose && compose.class) || null,
      capabilities: asArray(compose && compose.capabilities).map(String),
      mfrs, pids,
      usesLowercaseVariants: mfrs.some((m) => m === lc(m) && m.startsWith('_tz')),
    };
    byId.set(id, entry);
    for (const pid of pids) {
      const k = lc(pid);
      if (!pidToDrivers.has(k)) { pidToDrivers.set(k, []); }
      if (!pidToDrivers.get(k).includes(id)) { pidToDrivers.get(k).push(id); }
    }
    for (const mfr of mfrs) {
      if (!mfrToCouples.has(lc(mfr))) { mfrToCouples.set(lc(mfr), []); }
      for (const pid of pids) {
        const ck = coupleKey(mfr, pid);
        if (!coupleToDrivers.has(ck)) { coupleToDrivers.set(ck, []); }
        if (!coupleToDrivers.get(ck).includes(id)) { coupleToDrivers.get(ck).push(id); }
        mfrToCouples.get(lc(mfr)).push({ pid, driver: id });
      }
    }
  }
  return { byId, pidToDrivers, coupleToDrivers, mfrToCouples };
}

function loadDriverIndex(root) {
  const dir = path.join(root, 'drivers');
  const drivers = [];
  if (!fs.existsSync(dir)) { return indexDrivers(drivers); }
  for (const name of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, name, 'driver.compose.json');
    if (!fs.existsSync(f)) { continue; }
    try { drivers.push({ id: name, compose: JSON.parse(fs.readFileSync(f, 'utf8')) }); }
    catch { /* unreadable compose: skip, gates will flag it elsewhere */ }
  }
  return indexDrivers(drivers);
}

// ------------------------------------------------------- source parsers
// Each parser returns Map<lc(mfr), evidence[]> where evidence is
// {source, pid, model, description, typeTags, ref} and ref is a citable
// locator (file + line or URL slug). Parsers are pure text functions.

const TYPE_RULES = [
  // [tag, regex over description/title/exposes/type/category]
  ['presence', /presence|mmwave|radar|occupancy/i],
  ['soil', /soil|moisture sensor.*(plant|garden)|plant/i],
  ['climate', /temperature|humidity|climate|thermo-hygro/i],
  ['illuminance', /illuminance|light intensity|light sensor|lux/i],
  ['button', /button|remote|scene switch|wireless switch|controller.*gang|gang.*controller/i],
  ['cover', /curtain|blind|roller|shutter|cover/i],
  ['lock', /door lock|smart lock|fingerprint lock/i],
  ['valve', /radiator|trv|thermostat|heating valve/i],
  ['plug', /plug|socket|outlet/i],
  ['switch', /switch module|relay|wall switch|in-wall/i],
  ['dimmer', /dimmer/i],
  ['light', /bulb|light strip|led strip|ceiling light|downlight|spotlight|lamp/i],
  ['leak', /water leak|leak sensor|flood/i],
  ['smoke', /smoke|co sensor|gas sensor/i],
  ['contact', /door.*window|contact sensor|window sensor/i],
  ['vibration', /vibration/i],
  ['air-quality', /air quality|co2|voc|formaldehyde/i],
  ['energy-meter', /energy meter|power meter|din rail|clamp/i],
  ['garage', /garage/i],
  ['siren', /siren|alarm/i],
];

function typeTagsFromText(text) {
  const tags = [];
  for (const [tag, re] of TYPE_RULES) {
    if (re.test(String(text || ''))) { tags.push(tag); }
  }
  return tags;
}

// Homey compose class compatibility per type tag. Conservative on purpose:
// an unlisted combination parks the lead instead of guessing.
const TAG_CLASSES = {
  presence: ['sensor'],
  soil: ['sensor'],
  climate: ['sensor'],
  illuminance: ['sensor'],
  button: ['button', 'remote'],
  cover: ['windowcoverings', 'curtain'],
  lock: ['lock'],
  valve: ['thermostat'],
  plug: ['socket'],
  switch: ['socket', 'switch', 'light'],
  dimmer: ['light'],
  light: ['light'],
  leak: ['sensor'],
  smoke: ['sensor'],
  contact: ['sensor'],
  vibration: ['sensor'],
  'air-quality': ['sensor'],
  'energy-meter': ['sensor', 'socket'],
  garage: ['garagedoor', 'lock'],
  siren: ['sensor', 'speaker'],
};

function classCompatible(tags, driverClass) {
  if (!driverClass || !tags || !tags.length) { return false; }
  return tags.some((t) => (TAG_CLASSES[t] || []).includes(driverClass));
}

/**
 * Parse one zigbee-herdsman-converters src/devices/<vendor>.ts file.
 * Extracts fingerprint(modelID, [mfrs]) blocks with model/description and
 * the exposes of the same definition object. Deterministic regex parsing
 * of a structured source; no eval, no execution. P3621: every vendor file
 * is scanned, not only tuya.ts (e.g. _TZE284_z7a2jmyy NAS-WV03B lives in
 * neo.ts and was a false "absent" while only tuya.ts was read).
 */
function parseZhcFile(text, fileName) {
  const out = new Map();
  const src = String(text || '');
  const fpRe = /fingerprint:\s*tuya\.fingerprint\(\s*"([^"]+)"\s*,\s*\[([^\]]*)\]\s*\)/g;
  let m;
  while ((m = fpRe.exec(src)) !== null) {
    const pid = m[1];
    const mfrs = [...m[2].matchAll(/"(_TZ[A-Za-z0-9]+_[a-z0-9]+)"/g)].map((x) => x[1]);
    if (!mfrs.length) { continue; }
    // Definition object window: from fingerprint to the next fingerprint
    // or 4000 chars, whichever comes first (model/description/exposes).
    const start = m.index;
    const next = src.indexOf('fingerprint:', start + 10);
    const windowText = src.slice(start, Math.min(next === -1 ? src.length : next, start + 4000));
    const model = (windowText.match(/model:\s*"([^"]+)"/) || [])[1] || null;
    const description = (windowText.match(/description:\s*"([^"]+)"/) || [])[1] || '';
    const exposes = [...windowText.matchAll(/\be\.([a-z_]+)\(/g)].map((x) => x[1]);
    const line = src.slice(0, start).split('\n').length;
    const tags = typeTagsFromText(`${description} ${exposes.join(' ')}`);
    for (const mfr of mfrs) {
      const k = lc(mfr);
      if (!out.has(k)) { out.set(k, []); }
      out.get(k).push({
        source: 'zigbee2mqtt', mfr, pid, model, description,
        typeTags: tags, ref: `src/devices/${fileName}#L${line}`,
      });
    }
  }
  return out;
}

/** Back-compat wrapper: single tuya.ts text. */
function parseZhcTuya(text) { return parseZhcFile(text, 'tuya.ts'); }

/** Parse every src/devices/*.ts vendor file into one evidence map. */
function parseZhcDevices(files) {
  return mergeEvidence((files || []).map(({ name, text }) => parseZhcFile(text, name)));
}

/** Parse ZHA quirk files: TuyaQuirkBuilder("mfr","pid") / .applies_to(...). */
function parseZhaQuirks(files) {
  const out = new Map();
  for (const { name, text } of files || []) {
    const src = String(text || '');
    const re = /(?:TuyaQuirkBuilder|QuirkBuilder|\.applies_to)\(\s*"(_TZ[A-Za-z0-9]+_[a-z0-9]+)"\s*,\s*"([^"]+)"\s*\)/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const line = src.slice(0, m.index).split('\n').length;
      const k = lc(m[1]);
      if (!out.has(k)) { out.set(k, []); }
      out.get(k).push({
        source: 'zha', pid: m[2], model: null,
        description: '', typeTags: typeTagsFromText(name),
        ref: `zhaquirks/tuya/${name}#L${line}`,
      });
    }
  }
  return out;
}

/** Parse deCONZ device JSONs: manufacturername/modelid arrays + type. */
function parseDeconz(files) {
  const out = new Map();
  for (const { name, text } of files || []) {
    let doc;
    try { doc = JSON.parse(text); } catch { continue; }
    const mfrs = [...new Set(asArray(doc.manufacturername).map(String)
      .filter((s) => s.startsWith('_TZ')))];
    const pids = [...new Set(asArray(doc.modelid).map(String))];
    if (!mfrs.length || !pids.length) { continue; }
    const typeText = JSON.stringify(doc).match(/\$TYPE_[A-Z_]+/g) || [];
    const tags = typeTagsFromText(`${typeText.join(' ')} ${name.replace(/_/g, ' ')}`);
    for (const mfr of mfrs) {
      const k = lc(mfr);
      if (!out.has(k)) { out.set(k, []); }
      for (const pid of pids) {
        out.get(k).push({
          source: 'deconz', pid, model: doc.modelid ? String(asArray(doc.modelid)[0]) : null,
          description: typeText.join(' '), typeTags: tags,
          ref: `devices/tuya/${name}`,
        });
      }
    }
  }
  return out;
}

/** Parse Blakadder database.js (window.database = {...}). */
function parseBlakadder(text) {
  const out = new Map();
  const src = String(text || '');
  // Tolerant entry extraction: slug blocks with title/category/zigbeemodel.
  const entryRe = /"([^"]+)"\s*:\s*\{([^{}]*)\}/g;
  let m;
  while ((m = entryRe.exec(src)) !== null) {
    const body = m[2];
    const mfrs = [...body.matchAll(/"(_TZ[A-Za-z0-9]+_[a-z0-9]+)"/g)].map((x) => x[1]);
    if (!mfrs.length) { continue; }
    const title = (body.match(/"title"\s*:\s*"([^"]*)"/) || [])[1] || '';
    const category = (body.match(/"category"\s*:\s*"([^"]*)"/) || [])[1] || '';
    const model = (body.match(/"model"\s*:\s*"([^"]*)"/) || [])[1] || null;
    const tags = typeTagsFromText(`${category} ${title}`);
    for (const mfr of mfrs) {
      const k = lc(mfr);
      if (!out.has(k)) { out.set(k, []); }
      out.get(k).push({
        source: 'blakadder', pid: null, model,
        description: title, typeTags: tags,
        ref: `https://zigbee.blakadder.com/${m[1].replace(/-html$/, '.html')}`,
      });
    }
  }
  return out;
}

/** Merge per-source evidence maps into one Map<lc(mfr), evidence[]>. */
function mergeEvidence(maps) {
  const out = new Map();
  for (const map of maps || []) {
    if (!map) { continue; }
    for (const [k, list] of map.entries()) {
      if (!out.has(k)) { out.set(k, []); }
      out.get(k).push(...list);
    }
  }
  return out;
}

// ------------------------------------------------------- bare pid expansion
const BARE_PID_MAX_MFRS = 25;

/**
 * Expand bare productId/model leads (P3622) into attested couples.
 * Evidence is indexed by pid AND model across every crossed source, so a
 * lead "ZG-204ZL" finds every manufacturerName attested for that model
 * with its characteristics. Each couple is decided separately downstream.
 * Returns {candidates, parked}: parked holds documented decisions for
 * bare pids with no attested mfr or too many (generic pid like TS0601).
 */
function expandBarePidLeads(barePidLeads, evidenceByMfr) {
  const byPidOrModel = new Map();
  for (const [mfrKey, list] of (evidenceByMfr || new Map()).entries()) {
    for (const e of list || []) {
      for (const key of [e.pid, e.model]) {
        if (!key) { continue; }
        const k = lc(key);
        if (!byPidOrModel.has(k)) { byPidOrModel.set(k, []); }
        byPidOrModel.get(k).push({ mfrKey, evidence: e });
      }
    }
  }
  const candidates = [];
  const parked = [];
  const seenBare = new Set();
  for (const lead of barePidLeads || []) {
    const bareId = lead.pid || lead.model;
    if (!bareId || seenBare.has(lc(bareId))) { continue; }
    seenBare.add(lc(bareId));
    const hits = byPidOrModel.get(lc(bareId)) || [];
    const couples = new Map();
    for (const { mfrKey, evidence } of hits) {
      if (!evidence.pid) { continue; }
      const key = coupleKey(mfrKey, evidence.pid);
      if (!couples.has(key)) {
        couples.set(key, { mfr: evidence.mfr || mfrKey, pid: evidence.pid, evidence: [] });
      }
      couples.get(key).evidence.push(evidence);
    }
    if (!couples.size) {
      parked.push({ mfr: null, pid: bareId, lead, evidence: [],
        action: 'park', level: 'bare-pid-unresolved', driver: null, retry: true,
        reasons: [`bare productId ${bareId}: no manufacturerName attested in crossed sources yet; kept for retry, never invented`] });
      continue;
    }
    if (couples.size > BARE_PID_MAX_MFRS) {
      parked.push({ mfr: null, pid: bareId, lead, evidence: [],
        action: 'park', level: 'bare-pid-too-broad', driver: null, retry: true,
        reasons: [`bare productId ${bareId}: ${couples.size} attested manufacturerNames, too broad for deterministic expansion; agent layer narrows by characteristics`] });
      continue;
    }
    // Sibling map: drivers already covering other mfrs of this bare id,
    // used to narrow ambiguous generic pids (e.g. TS0601) deterministically.
    for (const c of couples.values()) {
      candidates.push({ ...lead, mfr: c.mfr, pid: c.pid, model: lead.model || bareId,
        status: 'missing', expandedFromBarePid: bareId,
        characteristics: c.evidence.map((e) => ({
          source: e.source, model: e.model, description: e.description,
          typeTags: e.typeTags, ref: e.ref })) });
    }
  }
  return { candidates, parked };
}

// ---------------------------------------------------------------- decision
/**
 * Decide one candidate lead. Pure and auditable: returns the action, the
 * level, the driver (when integrating), machine-readable reasons and the
 * full evidence list so the PR / ledger can cite sources.
 */
function decide(lead, index, evidenceByMfr) {
  const { mfr, pid } = lead;
  const evidence = (evidenceByMfr && evidenceByMfr.get(lc(mfr))) || [];
  const base = { mfr, pid, lead, evidence };

  // Already covered (index may be newer than the harvest): idempotent skip.
  const coveredBy = index.coupleToDrivers.get(coupleKey(mfr, pid)) || [];
  if (coveredBy.length === 1) {
    return { ...base, action: 'skip', level: 'already-covered', driver: coveredBy[0],
      reasons: [`couple already in ${coveredBy[0]}`], retry: false };
  }
  if (coveredBy.length > 1) {
    return { ...base, action: 'park', level: 'conflict', driver: null,
      reasons: [`couple claimed by several drivers: ${coveredBy.join(', ')}`], retry: false };
  }

  // Cross-product lead (P3621): this manufacturerName is already covered
  // by exactly one driver under a different productId, and no source
  // confirms the lead pairing. The forum table crossed two products
  // (e.g. _TZE284_z7a2jmyy/TS0046 while the valve is TS0601 in
  // water_valve_smart). Resolved: skip, leave the ledger, never create a
  // false duplicate couple in a TS0046 driver.
  const exactEvidence = evidence.filter((e) => e.pid && lc(e.pid) === lc(pid));
  const mfrCouples = (index.mfrToCouples && index.mfrToCouples.get(lc(mfr))) || [];
  const mfrDrivers = [...new Set(mfrCouples.map((c) => c.driver))];
  if (!exactEvidence.length && mfrDrivers.length === 1 &&
      mfrCouples.every((c) => lc(c.pid) !== lc(pid))) {
    const coveredPids = [...new Set(mfrCouples.map((c) => c.pid))].join(', ');
    return { ...base, action: 'skip', level: 'already-covered-other-pid',
      driver: mfrDrivers[0], retry: false,
      reasons: [`manufacturerName already covered by ${mfrDrivers[0]} under ${coveredPids}; ` +
        `lead pairing ${mfr}/${pid} is a cross-product row, no source confirms it`] };
  }

  // Source conflict: a source knows this mfr under a different pid.
  const exact = evidence.filter((e) => e.pid && lc(e.pid) === lc(pid));
  const conflicting = evidence.filter((e) => e.pid && lc(e.pid) !== lc(pid));
  if (conflicting.length && !exact.length) {
    const detail = conflicting.map((e) => `${e.source}:${e.pid}`).join(', ');
    return { ...base, action: 'park', level: 'conflict', driver: null,
      reasons: [`sources give this manufacturerName a different productId (${detail}); lead pairing not confirmed`],
      retry: false };
  }
  if (!evidence.length) {
    return { ...base, action: 'park', level: 'absent', driver: null,
      reasons: ['couple absent from every public source (Zigbee2MQTT, ZHA, deCONZ, Blakadder)'],
      retry: true };
  }

  // Type agreement across independent sources (exact-couple evidence, plus
  // pid-less Blakadder evidence for the type only).
  const typeEvidence = evidence.filter((e) => (!e.pid || lc(e.pid) === lc(pid)) && e.typeTags.length);
  const sourcesWithType = [...new Set(typeEvidence.map((e) => e.source))];
  const tagVotes = new Map();
  for (const e of typeEvidence) {
    for (const t of e.typeTags) {
      if (!tagVotes.has(t)) { tagVotes.set(t, new Set()); }
      tagVotes.get(t).add(e.source);
    }
  }
  const agreedTags = [...tagVotes.entries()]
    .filter(([, srcs]) => srcs.size >= 2).map(([t]) => t);
  const zhcExact = exact.some((e) => e.source === 'zigbee2mqtt');
  const allTags = [...tagVotes.keys()];

  // Driver determination: pid -> drivers, narrowed by class compatibility.
  const pidDrivers = index.pidToDrivers.get(lc(pid)) || [];
  if (!pidDrivers.length) {
    return { ...base, action: 'park', level: 'no-driver', driver: null,
      reasons: [`no existing driver declares productId ${pid}; new-driver creation stays with the agent layer`],
      retry: true };
  }
  const compatible = pidDrivers.filter((id) =>
    classCompatible(allTags, (index.byId.get(id) || {}).class));
  if (!compatible.length) {
    return { ...base, action: 'park', level: 'no-driver', driver: null,
      reasons: [`type tags [${allTags.join(', ') || 'none'}] incompatible with class of pid drivers [${pidDrivers.join(', ')}]`],
      retry: true };
  }
  if (compatible.length > 1) {
    // P3622 narrowing: evidence model declared as productId by exactly one
    // compatible driver, or sibling manufacturerNames of the same source
    // definition already covered mostly by one compatible driver.
    const models = [...new Set(evidence.map((e) => e.model).filter(Boolean))];
    const modelDrivers = compatible.filter((id) =>
      (index.byId.get(id).pids || []).some((p) => models.some((mo) => lc(p) === lc(mo))));
    let narrowed = modelDrivers.length === 1 ? modelDrivers[0] : null;
    if (!narrowed && lead.expandedFromBarePid) {
      const votes = new Map();
      for (const [otherMfr, couples] of (index.mfrToCouples || new Map()).entries()) {
        if (otherMfr === lc(mfr)) { continue; }
        const otherEvidence = (evidenceByMfr && evidenceByMfr.get(otherMfr)) || [];
        const sibling = otherEvidence.some((e) =>
          models.some((mo) => lc(e.model || '') === lc(mo)) && lc(e.pid || '') === lc(pid));
        if (!sibling) { continue; }
        for (const c of couples) {
          if (compatible.includes(c.driver)) {
            votes.set(c.driver, (votes.get(c.driver) || 0) + 1);
          }
        }
      }
      const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
      if (ranked.length && ranked[0][1] >= 2 &&
          (ranked.length === 1 || ranked[0][1] > ranked[1][1])) {
        narrowed = ranked[0][0];
      }
    }
    if (!narrowed) {
      return { ...base, action: 'park', level: 'ambiguous-driver', driver: null,
        reasons: [`several compatible drivers declare ${pid}: ${compatible.join(', ')}`],
        retry: true };
    }
    if (zhcExact) {
      return { ...base, action: 'integrate', level: 'L1-expanded', driver: narrowed,
        reasons: [`exact couple in Zigbee2MQTT, model [${models.join(', ')}] narrows ${pid} to ${narrowed}, type [${allTags.join(', ')}] compatible`],
        retry: false };
    }
    return { ...base, action: 'park', level: 'insufficient-evidence', driver: null,
      reasons: [`narrowed to ${narrowed} but no exact Zigbee2MQTT couple evidence`],
      retry: true };
  }
  const driver = compatible[0];

  // Confidence levels.
  if (zhcExact && pidDrivers.length === 1) {
    return { ...base, action: 'integrate', level: 'L1', driver,
      reasons: [`exact couple in Zigbee2MQTT, ${pid} declared only by ${driver}, type [${allTags.join(', ')}] compatible`],
      retry: false };
  }
  if (sourcesWithType.length >= 2 && agreedTags.length &&
      classCompatible(agreedTags, (index.byId.get(driver) || {}).class)) {
    return { ...base, action: 'integrate', level: 'L2', driver,
      reasons: [`${sourcesWithType.length} sources agree on type [${agreedTags.join(', ')}], driver ${driver} unambiguous for ${pid}`],
      retry: false };
  }
  return { ...base, action: 'park', level: 'insufficient-evidence', driver: null,
    reasons: [`evidence too thin for deterministic integration (sources with type: ${sourcesWithType.join(', ') || 'none'}; agreed tags: ${agreedTags.join(', ') || 'none'})`],
    retry: true };
}

/** Apply the per-run cap: excess integrations become deferred parks. */
function applyRunCap(decisions, max) {
  let used = 0;
  return (decisions || []).map((d) => {
    if (d.action !== 'integrate') { return d; }
    used += 1;
    if (used <= max) { return d; }
    return { ...d, action: 'park', level: 'run-cap', driver: null,
      reasons: [`per-run cap of ${max} integrations reached; deferred to next run`],
      retry: true };
  });
}

// ------------------------------------------------------------------ ledger
const LEDGER_REL = 'data/leads/harvest-parked.json';

function mergeLedger(existing, decisions, nowIso) {
  const doc = existing && Array.isArray(existing.entries)
    ? { ...existing, entries: existing.entries.map((e) => ({ ...e })) }
    : { version: 1, why: 'Harvest leads parked by harvest-autointegrate (P3619): deterministic workflow could not integrate them; agent layer reviews. Token-free, no LLM in CI.', entries: [] };
  const byKey = new Map(doc.entries.map((e) => [coupleKey(e.mfr, e.pid), e]));
  for (const d of decisions || []) {
    const key = coupleKey(d.mfr, d.pid);
    if (d.action === 'integrate' || d.action === 'skip') {
      byKey.delete(key); // resolved: leave the ledger
      continue;
    }
    const prev = byKey.get(key);
    byKey.set(key, {
      mfr: d.mfr, pid: d.pid, level: d.level, retry: !!d.retry,
      reasons: d.reasons,
      evidence: (d.evidence || []).map((e) => ({
        source: e.source, pid: e.pid, model: e.model,
        description: e.description, typeTags: e.typeTags, ref: e.ref,
      })),
      secondOpinion: d.secondOpinion || null,
      lead: { topic: d.lead.topic || null, post: d.lead.post || null,
        author: d.lead.author || null, url: d.lead.url || null },
      firstSeen: prev ? prev.firstSeen : nowIso,
      lastSeen: nowIso,
      count: (prev ? prev.count || 1 : 0) + 1,
    });
  }
  doc.entries = [...byKey.values()].sort((a, b) =>
    coupleKey(a.mfr, a.pid).localeCompare(coupleKey(b.mfr, b.pid)));
  doc.updatedAt = nowIso;
  return doc;
}

/** Parked entries flagged retry re-enter the candidate pool next run. */
function retryLeadsFromLedger(ledger) {
  if (!ledger || !Array.isArray(ledger.entries)) { return []; }
  return ledger.entries.filter((e) => e.retry).map((e) => ({
    mfr: e.mfr, pid: e.pid, model: null, status: 'missing',
    topic: e.lead && e.lead.topic, post: e.lead && e.lead.post,
    author: e.lead && e.lead.author, url: e.lead && e.lead.url,
    source: 'harvest-parked-ledger',
  }));
}

// ------------------------------------------------------------------- edits
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
}

/**
 * Apply integrate decisions to the tree. Idempotent, additive only.
 * Returns the list of changed relative paths. app.json resync is left to
 * scripts/maintenance/sync-appjson-zigbee.js (canonical, run by workflow).
 */
function applyIntegrations(root, decisions, index, opts = {}) {
  const changed = [];
  const integrations = (decisions || []).filter((d) => d.action === 'integrate');
  if (!integrations.length) { return changed; }

  // 1. driver.compose.json manufacturerName (exact wire form).
  const byDriver = new Map();
  for (const d of integrations) {
    if (!byDriver.has(d.driver)) { byDriver.set(d.driver, []); }
    byDriver.get(d.driver).push(d);
  }
  for (const [driver, list] of byDriver.entries()) {
    const rel = `drivers/${driver}/driver.compose.json`;
    const file = path.join(root, rel);
    const compose = readJson(file, null);
    if (!compose || !compose.zigbee) { continue; }
    const mfrs = asArray(compose.zigbee.manufacturerName).map(String);
    const lower = new Set(mfrs.map(lc));
    const usesLower = (index.byId.get(driver) || {}).usesLowercaseVariants;
    let dirty = false;
    for (const d of list) {
      if (!lower.has(lc(d.mfr))) { mfrs.push(d.mfr); lower.add(lc(d.mfr)); dirty = true; }
      if (usesLower && !mfrs.includes(lc(d.mfr))) { mfrs.push(lc(d.mfr)); dirty = true; }
    }
    if (dirty) {
      compose.zigbee.manufacturerName = mfrs;
      writeJson(file, compose);
      changed.push(rel);
    }
  }

  // 2. Sacred-keep pins (publish compaction survival).
  const pinRel = 'config/architecture/publish-sacred-keep-couples.json';
  const pinDoc = readJson(path.join(root, pinRel), { couples: [] });
  if (!Array.isArray(pinDoc.couples)) { pinDoc.couples = []; }
  const pinKeys = new Set(pinDoc.couples.map((c) => `${coupleKey(c.mfr, c.pid)}|${c.driverId}`));
  let pinDirty = false;
  for (const d of integrations) {
    const k = `${coupleKey(d.mfr, d.pid)}|${d.driver}`;
    if (pinKeys.has(k)) { continue; }
    pinDoc.couples.push({
      mfr: d.mfr, pid: d.pid, driverId: d.driver,
      note: `P3619 harvest auto-integrate ${d.level}: ${d.reasons[0] || ''} Sources: ${[...new Set(d.evidence.map((e) => e.source))].join(', ')}.`,
    });
    pinKeys.add(k); pinDirty = true;
  }
  if (pinDirty) { writeJson(path.join(root, pinRel), pinDoc); changed.push(pinRel); }

  // 3. Reported couples (P3542 publish-survival gate).
  const repRel = 'data/leads/reported-couples.json';
  const repDoc = readJson(path.join(root, repRel), { couples: [] });
  if (!Array.isArray(repDoc.couples)) { repDoc.couples = []; }
  const repKeys = new Set(repDoc.couples.map((c) => coupleKey(c.mfr, c.pid)));
  let repDirty = false;
  for (const d of integrations) {
    if (repKeys.has(coupleKey(d.mfr, d.pid))) { continue; }
    repDoc.couples.push({
      mfr: d.mfr, pid: d.pid,
      source: `forum harvest ${d.lead.topic || '?'}/${d.lead.post || '?'} via P3619 auto-integrate ${d.level}`,
    });
    repKeys.add(coupleKey(d.mfr, d.pid)); repDirty = true;
  }
  if (repDirty) { writeJson(path.join(root, repRel), repDoc); changed.push(repRel); }

  return changed;
}

// ---------------------------------------------------------------- PR body
function evidenceLink(e, pins) {
  const p = pins || {};
  if (e.source === 'zigbee2mqtt' && p.zhc && p.zhc.sha) {
    return `https://github.com/Koenkk/zigbee-herdsman-converters/blob/${p.zhc.sha}/${e.ref}`;
  }
  if (e.source === 'zha' && p.zha && p.zha.sha) {
    return `https://github.com/zigpy/zha-device-handlers/blob/${p.zha.sha}/${e.ref}`;
  }
  if (e.source === 'deconz' && p.deconz && p.deconz.sha) {
    return `https://github.com/dresden-elektronik/deconz-rest-plugin/blob/${p.deconz.sha}/${e.ref}`;
  }
  return e.ref;
}

function buildPrBody(decisions, pins) {
  const integrations = (decisions || []).filter((d) => d.action === 'integrate');
  const parked = (decisions || []).filter((d) => d.action === 'park');
  const lines = [
    '## Harvest leads auto-integration (P3619, token-free)',
    '',
    'Deterministic workflow: no LLM, no API key, no paid service. Couples',
    'below were cross-checked against public sources pinned by commit SHA',
    'and integrated only when the driver determination was unambiguous.',
    'Everything else is parked in `data/leads/harvest-parked.json` with',
    'its evidence for the agent layer. Issue #557 stays open.',
    '',
    '| Couple | Driver | Level | Sources |',
    '|---|---|---|---|',
  ];
  for (const d of integrations) {
    const srcs = [...new Set(d.evidence.map((e) => e.source))].join(', ');
    lines.push(`| \`${d.mfr}\` / \`${d.pid}\` | ${d.driver} | ${d.level} | ${srcs} |`);
  }
  lines.push('', '### Evidence per couple', '');
  for (const d of integrations) {
    lines.push(`- \`${d.mfr}\` / \`${d.pid}\` -> ${d.driver}: ${d.reasons[0] || ''}`);
    for (const e of d.evidence) {
      lines.push(`  - ${e.source}: pid=${e.pid || 'n/a'} model=${e.model || 'n/a'} "${e.description || ''}" (${evidenceLink(e, pins)})`);
    }
    if (d.secondOpinion) {
      lines.push(`  - second opinion (${d.secondOpinion.provider}, advisory only): ` +
        `driver=${d.secondOpinion.driver || 'null'} confidence=${d.secondOpinion.confidence} ` +
        `"${d.secondOpinion.justification || ''}"`);
    }
    if (d.lead && d.lead.url) {
      lines.push(`  - forum lead: ${d.lead.url} (${d.lead.author || 'unknown author'})`);
    }
  }
  if (parked.length) {
    lines.push('', `### Parked this run (${parked.length}, ledger only, no edit)`, '');
    for (const d of parked) {
      lines.push(`- \`${d.mfr}\` / \`${d.pid}\` [${d.level}]: ${d.reasons[0] || ''}`);
    }
  }
  lines.push('', 'Credits: Koen Kanters and the zigbee-herdsman-converters / Zigbee2MQTT',
    'contributors; the zigpy / ZHA device handler authors; the deCONZ contributors;',
    "Blakadder's Zigbee device database; the Homey Community forum members who",
    'share fingerprints (read-only).');
  return lines.join('\n') + '\n';
}

// --------------------------------------------------------------------- CLI
function loadSources(sourcesDir) {
  const maps = [];
  const present = [];
  const read = (rel) => {
    const f = path.join(sourcesDir, rel);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  };
  const zhcDir = path.join(sourcesDir, 'zhc');
  const zhcFiles = fs.existsSync(zhcDir)
    ? fs.readdirSync(zhcDir).filter((n) => n.endsWith('.ts')).sort()
      .map((name) => ({ name, text: fs.readFileSync(path.join(zhcDir, name), 'utf8') }))
    : [];
  const zhcLegacy = read('zhc-tuya.ts');
  if (zhcLegacy && !zhcFiles.some((f) => f.name === 'tuya.ts')) {
    zhcFiles.push({ name: 'tuya.ts', text: zhcLegacy });
  }
  if (zhcFiles.length) { maps.push(parseZhcDevices(zhcFiles)); present.push('zigbee2mqtt'); }
  const zhaDir = path.join(sourcesDir, 'zha');
  if (fs.existsSync(zhaDir)) {
    const files = fs.readdirSync(zhaDir).filter((n) => n.endsWith('.py'))
      .map((name) => ({ name, text: fs.readFileSync(path.join(zhaDir, name), 'utf8') }));
    if (files.length) { maps.push(parseZhaQuirks(files)); present.push('zha'); }
  }
  const deconzDir = path.join(sourcesDir, 'deconz');
  if (fs.existsSync(deconzDir)) {
    const files = fs.readdirSync(deconzDir).filter((n) => n.endsWith('.json'))
      .map((name) => ({ name, text: fs.readFileSync(path.join(deconzDir, name), 'utf8') }));
    if (files.length) { maps.push(parseDeconz(files)); present.push('deconz'); }
  }
  const blakadder = read('blakadder-database.js');
  if (blakadder) { maps.push(parseBlakadder(blakadder)); present.push('blakadder'); }
  const pins = readJson(path.join(sourcesDir, 'sources.json'), {});
  return { evidenceByMfr: mergeEvidence(maps), present, pins };
}

function argvOpt(k, d) {
  const a = process.argv.find((x) => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : d;
}

function main() {
  const root = path.resolve(argvOpt('root', process.cwd()));
  const dryRun = process.argv.includes('--dry-run');
  const prBodyOut = argvOpt('pr-body-out', '');

  // Apply mode: decisions already computed (deterministic pass, optionally
  // enriched by harvest-second-opinion.js). Same edits, same ledger.
  const applyDecisions = argvOpt('apply-decisions', '');
  if (applyDecisions) {
    const summary = readJson(path.resolve(applyDecisions), { decisions: [] });
    const decisions = (summary.decisions || []).map((d) => ({ ...d, lead: d.lead || {} }));
    const index = loadDriverIndex(root);
    let changedPaths = [];
    if (!dryRun) {
      changedPaths = applyIntegrations(root, decisions, index);
      const ledgerPath = path.join(root, LEDGER_REL);
      const ledger = readJson(ledgerPath, null);
      const merged = mergeLedger(ledger, decisions, new Date().toISOString());
      if (JSON.stringify(merged) !== (ledger ? JSON.stringify(ledger) : '')) {
        writeJson(ledgerPath, merged);
        changedPaths.push(LEDGER_REL);
      }
    }
    if (prBodyOut) {
      fs.writeFileSync(path.resolve(prBodyOut), buildPrBody(decisions, summary.pins || {}));
    }
    process.stdout.write(JSON.stringify({
      dryRun, applied: true,
      integrate: decisions.filter((d) => d.action === 'integrate').length,
      park: decisions.filter((d) => d.action === 'park').length,
      changedPaths,
    }) + '\n');
    return { decisions, changedPaths };
  }

  const max = Math.max(0, Number(argvOpt('max', '10')) || 10);
  const leadsPath = argvOpt('leads', path.join(root, 'docs/knowledge/forum-leads.jsonl'));
  const commentPath = argvOpt('issue-comment', '');
  const sourcesDir = argvOpt('sources-dir', path.join(root, '.cache/harvest-sources'));
  const decisionsOut = argvOpt('decisions-out', '');

  let leads = [];
  if (leadsPath && fs.existsSync(leadsPath)) {
    leads = leads.concat(parseLeadsJsonl(fs.readFileSync(leadsPath, 'utf8')));
  }
  if (commentPath && fs.existsSync(commentPath)) {
    leads = leads.concat(parseIssueCommentTable(fs.readFileSync(commentPath, 'utf8')));
  }
  const ledgerPath = path.join(root, LEDGER_REL);
  const ledger = readJson(ledgerPath, null);
  leads = leads.concat(retryLeadsFromLedger(ledger));

  const { candidates, rejected, barePidLeads } = filterCandidates(leads);
  const index = loadDriverIndex(root);
  const { evidenceByMfr, present, pins } = loadSources(sourcesDir);
  const expansion = expandBarePidLeads(barePidLeads, evidenceByMfr);
  const seenCouples = new Set(candidates.map((l) => coupleKey(l.mfr, l.pid)));
  const expandedCandidates = expansion.candidates
    .filter((l) => !seenCouples.has(coupleKey(l.mfr, l.pid)));

  let decisions = candidates.concat(expandedCandidates)
    .map((lead) => decide(lead, index, evidenceByMfr))
    .concat(expansion.parked);
  decisions = applyRunCap(decisions, max);

  const summary = {
    dryRun, sourcesPresent: present, pins,
    leadsIn: leads.length, candidates: candidates.length + expandedCandidates.length,
    barePidLeads: barePidLeads.length, expandedCouples: expandedCandidates.length,
    rejectedNoise: rejected.length,
    integrate: decisions.filter((d) => d.action === 'integrate').length,
    park: decisions.filter((d) => d.action === 'park').length,
    skip: decisions.filter((d) => d.action === 'skip').length,
    decisions: decisions.map((d) => ({
      mfr: d.mfr, pid: d.pid, action: d.action, level: d.level,
      driver: d.driver, reasons: d.reasons, retry: !!d.retry,
      evidence: d.evidence, lead: d.lead || {},
      secondOpinion: d.secondOpinion || null,
    })),
    changedPaths: [],
  };

  if (!dryRun) {
    summary.changedPaths = applyIntegrations(root, decisions, index);
    const merged = mergeLedger(ledger, decisions, new Date().toISOString());
    const before = ledger ? JSON.stringify(ledger) : '';
    if (JSON.stringify(merged) !== before) {
      writeJson(ledgerPath, merged);
      summary.changedPaths.push(LEDGER_REL);
    }
  }
  if (decisionsOut) { writeJson(path.resolve(decisionsOut), summary); }
  if (prBodyOut) { fs.writeFileSync(path.resolve(prBodyOut), buildPrBody(decisions, pins)); }

  process.stdout.write(JSON.stringify({
    dryRun: summary.dryRun, sourcesPresent: present,
    candidates: summary.candidates, integrate: summary.integrate,
    park: summary.park, skip: summary.skip,
    changedPaths: summary.changedPaths,
  }) + '\n');
  return summary;
}

if (require.main === module) {
  try { main(); } catch (err) {
    process.stderr.write(String(err && err.stack || err) + '\n');
    process.exitCode = 1;
  }
}

module.exports = {
  isValidMfr, isValidPid, parseLeadsJsonl, parseIssueCommentTable,
  filterCandidates, indexDrivers, loadDriverIndex,
  parseZhcTuya, parseZhcFile, parseZhcDevices, parseZhaQuirks, parseDeconz, parseBlakadder,
  mergeEvidence, typeTagsFromText, classCompatible,
  decide, applyRunCap, mergeLedger, retryLeadsFromLedger, expandBarePidLeads, BARE_PID_MAX_MFRS,
  applyIntegrations, buildPrBody, loadSources, LEDGER_REL,
};

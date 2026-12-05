#!/usr/bin/env node
'use strict';
/**
 * P3475 - External catalog coverage gap report (t1117u).
 *
 * For every Tuya-family couple (manufacturerName + modelId) seen in external catalogs:
 *   - Zigbee2MQTT / zigbee-herdsman-converters src/devices/*.ts (Koen Kanters + contributors)
 *   - ZHA zha-device-handlers zhaquirks/ (zigpy contributors)
 *   - Blakadder Zigbee Device Compatibility Repository database.js (Blakadder)
 * report our status on each branch: covered (exactly one driver) / conflict (2+ drivers) /
 * missing / misattr (couple listed in data/user-misattribution-registry.json).
 *
 * "candidates" = missing couples that are PROVEN siblings: same zhc definition object
 * (same fingerprint list = same DP mapping + exposes) whose other members on the same
 * modelId are all covered by ONE driver (>= 2 covered siblings), no per-manufacturer branching
 * inside that definition, and adding the mfr would not create a couple on another driver.
 *
 * Data only: regex extraction of ids, sources are never executed. No personal data.
 * Excludes HOBEIAN ZG-204* (handled elsewhere).
 *
 * Usage: node tools/ci/catalog-gap-report.js --z2m=<src/devices dir> [--zha=<zhaquirks dir>]
 *        [--blakadder=<database.js>] [--branch=master=.] [--branch=stable-v5=/path] ...
 *        [--out=docs/knowledge/catalog-gap/catalog-gap.json] [--md=<summary.md>]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const args = process.argv.slice(2);
const arg = (n) => { const a = args.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : null; };
const argAll = (n) => args.filter((x) => x.startsWith(`--${n}=`)).map((x) => x.slice(n.length + 3));

const TUYA_MFR = /^_T(Z[A-Z0-9]{0,4}|YZB|YST1[12])_[A-Za-z0-9]{3,16}$/i;
const PID_RE = /^[A-Za-z0-9_\-.]{2,24}$/;
const EXCLUDE_MODEL = /ZG-204/i; // another worker owns HOBEIAN ZG-204* couples
const PER_MFR_BRANCH = /manufacturerName\s*(===|!==|==|\)|\.includes|\.startsWith)|includes\(\s*(meta\.)?device\.manufacturerName|isManufacturer|manufacturerName\s*\?\s*/;

const ck = (mfr, pid) => `${String(mfr).toLowerCase()}|${String(pid).toUpperCase()}`;

function readDirTs(dir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).sort().map((f) => ({ f, src: fs.readFileSync(path.join(dir, f), 'utf8') }));
}

/** Split a zhc device file into top-level definition segments (4-space indented objects). */
function segments(src) {
  const idx = [];
  const re = /^ {4}\{\s*$/gm;
  let m;
  while ((m = re.exec(src))) idx.push(m.index);
  return idx.map((s, i) => src.slice(s, idx[i + 1] || src.length));
}

function parseZ2m(dir) {
  const defs = [];
  for (const { f, src } of readDirTs(dir)) {
    for (const seg of segments(src)) {
      const couples = [];
      for (const m of seg.matchAll(/tuya\.fingerprint\(\s*["']([^"']+)["']\s*,\s*\[([\s\S]*?)\]\s*\)/g)) {
        for (const x of m[2].matchAll(/["']([^"']+)["']/g)) couples.push([x[1], m[1]]);
      }
      for (const m of seg.matchAll(/\{\s*modelID:\s*["']([^"']+)["']\s*,\s*manufacturerName:\s*["']([^"']+)["']/g)) couples.push([m[2], m[1]]);
      for (const m of seg.matchAll(/\{\s*manufacturerName:\s*["']([^"']+)["']\s*,\s*modelID:\s*["']([^"']+)["']/g)) couples.push([m[1], m[2]]);
      // whiteLabel entries with a manufacturer list ride on the definition's single modelId
      const pids = new Set(couples.map(([, p]) => p));
      const zm = seg.match(/\n {8}zigbeeModel:\s*\[([^\]]*)\]/);
      if (zm) for (const x of zm[1].matchAll(/["']([^"']+)["']/g)) if (/^TS[0-9A-F]{4}[A-Z]?$/i.test(x[1])) pids.add(x[1]);
      if (pids.size === 1) {
        const pid = [...pids][0];
        for (const w of seg.matchAll(/whitelabel\(\s*["'][^"']*["']\s*,\s*["'][^"']*["']\s*,\s*["'][^"']*["']\s*,\s*\[([^\]]*)\]/g)) {
          for (const x of w[1].matchAll(/["']([^"']+)["']/g)) couples.push([x[1], pid]);
        }
      }
      const tc = couples.filter(([mfr, pid]) => TUYA_MFR.test(mfr) && PID_RE.test(pid));
      if (!tc.length) continue;
      const model = (seg.match(/\n {8}model:\s*["']([^"']+)["']/) || [])[1] || '';
      const vendor = (seg.match(/\n {8}vendor:\s*["']([^"']+)["']/) || [])[1] || '';
      const description = (seg.match(/\n {8}description:\s*["']([^"']+)["']/) || [])[1] || '';
      const wl = [...seg.matchAll(/whitelabel\(\s*["']([^"']*)["']\s*,\s*["']([^"']*)["']/g)].map((x) => x[2]);
      const dps = [...new Set([...seg.matchAll(/\[\s*(\d{1,3})\s*,\s*["']([a-z0-9_]+)["']/g)].map((x) => `${x[1]}:${x[2]}`))];
      defs.push({
        file: f, model, vendor, description, couples: tc, dps,
        perMfr: PER_MFR_BRANCH.test(seg), excluded: EXCLUDE_MODEL.test(model) || wl.some((w) => EXCLUDE_MODEL.test(w)),
      });
    }
  }
  return defs;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.py')) out.push(p);
  }
  return out;
}
function parseZha(dir) {
  const res = new Map();
  for (const p of walk(dir)) {
    const src = fs.readFileSync(p, 'utf8');
    for (const m of src.matchAll(/["'](_T[A-Za-z0-9]{1,5}_[A-Za-z0-9]{3,16})["']\s*,\s*["']([A-Za-z0-9_\-.]{2,24})["']/g)) {
      if (TUYA_MFR.test(m[1])) res.set(ck(m[1], m[2]), { mfr: m[1], pid: m[2], file: path.relative(dir, p) });
    }
  }
  return res;
}
function parseBlakadder(file) {
  const res = new Map();
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/"model":\s*"([^"]*)"[\s\S]*?"zigbeemodel":\s*(\[[^\]]*\]|"[^"]*")/g)) {
    const ids = [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    const pids = ids.filter((x) => /^(TS[0-9A-F]{4}[A-Z]?|TS\d{3,4}[A-Z]?)$/i.test(x));
    const mfrs = ids.filter((x) => TUYA_MFR.test(x));
    for (const mfr of mfrs) for (const pid of pids) res.set(ck(mfr, pid), { mfr, pid, model: m[1] });
  }
  return res;
}

function loadBranch(root) {
  const couples = new Map(); // ck -> Set(driver)
  const mfrPids = new Map(); // driver -> {mfrs:Set(lower), pids:[]}
  const dd = path.join(root, 'drivers');
  for (const d of fs.readdirSync(dd).sort()) {
    const p = path.join(dd, d, 'driver.compose.json');
    if (!fs.existsSync(p)) continue;
    let c; try { c = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { continue; }
    const mfrs = (c.zigbee && c.zigbee.manufacturerName) || [];
    const pids = (c.zigbee && c.zigbee.productId) || [];
    mfrPids.set(d, { mfrs: new Set(mfrs.map((x) => String(x).toLowerCase())), pids: pids.map((x) => String(x).toUpperCase()) });
    for (const mfr of mfrs) for (const pid of pids) {
      const k = ck(mfr, pid);
      if (!couples.has(k)) couples.set(k, new Set());
      couples.get(k).add(d);
    }
  }
  const misattr = new Map(); // ck -> canonicalDriver ('' when unknown)
  try {
    const r = JSON.parse(fs.readFileSync(path.join(root, 'data', 'user-misattribution-registry.json'), 'utf8'));
    const list = [...(Array.isArray(r.cases) ? r.cases : []), ...(Array.isArray(r.entries) ? r.entries : Object.values(r.entries || {}))];
    for (const c of list) {
      if (!c || typeof c !== 'object') continue;
      for (const mfr of [].concat(c.mfr || c.manufacturerName || [])) for (const pid of [].concat(c.productId || c.pid || [])) misattr.set(ck(mfr, pid), c.canonicalDriver || '');
    }
  } catch { /* optional */ }
  return { couples, mfrPids, misattr };
}

function main() {
  const z2mDir = arg('z2m');
  if (!z2mDir) { console.error('need --z2m=<zigbee-herdsman-converters/src/devices>'); process.exit(2); }
  const branches = argAll('branch').map((b) => { const i = b.indexOf('='); return [b.slice(0, i), path.resolve(b.slice(i + 1))]; });
  if (!branches.length) branches.push(['current', ROOT]);
  const defs = parseZ2m(z2mDir);
  const zha = arg('zha') && fs.existsSync(arg('zha')) ? parseZha(arg('zha')) : new Map();
  const bk = arg('blakadder') && fs.existsSync(arg('blakadder')) ? parseBlakadder(arg('blakadder')) : new Map();

  // union of all external couples
  const all = new Map(); // ck -> {mfr,pid,src:Set,model}
  const add = (mfr, pid, s, model) => {
    const k = ck(mfr, pid);
    if (!all.has(k)) all.set(k, { mfr, pid, src: new Set(), model: model || '' });
    const e = all.get(k); e.src.add(s); if (!e.model && model) e.model = model;
  };
  defs.forEach((d, i) => { if (!d.excluded) d.couples.forEach(([m, p]) => { add(m, p, 'z2m', d.model); all.get(ck(m, p)).def = all.get(ck(m, p)).def ?? i; }); });
  for (const v of zha.values()) add(v.mfr, v.pid, 'zha');
  for (const v of bk.values()) if (!EXCLUDE_MODEL.test(v.model)) add(v.mfr, v.pid, 'blakadder', v.model);

  const B = branches.map(([name, root]) => [name, loadBranch(root)]);
  const rows = [];
  const divergent = []; // covered on 2+ branches by differently named drivers (report only)
  const counts = {};
  for (const [name] of B) counts[name] = { covered: 0, conflict: 0, missing: 0, misattr: 0 };
  for (const [k, e] of [...all.entries()].sort()) {
    const st = {};
    for (const [name, br] of B) {
      const ds = br.couples.get(k);
      let s;
      if (br.misattr.has(k) && !(ds && ds.size === 1 && [...ds][0] === br.misattr.get(k))) s = 'misattr' + (ds ? `:${[...ds].join('+')}` : '');
      else if (!ds) s = 'missing';
      else if (ds.size === 1) s = `covered:${[...ds][0]}`;
      else s = `conflict:${[...ds].join('+')}`;
      counts[name][s.split(':')[0]]++;
      st[name] = s;
    }
    const drv = new Set(Object.values(st).filter((x) => x.startsWith('covered:')).map((x) => x.slice(8)));
    if (drv.size > 1) divergent.push({ mfr: e.mfr, pid: e.pid, model: e.model, st });
    rows.push({ k, mfr: e.mfr, pid: e.pid, src: [...e.src].sort(), model: e.model, st });
  }

  // proven-sibling candidates, per branch
  const candidates = {};
  const rejected = {};
  for (const [name, br] of B) {
    candidates[name] = []; rejected[name] = { perMfrBranching: 0, siblingsSplit: 0, tooFewSiblings: 0, wouldCollide: 0, misattr: 0 };
    defs.forEach((d) => {
      if (d.excluded) return;
      const byPid = new Map();
      d.couples.forEach(([m, p]) => { const P = p.toUpperCase(); if (!byPid.has(P)) byPid.set(P, new Map()); byPid.get(P).set(m.toLowerCase(), m); });
      for (const [pid, mm] of byPid) {
        const missing = []; const drivers = new Map();
        for (const [lm, m] of mm) {
          const ds = br.couples.get(`${lm}|${pid}`);
          if (!ds) { if (br.misattr.has(`${lm}|${pid}`)) rejected[name].misattr++; else missing.push(m); continue; }
          for (const x of ds) drivers.set(x, (drivers.get(x) || 0) + 1);
          if (ds.size > 1) drivers.set('__conflict__', 1);
        }
        if (!missing.length) continue;
        if (d.perMfr) { rejected[name].perMfrBranching += missing.length; continue; }
        if (drivers.size !== 1 || drivers.has('__conflict__')) { rejected[name][drivers.size ? 'siblingsSplit' : 'tooFewSiblings'] += missing.length; continue; }
        const [drv, n] = [...drivers.entries()][0];
        if (n < 2) { rejected[name].tooFewSiblings += missing.length; continue; }
        const info = br.mfrPids.get(drv);
        for (const m of missing) {
          const lm = m.toLowerCase();
          const clash = info.pids.some((p) => { const ds = br.couples.get(`${lm}|${p}`); return ds && ![...ds].every((x) => x === drv); });
          if (clash) { rejected[name].wouldCollide++; continue; }
          candidates[name].push({ mfr: m, pid, driver: drv, siblingsCovered: n, z2m: { file: d.file, model: d.model, vendor: d.vendor, description: d.description, dps: d.dps.length } });
        }
      }
    });
  }

  const out = {
    _meta: {
      generator: 'tools/ci/catalog-gap-report.js (P3475)',
      generated: new Date().toISOString().slice(0, 10),
      sources: {
        z2m: 'https://github.com/Koenkk/zigbee-herdsman-converters/tree/master/src/devices (Koen Kanters and contributors)',
        zha: 'https://github.com/zigpy/zha-device-handlers/tree/dev/zhaquirks (zigpy contributors)',
        blakadder: 'https://zigbee.blakadder.com/all.html (Blakadder)',
      },
      heads: arg('heads') || null,
      note: 'Tuya-family couples only (mfr+modelId). Status per branch: covered:<driver> | conflict:<d1+d2> | missing | misattr. Candidates are proven zhc-definition siblings only; HOBEIAN ZG-204* excluded.',
      totals: { couples: rows.length, z2mDefinitions: defs.length, bySource: { z2m: rows.filter((r) => r.src.includes('z2m')).length, zha: rows.filter((r) => r.src.includes('zha')).length, blakadder: rows.filter((r) => r.src.includes('blakadder')).length } },
      counts, rejected, crossBranchDivergent: divergent.length,
    },
    candidates,
    divergent,
    rows,
  };
  const outFile = arg('out') || path.join(ROOT, 'docs', 'knowledge', 'catalog-gap', 'catalog-gap.json');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(out, null, 0).replace(/\},\{"k"/g, '},\n{"k"') + '\n');
  const md = arg('md');
  if (md) fs.writeFileSync(md, renderMd(out));
  console.log(JSON.stringify({ totals: out._meta.totals, counts, rejected, divergent: divergent.length, candidates: Object.fromEntries(Object.entries(candidates).map(([k, v]) => [k, v.length])) }, null, 1));
}

function renderMd(out) {
  const m = out._meta; const names = Object.keys(m.counts);
  const L = ['# External catalog coverage gap (Tuya-family couples)', '',
    `Generated ${m.generated} by ${m.generator}. Upstream heads: ${m.heads || 'n/a'}.`, '',
    `Sources: Z2M ${m.totals.bySource.z2m}, ZHA ${m.totals.bySource.zha}, Blakadder ${m.totals.bySource.blakadder} couples; union ${m.totals.couples} (from ${m.totals.z2mDefinitions} zhc definitions).`, '',
    '| branch | covered | conflict | missing | misattr | proven candidates |', '|---|---|---|---|---|---|'];
  for (const n of names) { const c = m.counts[n]; L.push(`| ${n} | ${c.covered} | ${c.conflict} | ${c.missing} | ${c.misattr} | ${out.candidates[n].length} |`); }
  L.push('', `Cross-branch divergent couples (different driver per branch, report only): ${m.crossBranchDivergent}.`, '', '## Proven candidates (zhc definition siblings on one driver)', '');
  for (const n of names) for (const c of out.candidates[n]) L.push(`- ${n}: \`${c.mfr}|${c.pid}\` -> ${c.driver} (${c.siblingsCovered} siblings; zhc ${c.z2m.file} ${c.z2m.model})`);
  L.push('', 'Candidates still need a DP/handler check before they are added (per-manufacturer profiles in the driver code).', '');
  return L.join('\n') + '\n';
}

if (require.main === module) main();
module.exports = { parseZ2m, parseZha, parseBlakadder, segments, TUYA_MFR };

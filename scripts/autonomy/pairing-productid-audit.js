'use strict';
/**
 * P3627 - pairing productId audit.
 * Homey matches manufacturerName x productId at pairing. Harvest pushes
 * historically integrated the fingerprint pid (e.g. TS0601) without the
 * commercial modelId form (e.g. ZG-204ZL, HS204ZL) attested by
 * zigbee-herdsman-converters zigbeeModel / whiteLabel, so a device
 * announcing its modelId was not recognised.
 * This audit is deterministic and token-free: it parses zhc device files
 * (zigbeeModel + tuya.fingerprint + tuya.whitelabel) and every driver
 * compose, then reports declared manufacturerNames whose attested
 * productId forms are missing from their driver. Report-only; the
 * ledger in data/leads/pairing-pid-gaps.json is the ratchet baseline
 * for the autonomous loop, gaps may only shrink.
 */
const fs = require('fs');
const path = require('path');

const lc = (s) => String(s || '').trim().toLowerCase();

/** Parse zhc src/devices/*.ts texts into Map<lc(mfr), evidence[]>. */
function parseZhcPairingForms(files) {
  const evidence = new Map();
  const add = (mfr, ev) => {
    const k = lc(mfr);
    if (!evidence.has(k)) evidence.set(k, []);
    evidence.get(k).push(ev);
  };
  for (const { name, text } of files || []) {
    const src = String(text || '');
    const anchors = [];
    let m;
    const zmRe = /zigbeeModel:\s*\[([^\]]*)\]/g;
    while ((m = zmRe.exec(src)) !== null) {
      anchors.push({ i: m.index, zm: [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) });
    }
    const fpRe = /fingerprint:\s*(?:\.\.\.)?tuya\.fingerprint\(\s*"([^"]+)"\s*,\s*\[([^\]]*)\]\s*\)/g;
    while ((m = fpRe.exec(src)) !== null) {
      const pid = m[1];
      const mfrs = [...m[2].matchAll(/"(_TZ[A-Za-z0-9]+_[a-z0-9]+)"/g)].map((x) => x[1]);
      if (!mfrs.length) continue;
      const zm = anchors.filter((a) => a.i < m.index && m.index - a.i < 800).pop();
      const windowText = src.slice(m.index, m.index + 2500);
      const model = (windowText.match(/model:\s*"([^"]+)"/) || [])[1] || null;
      const line = src.slice(0, m.index).split('\n').length;
      for (const mfr of mfrs) {
        add(mfr, {
          pid, model, zigbeeModels: zm ? zm.zm : [],
          ref: `src/devices/${name}#L${line}`, kind: 'fingerprint',
        });
      }
      for (const wl of windowText.matchAll(/tuya\.whitelabel\("([^"]+)",\s*"([^"]+)",\s*"[^"]*",\s*\[([^\]]*)\]\)/g)) {
        for (const mm of wl[3].matchAll(/"(_TZ[A-Za-z0-9]+_[a-z0-9]+)"/g)) {
          add(mm[1], {
            pid: wl[2], model: wl[2], zigbeeModels: [wl[2]],
            ref: `src/devices/${name}#L${line} whiteLabel ${wl[1]}`, kind: 'whitelabel',
          });
        }
      }
    }
  }
  return evidence;
}

/** Gaps: declared mfr whose attested pid forms are missing in its driver. */
function pairingGaps(drivers, evidence) {
  const gaps = [];
  for (const d of drivers || []) {
    const pidSet = new Set((d.pids || []).map(lc));
    for (const mfr of [...new Set((d.mfrs || []).map(lc))]) {
      const attested = new Map();
      for (const ev of evidence.get(mfr) || []) {
        for (const p of [ev.pid, ...(ev.zigbeeModels || [])]) {
          if (!p) continue;
          const k = lc(p);
          if (!attested.has(k)) attested.set(k, { pid: p, refs: [], models: new Set() });
          attested.get(k).refs.push(ev.ref);
          if (ev.model) attested.get(k).models.add(ev.model);
        }
      }
      const missing = [...attested.values()]
        .filter((a) => !pidSet.has(lc(a.pid)))
        .map((a) => ({ pid: a.pid, models: [...a.models], ref: a.refs[0] }));
      if (missing.length) gaps.push({ driver: d.id, class: d.class || null, mfr, missing });
    }
  }
  return gaps;
}

function loadDrivers(root) {
  const dir = path.join(root, 'drivers');
  const out = [];
  for (const id of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, id, 'driver.compose.json');
    if (!fs.existsSync(f)) continue;
    try {
      const c = JSON.parse(fs.readFileSync(f, 'utf8'));
      const z = c.zigbee || {};
      if (Array.isArray(z.manufacturerName) && Array.isArray(z.productId)) {
        out.push({ id, class: c.class, mfrs: z.manufacturerName, pids: z.productId });
      }
    } catch (e) { /* gates flag unreadable compose elsewhere */ }
  }
  return out;
}

if (require.main === module) {
  const root = process.argv[2] || path.join(__dirname, '..', '..');
  const zhcDir = process.argv[3];
  if (!zhcDir) {
    console.error('usage: pairing-productid-audit.js [repoRoot] <zhc src/devices dir>');
    process.exit(2);
  }
  const files = fs.readdirSync(zhcDir).filter((f) => f.endsWith('.ts'))
    .map((name) => ({ name, text: fs.readFileSync(path.join(zhcDir, name), 'utf8') }));
  const gaps = pairingGaps(loadDrivers(root), parseZhcPairingForms(files));
  const byDriver = {};
  for (const g of gaps) byDriver[g.driver] = (byDriver[g.driver] || 0) + 1;
  console.log(JSON.stringify({
    gapCouples: gaps.length,
    driversWithGaps: Object.keys(byDriver).length,
    topDrivers: Object.entries(byDriver).sort((a, b) => b[1] - a[1]).slice(0, 25),
    gaps,
  }, null, 1));
}

module.exports = { parseZhcPairingForms, pairingGaps, loadDrivers };

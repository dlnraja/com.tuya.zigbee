'use strict';
/**
 * P3627 - pairing productId audit, hardened P3631.
 * Homey matches manufacturerName x productId at pairing. Harvest pushes
 * historically integrated the fingerprint pid (e.g. TS0601) without the
 * commercial modelId form (e.g. ZG-204ZL, HS204ZL) attested by
 * zigbee-herdsman-converters zigbeeModel / whiteLabel, so a device
 * announcing its modelId was not recognised.
 *
 * P3631 hardening before the big lots (climate_sensor, radiator valve,
 * switches): the P3627 parser used character windows (800/2500), so
 * zigbeeModel / whiteLabel evidence could bleed from a neighbouring
 * definition, and the 553-gap ledger carried admitted false positives.
 * Rules now enforced deterministically, token-free, report-only:
 *  1. zhc files are parsed by complete definition block (brace-matched,
 *     string/comment aware); zigbeeModel, fingerprint, whiteLabel,
 *     model, vendor and description attach to their exact definition.
 *  2. A pid is only ever proposed for a driver where its
 *     manufacturerName already pre-exists (the clean P3627 lot rule).
 *  3. Class control: source description family vs driver class /
 *     capabilities / id; incoherent couples are parked with a reason,
 *     never proposed (e.g. a plug pid must not land in climate_sensor
 *     just because the mfr is also declared there).
 *  4. Multi-mfr definitions: zigbeeModel forms are not cross-multiplied
 *     over every fingerprint mfr. They attach only on a single-mfr
 *     definition or an exact mfr-suffix correlation, else parked
 *     ambiguous. WhiteLabel object entries without an explicit mfr
 *     list are not evidence for any couple.
 *  5. Every new dual-home couple and every parasite-risk addition
 *     (huge manufacturerName list or generic brand mfr, so one pid
 *     cross-multiplies into many phantom couples) is flagged
 *     review-required, never silently baselined. Lots are capped;
 *     overflow is parked. The agent layer judges, this audit only
 *     reports. Never invent a couple.
 * Ledger: data/leads/pairing-pid-gaps.json (ratchet, gaps only shrink).
 */
const fs = require('fs');
const path = require('path');

const lc = (s) => String(s || '').trim().toLowerCase();
const LOT_CAP = 40;
const PARASITE_MFR_THRESHOLD = 400;

/* ---------------- zhc definition-block parsing ---------------- */

/**
 * Brace spans of every object literal in a TS source, string, template,
 * comment and regex aware. Returns [{start, end}] sorted by start,
 * end exclusive (index after the closing brace).
 */
function objectSpans(src) {
  const spans = [];
  const stack = [];
  let i = 0;
  const n = src.length;
  let prevSignificant = '';
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1] || '';
    if (c === '/' && c2 === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && c2 === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      prevSignificant = q;
      continue;
    }
    if (c === '/' && /[(,=:[!&|?;{}]/.test(prevSignificant || '(')) {
      i++;
      let inClass = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) { i++; break; }
        else if (src[i] === '\n') break;
        i++;
      }
      while (i < n && /[a-z]/i.test(src[i])) i++;
      prevSignificant = '/';
      continue;
    }
    if (c === '{') { stack.push(i); prevSignificant = c; i++; continue; }
    if (c === '}') {
      const start = stack.pop();
      if (start !== undefined) spans.push({ start, end: i + 1 });
      prevSignificant = c; i++; continue;
    }
    if (!/\s/.test(c)) prevSignificant = c;
    i++;
  }
  return spans.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** Text of a span with nested object/array contents blanked (depth > 0). */
function topLevelText(src, span) {
  let out = '';
  let depth = 0;
  let i = span.start;
  const n = span.end;
  while (i < n) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === q) { j++; break; }
        j++;
      }
      out += depth === 1 ? src.slice(i, j) : '""';
      i = j;
      continue;
    }
    if (c === '{' || c === '[' || c === '(') { depth++; if (depth <= 2) out += c; i++; continue; }
    if (c === '}' || c === ']' || c === ')') { if (depth <= 2) out += c; depth--; i++; continue; }
    if (depth === 1) out += c;
    i++;
  }
  return out;
}

const unescapeTs = (s) => String(s).replace(/\\u([0-9a-fA-F]{4})/g,
  (_, hex) => String.fromCharCode(parseInt(hex, 16)));
const stringsIn = (text) => [...String(text || '').matchAll(/"([^"]*)"|'([^']*)'/g)]
  .map((x) => unescapeTs(x[1] !== undefined ? x[1] : x[2]));

/**
 * Parse zhc src/devices/*.ts texts into definition records.
 * A definition is the innermost object literal carrying top-level
 * fingerprint / zigbeeModel / model keys.
 */
function parseZhcDefinitions(files) {
  const definitions = [];
  for (const { name, text } of files || []) {
    const src = String(text || '');
    const spans = objectSpans(src);
    const candidates = [];
    for (const span of spans) {
      const top = topLevelText(src, span);
      if (!/(^|[{,]\s*)(fingerprint|zigbeeModel)\s*:/.test(top)) continue;
      candidates.push({ span, top });
    }
    const innermost = candidates.filter((a) => !candidates.some((b) => b !== a
      && b.span.start > a.span.start && b.span.end <= a.span.end));
    for (const { span, top } of innermost) {
      const body = src.slice(span.start, span.end);
      const line = src.slice(0, span.start).split('\n').length;
      const topStr = (key) => {
        const m = top.match(new RegExp(`${key}:\\s*"([^"]*)"`));
        return m ? m[1] : null;
      };
      const zmMatch = body.match(/zigbeeModel:\s*\[([^\]]*)\]/);
      const fingerprints = [];
      for (const m of body.matchAll(/tuya\.fingerprint\(\s*"([^"]+)"\s*,\s*\[([^\]]*)\]\s*\)/g)) {
        fingerprints.push({ pid: m[1], mfrs: stringsIn(m[2]) });
      }
      for (const m of body.matchAll(/modelID:\s*"([^"]+)"\s*,\s*manufacturerName:\s*"([^"]+)"/g)) {
        fingerprints.push({ pid: m[1], mfrs: [m[2]] });
      }
      for (const m of body.matchAll(/manufacturerName:\s*"([^"]+)"\s*,\s*modelID:\s*"([^"]+)"/g)) {
        fingerprints.push({ pid: m[2], mfrs: [m[1]] });
      }
      const whiteLabels = [];
      for (const m of body.matchAll(/tuya\.whitelabel\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"([^"]*)"\s*,\s*\[([^\]]*)\]\s*\)/g)) {
        whiteLabels.push({ vendor: m[1], model: m[2], description: m[3], mfrs: stringsIn(m[4]) });
      }
      definitions.push({
        ref: `src/devices/${name}#L${line}`,
        model: topStr('model'),
        vendor: topStr('vendor'),
        description: topStr('description'),
        zigbeeModels: zmMatch ? stringsIn(zmMatch[1]) : [],
        fingerprints,
        whiteLabels,
      });
    }
  }
  return definitions;
}

// Synthetic manufacturerNames (R16, e.g. _TZE2841000000_*) are never
// proposed. Plain brand manufacturerNames (ewelight, zbeacon) are real
// wire values: class control, not this gate, judges their couples.
const MALFORMED_MFR_RE = /_tze28[0-9a-f]1000000_/i;
const isMalformedMfr = (mfr) => !String(mfr || '').trim() || MALFORMED_MFR_RE.test(String(mfr || ''));

/**
 * Evidence Map<lc(mfr), evidence[]> from definition blocks.
 * zigbeeModel attachment: single-mfr definition, or exact suffix
 * correlation (mfr suffix ends with the zigbeeModel, NULs stripped);
 * otherwise the form is recorded ambiguous and never proposed.
 */
function evidenceFromDefinitions(definitions) {
  const evidence = new Map();
  const add = (mfr, ev) => {
    const k = lc(mfr);
    if (!evidence.has(k)) evidence.set(k, []);
    evidence.get(k).push(ev);
  };
  for (const def of definitions || []) {
    const allMfrs = [...new Set(def.fingerprints.flatMap((f) => f.mfrs))];
    for (const fp of def.fingerprints) {
      for (const mfr of fp.mfrs) {
        const forms = [];
        for (const zm of def.zigbeeModels) {
          const zmClean = lc(zm.replace(/\u0000/g, ''));
          const suffix = lc(mfr).split('_').pop();
          if (allMfrs.length === 1) forms.push({ pid: zm, attach: 'single-mfr-definition' });
          else if (zmClean && suffix.endsWith(zmClean)) forms.push({ pid: zm, attach: 'mfr-suffix-correlation' });
          else forms.push({ pid: zm, attach: 'ambiguous-multi-mfr' });
        }
        add(mfr, {
          pid: fp.pid, model: def.model, vendor: def.vendor,
          description: def.description, zigbeeModels: forms,
          ref: def.ref, kind: 'fingerprint',
        });
      }
    }
    for (const wl of def.whiteLabels) {
      for (const mfr of wl.mfrs) {
        add(mfr, {
          pid: wl.model, model: wl.model, vendor: wl.vendor,
          description: wl.description || def.description,
          zigbeeModels: [{ pid: wl.model, attach: 'whitelabel-explicit-mfr' }],
          ref: `${def.ref} whiteLabel ${wl.vendor}`, kind: 'whitelabel',
        });
      }
    }
  }
  return evidence;
}

/** Back-compat: parse zhc texts into Map<lc(mfr), evidence[]>. */
function parseZhcPairingForms(files) {
  return evidenceFromDefinitions(parseZhcDefinitions(files));
}

/* ---------------- class / family control ---------------- */

const DESCRIPTION_FAMILIES = [
  ['thermostat', /radiator valve|thermostatic radiator|heating thermostat|\bthermostat\b/i],
  ['cover', /curtain|roller shade|blind|shutter|cover motor|window covering/i],
  ['lock', /door lock|smart lock|\block\b/i],
  ['repeater', /repeater|range extender|signal booster/i],
  ['button', /scene switch|wireless (button|switch|remote)|button|remote control|\bremote\b|knob|dimmer switch/i],
  ['plug', /smart plug|\bplug\b|socket|outlet/i],
  ['switch', /wall switch|switch module|relay|gang switch|light switch|in-wall switch|\bswitch\b/i],
  ['light', /bulb|light strip|led strip|led controller|downlight|ceiling light|panel light|floodlight|\blamp\b|dimmer/i],
  ['alarm-sensor', /smoke|carbon monoxide|gas (detector|sensor)|water leak|\bflood\b/i],
  ['presence-sensor', /presence|motion sensor|occupancy|radar|human body/i],
  ['contact-sensor', /contact sensor|door\/window|door sensor|window sensor|opening sensor/i],
  ['soil-sensor', /soil|rain sensor/i],
  ['climate-sensor', /temperature and humidity|temperature\/humidity|climate|air quality|co2|voc|illuminance|lux sensor|temperature sensor|humidity sensor/i],
  ['valve', /water valve|gas valve|irrigation|sprinkler/i],
  ['fan', /\bfan\b/i],
  ['siren', /siren/i],
  ['meter', /energy meter|power meter|electricity meter/i],
  ['doorbell', /doorbell/i],
  ['sensor', /\bsensor\b/i],
];

function descriptionFamily(description) {
  const d = String(description || '');
  for (const [family, re] of DESCRIPTION_FAMILIES) if (re.test(d)) return family;
  return null;
}

function driverFamily(driver) {
  const id = lc(driver.id);
  const cls = lc(driver.class);
  const caps = new Set((driver.capabilities || []).map(lc));
  if (cls === 'thermostat' || /radiator|thermostat/.test(id)) return 'thermostat';
  if (cls === 'windowcoverings' || /curtain|cover|blind|shutter/.test(id)) return 'cover';
  if (cls === 'lock' || /lock/.test(id)) return 'lock';
  if (cls === 'light' || /bulb|light|dimmer|led/.test(id)) return 'light';
  if (cls === 'fan' || /fan/.test(id)) return 'fan';
  if (/siren/.test(id)) return 'siren';
  if (/valve/.test(id)) return 'valve';
  if (/button|remote|knob|scene/.test(id)) return 'button';
  if (cls === 'socket') return /plug|outlet/.test(id) ? 'plug' : 'switch';
  if (cls === 'sensor' || caps.size) {
    if (/soil|rain/.test(id)) return 'soil-sensor';
    if (caps.has('alarm_smoke') || caps.has('alarm_co') || /smoke|gas/.test(id)) return 'alarm-sensor';
    if (caps.has('alarm_contact') || /contact/.test(id)) return 'contact-sensor';
    if (caps.has('alarm_motion') || caps.has('alarm_human') || /presence|motion|radar/.test(id)) return 'presence-sensor';
    if (caps.has('measure_temperature') || caps.has('measure_humidity') || /climate|temp|humid/.test(id)) return 'climate-sensor';
    if (cls === 'sensor') return 'sensor';
  }
  return cls || null;
}

const SENSOR_FAMILIES = new Set(['alarm-sensor', 'presence-sensor', 'contact-sensor', 'soil-sensor', 'climate-sensor', 'sensor']);

/**
 * coherent | review | incoherent | unknown for a description family
 * landing in a driver family. Sensor subfamilies must match exactly
 * (a climate pid in a presence driver is the P3627 false-positive
 * class); plug<->switch and light<->switch are review, not proposed.
 */
function classVerdict(descFamily, drvFamily) {
  if (!descFamily || !drvFamily) return 'unknown';
  if (descFamily === drvFamily) return 'coherent';
  if (descFamily === 'sensor' && SENSOR_FAMILIES.has(drvFamily)) return 'review';
  if (SENSOR_FAMILIES.has(descFamily) && SENSOR_FAMILIES.has(drvFamily)) return 'incoherent';
  const reviewPairs = new Set(['plug|switch', 'switch|plug', 'light|switch', 'switch|light', 'valve|switch', 'switch|valve', 'meter|plug', 'plug|meter', 'meter|switch']);
  if (reviewPairs.has(`${descFamily}|${drvFamily}`)) return 'review';
  return 'incoherent';
}

const gangOf = (text) => {
  const m = String(text || '').match(/([1-4])\s*(gang|channel|button)/i)
    || String(text || '').match(/switch_([1-4])gang/i);
  return m ? Number(m[1]) : null;
};

/* ---------------- gaps + proposals ---------------- */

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
        out.push({
          id, class: c.class, capabilities: c.capabilities || [],
          mfrs: z.manufacturerName, pids: z.productId,
        });
      }
    } catch (e) { /* gates flag unreadable compose elsewhere */ }
  }
  return out;
}

/**
 * Gaps with verdicts. Hard rule: only manufacturerNames already
 * declared in the driver are ever evaluated for that driver.
 * Each missing pid carries status proposed|parked and reasons;
 * proposed entries may still be reviewRequired (dual-home/parasite).
 */
function pairingGaps(drivers, evidence) {
  const coupleHome = new Map();
  for (const d of drivers || []) {
    const pids = new Set((d.pids || []).map(lc));
    for (const mfr of new Set((d.mfrs || []).map(lc))) {
      for (const pid of pids) {
        const k = `${mfr}|${pid}`;
        if (!coupleHome.has(k)) coupleHome.set(k, []);
        coupleHome.get(k).push(d.id);
      }
    }
  }
  const gaps = [];
  for (const d of drivers || []) {
    const pidSet = new Set((d.pids || []).map(lc));
    const drvFamily = driverFamily(d);
    const genericMfr = (d.mfrs || []).some((m) => !String(m).startsWith('_'));
    const parasiteRisk = (d.mfrs || []).length > PARASITE_MFR_THRESHOLD || genericMfr;
    for (const mfr of [...new Set((d.mfrs || []).map(lc))]) {
      const attested = new Map();
      for (const ev of evidence.get(mfr) || []) {
        const forms = [{ pid: ev.pid, attach: ev.kind }, ...(ev.zigbeeModels || [])];
        for (const form of forms) {
          if (!form.pid) continue;
          const k = lc(form.pid);
          if (!attested.has(k)) {
            attested.set(k, {
              pid: form.pid, refs: [], models: new Set(), descriptions: new Set(), attach: new Set(),
            });
          }
          const a = attested.get(k);
          a.refs.push(ev.ref);
          a.attach.add(form.attach);
          if (ev.model) a.models.add(ev.model);
          if (ev.description) a.descriptions.add(ev.description);
        }
      }
      const missing = [];
      for (const a of attested.values()) {
        if (pidSet.has(lc(a.pid))) continue;
        const reasons = [];
        let status = 'proposed';
        let reviewRequired = false;
        if (isMalformedMfr(mfr)) { status = 'parked'; reasons.push('malformed-mfr'); }
        if ([...a.attach].every((x) => x === 'ambiguous-multi-mfr')) {
          status = 'parked'; reasons.push('zigbee-model-ambiguous-multi-mfr');
        }
        const descFamilies = [...new Set([...a.descriptions].map(descriptionFamily).filter(Boolean))];
        const verdicts = descFamilies.map((f) => classVerdict(f, drvFamily));
        if (verdicts.length && verdicts.every((v) => v === 'incoherent')) {
          status = 'parked'; reasons.push(`class-incoherent:${descFamilies.join('+')}->${drvFamily}`);
        } else if (!verdicts.length || verdicts.every((v) => v === 'unknown')) {
          status = 'parked'; reasons.push('class-unknown');
        } else if (verdicts.every((v) => v === 'review' || v === 'unknown')) {
          reviewRequired = true; reasons.push(`class-review:${descFamilies.join('+')}->${drvFamily}`);
        }
        const descGang = gangOf([...a.descriptions].join(' '));
        const drvGang = gangOf(d.id);
        if (descGang && drvGang && descGang !== drvGang && (drvFamily === 'switch' || drvFamily === 'button')) {
          status = 'parked'; reasons.push(`gang-mismatch:${descGang}->${drvGang}`);
        }
        const homes = (coupleHome.get(`${mfr}|${lc(a.pid)}`) || []).filter((id) => id !== d.id);
        if (homes.length) { reviewRequired = true; reasons.push(`dual-home:${homes.join(',')}`); }
        if (parasiteRisk) { reviewRequired = true; reasons.push(`parasite-risk:mfrs=${(d.mfrs || []).length}${genericMfr ? '+generic-mfr' : ''}`); }
        missing.push({
          pid: a.pid, models: [...a.models], descriptions: [...a.descriptions],
          ref: a.refs[0], status, reviewRequired, reasons,
        });
      }
      if (missing.length) gaps.push({ driver: d.id, class: d.class || null, family: drvFamily, mfr, missing });
    }
  }
  return gaps;
}

/**
 * Capped proposal lot from gaps: proposed pid couples only, in
 * deterministic order, overflow parked with reason lot-cap.
 * Report-only: applying a lot stays an agent decision with review
 * of every reviewRequired entry.
 */
function proposeCompletions(gaps, cap = LOT_CAP) {
  const lot = [];
  const overflow = [];
  const sorted = [...(gaps || [])].sort((a, b) => a.driver.localeCompare(b.driver) || a.mfr.localeCompare(b.mfr));
  for (const g of sorted) {
    for (const m of g.missing) {
      if (m.status !== 'proposed') continue;
      const entry = { driver: g.driver, mfr: g.mfr, pid: m.pid, reviewRequired: m.reviewRequired, reasons: m.reasons, ref: m.ref };
      if (lot.length < cap) lot.push(entry);
      else overflow.push({ ...entry, status: 'parked', reasons: [...m.reasons, `lot-cap:${cap}`] });
    }
  }
  return { lot, overflow, cap };
}

function auditPairing(drivers, evidence) {
  const gaps = pairingGaps(drivers, evidence);
  const byDriver = {};
  const reasonHistogram = {};
  let missingPidCouples = 0;
  let proposedPidCouples = 0;
  let parkedPidCouples = 0;
  let reviewPidCouples = 0;
  let proposedGapCouples = 0;
  for (const g of gaps) {
    byDriver[g.driver] = (byDriver[g.driver] || 0) + 1;
    if (g.missing.some((m) => m.status === 'proposed')) proposedGapCouples++;
    for (const m of g.missing) {
      missingPidCouples++;
      if (m.status === 'proposed') proposedPidCouples++; else parkedPidCouples++;
      if (m.reviewRequired) reviewPidCouples++;
      for (const r of m.reasons) {
        const key = r.split(':')[0];
        reasonHistogram[key] = (reasonHistogram[key] || 0) + 1;
      }
    }
  }
  return {
    gapCouples: gaps.length,
    proposedGapCouples,
    driversWithGaps: Object.keys(byDriver).length,
    missingPidCouples,
    proposedPidCouples,
    parkedPidCouples,
    reviewPidCouples,
    reasonHistogram,
    topDrivers: Object.entries(byDriver).sort((a, b) => b[1] - a[1]).slice(0, 25),
    gaps,
  };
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
  const audit = auditPairing(loadDrivers(root), parseZhcPairingForms(files));
  const { lot, overflow } = proposeCompletions(audit.gaps);
  console.log(JSON.stringify({ ...audit, lotCap: LOT_CAP, lotSize: lot.length, lotOverflow: overflow.length, lot }, null, 1));
}

module.exports = {
  parseZhcDefinitions, evidenceFromDefinitions, parseZhcPairingForms,
  pairingGaps, proposeCompletions, auditPairing, loadDrivers,
  descriptionFamily, driverFamily, classVerdict, isMalformedMfr, LOT_CAP,
};

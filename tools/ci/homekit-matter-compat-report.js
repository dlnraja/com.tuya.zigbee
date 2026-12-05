#!/usr/bin/env node
'use strict';
/*
 * Apple Home (HomeKit) + Siri compatibility report, per driver, per branch.
 *
 * WHY: Homey shows its devices in Apple Home through (a) the official Matter Bridge app and
 * (b) the community HomeKitty app. Both read the Homey device CLASS (or the virtual class the
 * user picked) plus STANDARD capability ids; custom capabilities, sub-capabilities (onoff.gang2)
 * and non-standard values are not turned into Apple Home services. This report lists the drivers
 * whose manifest hides something from them. It is read-only; fixes are made by hand, additively.
 *
 * Sources: data/matter-bridge-mapping.json (Athom com.athom.matter-bridge, GPL-3.0, own words),
 * robertklep/name.klep.homekitty lib/maps/*.js (read only), support.homey.app/hc/en-us/articles/26204255659676,
 * homey.app/en-us/wiki/apple-homekit-with-homey/ . No code copied.
 *
 * Usage:
 *   node tools/ci/homekit-matter-compat-report.js                       # summary of the working tree
 *   node tools/ci/homekit-matter-compat-report.js --json
 *   node tools/ci/homekit-matter-compat-report.js --branches=master,stable-v5,bastien-home --write-doc   (git refs)
 *   node tools/ci/homekit-matter-compat-report.js --roots=master=/path/a,stable-v5=/path/b --write-doc    (working trees)
 *   node tools/ci/homekit-matter-compat-report.js --write-allowlist     # rewrite the regression allowlist
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const MAPPING = require(path.join(ROOT, 'data', 'matter-bridge-mapping.json'));
const ALLOWLIST_FILE = path.join(ROOT, 'data', 'homekit-matter-compat-allowlist.json');
const DOC_FILE = path.join(ROOT, 'docs', 'knowledge', 'HOMEKIT_MATTER_COMPAT.md');

const CATEGORIES = {
  CLASS_OTHER: 'class "other" (Apple Home only gets a generic switch, or nothing)',
  CLASS_WRONG: 'class does not match what the standard capabilities say the device is',
  CUSTOM_CORE: 'core function only on a custom capability (no standard twin)',
  RANGE: 'standard capability with a non-standard range / unit / value',
  BATTERY: 'battery capabilities inconsistent',
  MULTIGANG: 'multi-gang without a standard base onoff',
  NOT_BRIDGED: 'class + standard capabilities give no Matter Bridge mapping',
  CLASS_HIDES: 'class hides bridge-mappable standard capabilities',
};
// Categories the CI guard treats as "fails on any NEW occurrence". Others are listed for information only.
const GUARDED = ['CLASS_OTHER', 'CLASS_WRONG', 'CUSTOM_CORE', 'RANGE', 'MULTIGANG', 'BATTERY'];

const COVER_CLASSES = ['windowcoverings', 'curtain', 'blinds', 'shutterblinds', 'sunshade'];
const THERMO_CLASSES = ['thermostat', 'heater', 'heatpump', 'airconditioning'];
const THERMO_MODES = ['off', 'heat', 'cool', 'auto'];
const COVER_STATES = ['up', 'idle', 'down'];
// custom capability -> standard capability that would carry the same meaning in Apple Home
const CUSTOM_TWIN = {
  alarm_human: 'alarm_motion', onoff_1: 'onoff', onoff_2: 'onoff', onoff_3: 'onoff',
  hvac_system_mode: 'thermostat_mode', tuya_battery_low: 'alarm_battery',
};
// Inferred device type from the driver id (only used when no capability decides)
const NAME_HINTS = [
  [/(^|_)(bulb|light|led|rgb|rgbw|cct|strip|lamp|spot)(_|$)/, 'light'],
  [/(^|_)(plug|socket|outlet|switch)(_|$)/, 'socket'],
  [/(^|_)(fan)(_|$)/, 'fan'],
  [/(^|_)(lock)(_|$)/, 'lock'],
  [/(^|_)(curtain|blind|blinds|shutter|roller|cover)(_|$)/, 'cover'],
  [/(^|_)(thermostat|trv|radiator)(_|$)/, 'thermo'],
];

function readJsonSafe(txt) { try { return JSON.parse(txt); } catch { return null; } }

function sysCaps() {
  try { return new Set(Object.keys(require('homey-lib').getCapabilities())); } catch { return null; }
}
function sysClasses() {
  try { return new Set(Object.keys(require('homey-lib').getDeviceClasses())); } catch { return null; }
}

function gitOut(args, root, opts = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
}

/** Load every driver compose either from the working tree or from a git ref (origin/<branch> else <branch>). */
function loadManifests({ root = ROOT, ref = null } = {}) {
  const out = {};
  if (!ref) {
    const dir = path.join(root, 'drivers');
    for (const id of fs.readdirSync(dir).sort()) {
      const f = path.join(dir, id, 'driver.compose.json');
      if (!fs.existsSync(f)) { continue; }
      out[id] = readJsonSafe(fs.readFileSync(f, 'utf8'));
    }
    return out;
  }
  let r = ref;
  try { gitOut(['rev-parse', '--verify', '-q', `origin/${ref}`], root); r = `origin/${ref}`; } catch { /* local ref */ }
  const ids = gitOut(['ls-tree', '--name-only', `${r}:drivers`], root).split('\n').filter(Boolean).sort();
  const batch = ids.map((id) => `${r}:drivers/${id}/driver.compose.json`).join('\n') + '\n';
  const raw = execFileSync('git', ['cat-file', '--batch'], { cwd: root, input: batch, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  // cat-file --batch prints "<sha> blob <size>\n<content>\n" (size in bytes); parse using a Buffer for exact lengths
  const buf = Buffer.from(raw, 'utf8');
  let pos = 0; let i = 0;
  while (pos < buf.length && i < ids.length) {
    const nl = buf.indexOf(0x0a, pos);
    const head = buf.slice(pos, nl).toString('utf8');
    pos = nl + 1;
    const m = head.match(/^[0-9a-f]+ blob (\d+)$/);
    if (!m) { i++; continue; } // "<name> missing"
    const size = Number(m[1]);
    out[ids[i]] = readJsonSafe(buf.slice(pos, pos + size).toString('utf8'));
    pos += size + 1; i++;
  }
  return out;
}

const capId = (c) => (typeof c === 'string' ? c : c && c.id);
const baseOf = (c) => String(c).split('.')[0];

function auditDriver(id, compose, sys, classes) {
  const f = []; // { cat, msg }
  const add = (cat, msg) => f.push({ cat, msg });
  if (!compose) { add('RANGE', 'invalid JSON'); return { driver: id, class: '?', findings: f }; }
  const cls = String(compose.class || '');
  const caps = (Array.isArray(compose.capabilities) ? compose.capabilities : []).map(capId).filter(Boolean);
  const has = (c) => caps.includes(c);
  const hasAny = (...cs) => cs.some(has);
  const opts = compose.capabilitiesOptions || {};
  const isStd = (c) => (sys ? sys.has(baseOf(c)) : !/^tuya_/.test(c));
  if (classes && cls && !classes.has(cls)) { add('CLASS_WRONG', `invalid class "${cls}"`); }

  // ---- expected device family from standard capabilities (decisive), else from the id
  let expect = null;
  if (hasAny('windowcoverings_set', 'windowcoverings_state', 'windowcoverings_tilt_set')) { expect = 'cover'; }
  else if (has('locked')) { expect = 'lock'; }
  else if (hasAny('light_hue', 'light_saturation', 'light_temperature')) { expect = 'light'; }
  else if (has('target_temperature') && hasAny('thermostat_mode', 'measure_temperature') && !has('measure_humidity')) { expect = 'thermo'; }
  else if (!hasAny('onoff', 'dim', 'target_temperature', 'locked') && caps.some((c) => /^(alarm_|measure_)/.test(c))
    && !/(^|_)(remote|button|siren|doorbell|valve|feeder|meter)(_|$)/.test(id)) { expect = 'sensor'; }
  else {
    for (const [re, t] of NAME_HINTS) { if (re.test(id)) { expect = t; break; } }
    if (expect === 'socket' && !has('onoff')) { expect = null; }
    if (expect === 'light' && !has('dim') && !has('onoff')) { expect = null; }
  }
  const okClass = {
    cover: COVER_CLASSES, lock: ['lock'], light: ['light'], thermo: THERMO_CLASSES, sensor: ['sensor'],
    fan: ['fan', 'airpurifier', 'airtreatment'], socket: ['socket', 'light', 'fan', 'heater', 'thermostat', 'airconditioning', 'kettle', 'airpurifier', 'humidifier', 'dehumidifier', 'coffeemachine', 'vacuumcleaner', 'speaker', 'tv', 'amplifier', 'sprinkler', 'watervalve', 'pump', 'waterheater', 'evcharger', 'diffuser', 'faucet'],
  };
  if (cls === 'other') {
    add('CLASS_OTHER', expect ? `looks like a ${expect}` : 'no standard type inferred');
  } else if (expect && okClass[expect] && !okClass[expect].includes(cls)) {
    // sensors with a lock/cover class etc. Buttons/remotes never wrong for a "socket" name hint (wireless switches).
    const soft = (expect === 'socket' && ['button', 'remote', 'sensor', 'doorbell'].includes(cls))
      || (expect === 'sensor' && ['button', 'remote', 'doorbell', 'homealarm', 'smokealarm', 'garagedoor', 'camera', 'siren'].includes(cls))
      || (expect === 'light' && ['socket', 'fan'].includes(cls) && !hasAny('light_hue', 'light_saturation', 'light_temperature'))
      || (expect === 'light' && cls === 'fan') // ceiling fan with a light: the fan class keeps onoff bridged
      || (expect === 'thermo' && ['kettle', 'fan', 'airpurifier', 'humidifier', 'dehumidifier', 'waterheater', 'boiler', 'coffeemachine', 'sprinkler'].includes(cls))
      || (expect === 'fan' && ['socket', 'light'].includes(cls));
    if (!soft) { add('CLASS_WRONG', `class "${cls}" but standard capabilities say ${expect}`); }
  }

  // ---- core function only on a custom capability
  for (const c of caps) {
    const b = baseOf(c);
    if (isStd(c)) { continue; }
    if (Object.prototype.hasOwnProperty.call(CUSTOM_TWIN, b) && CUSTOM_TWIN[b] && !has(CUSTOM_TWIN[b])) {
      add('CUSTOM_CORE', `${c} has no standard twin ${CUSTOM_TWIN[b]}`);
    }
  }
  // main function expected but only sub-capabilities (not bridged by Matter Bridge) -> multigang
  const subs = (b) => caps.filter((c) => c.startsWith(`${b}.`));
  if (subs('onoff').length && !has('onoff')) { add('MULTIGANG', `${subs('onoff').join(', ')} without base onoff`); }
  if (subs('dim').length && !hasAny('dim', 'onoff')) { add('MULTIGANG', `${subs('dim').join(', ')} without base dim/onoff`); }
  for (const b of ['windowcoverings_set', 'windowcoverings_state']) {
    if (subs(b).length && !hasAny(b)) { add('MULTIGANG', `${subs(b).join(', ')} without base ${b}`); }
  }
  // custom numbered onoff (onoff_1..)
  if (caps.some((c) => /^onoff_\d+$/.test(c)) && !has('onoff')) { add('MULTIGANG', 'onoff_N custom without base onoff'); }

  // ---- non-standard ranges / units / values
  for (const [k, o] of Object.entries(opts)) {
    if (!o || typeof o !== 'object') { continue; }
    const b = baseOf(k); const exact = k === b;
    const min = o.min; const max = o.max;
    const bad = (m) => add('RANGE', `${k}: ${m}`);
    if (exact && ['dim', 'windowcoverings_set', 'windowcoverings_tilt_set', 'light_hue', 'light_saturation', 'light_temperature'].includes(b)) {
      if ((min !== undefined && min !== 0) || (max !== undefined && max !== 1)) {
        if (!(b === 'dim' && min !== undefined && min > 0 && min < 0.5 && (max === undefined || max === 1))) { bad(`range ${min}..${max} (standard 0..1)`); }
      }
    }
    if (exact && b === 'measure_battery' && ((min !== undefined && min !== 0) || (max !== undefined && max !== 100))) { bad(`range ${min}..${max} (standard 0..100)`); }
    if (exact && b === 'measure_humidity' && ((min !== undefined && min < 0) || (max !== undefined && max > 100))) { bad(`range ${min}..${max} (0..100)`); }
    if (exact && b === 'measure_battery' && o.units && JSON.stringify(o.units).replace(/[^%]/g, '') === '') { bad('unit is not %'); }
    if (exact && b === 'windowcoverings_state' && Array.isArray(o.values)) {
      const extra = o.values.map((v) => (v && v.id)).filter((v) => !COVER_STATES.includes(v));
      if (extra.length) { bad(`values beyond up/idle/down: ${extra.join(',')}`); }
    }
    if (exact && b === 'thermostat_mode' && Array.isArray(o.values)) {
      const ids = o.values.map((v) => (v && v.id));
      if (!ids.some((v) => THERMO_MODES.includes(v))) { bad(`values ${ids.join(',')} contain none of off/heat/cool/auto (Matter Bridge skips the device)`); }
      else if (!ids.includes('off') && !ids.includes('auto')) { bad(`values ${ids.join(',')} without off (Siri "turn off" has no target)`); }
    }
    if (exact && b === 'target_temperature' && min !== undefined && max !== undefined && !(min < max)) { bad(`range ${min}..${max} invalid`); }
  }
  if (caps.includes('thermostat_mode') && THERMO_CLASSES.includes(cls) && !opts.thermostat_mode) {
    // default Homey enum (off, heat, cool, auto) is bridged; nothing to report
  }

  // ---- battery consistency
  const batteries = compose.energy && Array.isArray(compose.energy.batteries) ? compose.energy.batteries : null;
  if (has('measure_battery') && !batteries) { add('BATTERY', 'measure_battery without energy.batteries (Homey shows no battery type)'); }
  if (batteries && batteries.length && !hasAny('measure_battery', 'alarm_battery')) { add('BATTERY', 'energy.batteries declared but no measure_battery/alarm_battery'); }
  if (has('alarm_battery') && !has('measure_battery') && !batteries) { add('BATTERY', 'alarm_battery without energy.batteries'); }

  // ---- bridge mapping (derived from data/matter-bridge-mapping.json)
  let mapped = MAPPING.classes[cls];
  if (mapped && mapped.sameAs) { mapped = MAPPING.classes[mapped.sameAs]; }
  const mappedCaps = Object.keys(mapped ? mapped.capabilities : MAPPING.default.capabilities);
  const matter = caps.filter((c) => mappedCaps.includes(c));
  const hidden = caps.filter((c) => !mappedCaps.includes(c) && Object.values(MAPPING.classes).some((k) => Object.keys((k.sameAs ? MAPPING.classes[k.sameAs] : k).capabilities || {}).includes(c))
    && !(c === 'measure_battery' || c === 'alarm_battery'));
  if (!matter.length && !['button', 'remote'].includes(cls)) { add('NOT_BRIDGED', `no mapped capability for class "${cls}"`); }
  if (hidden.length) { add('CLASS_HIDES', `class "${cls}" hides ${hidden.join(', ')}`); }
  return { driver: id, class: cls, expect, matter, findings: f };
}

/** Literal out-of-range writes into standard 0..1 capabilities (e.g. setCapabilityValue('windowcoverings_set', 100)). */
function scanCodeRanges({ root = ROOT, ref = null } = {}) {
  const src = "(setCapabilityValue|safeSetCapabilityValue)\\(\\s*['\"](windowcoverings_set|windowcoverings_tilt_set|dim|light_hue|light_saturation|light_temperature)['\"],\\s*(1\\.[0-9]*[1-9]|[2-9][0-9]*(\\.[0-9]+)?|1[0-9]+)\\s*[,)]";
  const hits = {};
  const push = (id, where) => { (hits[id] = hits[id] || []).push(where); };
  if (ref) {
    let r = ref; try { gitOut(['rev-parse', '--verify', '-q', `origin/${ref}`], root); r = `origin/${ref}`; } catch { /* local */ }
    let out = ''; try { out = gitOut(['grep', '-nE', src, r, '--', 'drivers'], root); } catch { out = ''; }
    for (const line of out.split('\n').filter(Boolean)) {
      const m = line.slice(r.length + 1).match(/^drivers\/([^/]+)\/([^:]+):(\d+):/);
      if (m) { push(m[1], `${m[2]}:${m[3]}`); }
    }
    return hits;
  }
  const re = new RegExp(src);
  const dir = path.join(root, 'drivers');
  for (const id of fs.readdirSync(dir)) {
    const d = path.join(dir, id);
    let files = []; try { files = fs.readdirSync(d).filter((x) => x.endsWith('.js')); } catch { continue; }
    for (const f of files) {
      fs.readFileSync(path.join(d, f), 'utf8').split('\n').forEach((l, i) => { if (re.test(l)) { push(id, `${f}:${i + 1}`); } });
    }
  }
  return hits;
}

function auditAll(manifests, sys, classes, codeHits = {}) {
  return Object.entries(manifests).map(([id, c]) => {
    const r = auditDriver(id, c, sys, classes);
    for (const where of codeHits[id] || []) { r.findings.push({ cat: 'RANGE', msg: `code writes a value above 1 into a 0..1 capability (${where})` }); }
    return r;
  });
}

function summarize(rows) {
  const byCat = Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, 0]));
  for (const r of rows) { for (const c of new Set(r.findings.map((x) => x.cat))) { byCat[c]++; } }
  return { drivers: rows.length, flagged: rows.filter((r) => r.findings.length).length, byCat };
}

function allowlistFrom(rows) {
  const out = {};
  for (const r of rows) {
    const cats = [...new Set(r.findings.map((x) => x.cat))].filter((c) => GUARDED.includes(c)).sort();
    if (cats.length) { out[r.driver] = cats; }
  }
  return out;
}

function renderDoc(perBranch, mainBranch) {
  const L = [];
  L.push('# Apple Home (HomeKit) + Siri compatibility of the drivers');
  L.push('');
  L.push('Generated by `node tools/ci/homekit-matter-compat-report.js --branches=master,stable-v5,bastien-home --write-doc` (read-only scan of every `driver.compose.json`). Do not edit by hand.');
  L.push('');
  L.push('## How Apple Home sees a Homey device');
  L.push('');
  L.push('- **Matter Bridge** (official Athom app, Homey Pro 2023+ / mini / self-hosted): one Matter node per Homey device, chosen from the device **class** (or the virtual class the user set) and **exact standard capability ids**. Sub-capabilities (`onoff.gang2`, `dim.valve`) and custom capabilities are never bridged. Anything else than the listed classes falls back to an on/off plug when a base `onoff` exists. Source: [support article](https://support.homey.app/hc/en-us/articles/26204255659676), [Homey wiki](https://homey.app/en-us/wiki/apple-homekit-with-homey/), [Matter coverage 13.5.3](https://community.homey.app/t/current-state-of-matter-in-homey-overview-of-whats-supported-compared-to-the-full-matter-spec/161178), `data/matter-bridge-mapping.json`.');
  L.push('- **HomeKitty** (community app, also Homey Pro 2016-2019): maps class + capabilities to HomeKit services (`robertklep/name.klep.homekitty`, `lib/maps`). It also accepts class `other` for windowcoverings with `windowcoverings_set`, and class `sensor`/`other` for contact, motion, occupancy, temperature, humidity, smoke, CO, battery. It normalises sub-capabilities (`onoff.gang1` counts as `onoff`) and reads only capabilities visible in the device UI.');
  L.push('');
  L.push('| Homey class | Matter Bridge (Apple Home) | Standard capabilities used | HomeKitty service |');
  L.push('|---|---|---|---|');
  L.push('| `socket` | On/Off plug-in unit | onoff, measure_power | Outlet |');
  L.push('| `light` | On/off, dimmable, colour-temperature or extended-colour light | onoff, dim, light_hue + light_saturation, light_temperature, light_mode | Lightbulb (+ Adaptive Lighting) |');
  L.push('| `windowcoverings`, `curtain`, `blinds`, `shutterblinds`, `sunshade` | Window covering (lift; position inverted) | windowcoverings_set (else windowcoverings_state up/idle/down) | Window covering (set / state / tilt via windowcoverings_tilt_set) |');
  L.push('| `thermostat`, `heater`, `heatpump`, `airconditioning` | Thermostat / room A/C | target_temperature, measure_temperature, thermostat_mode (off/heat/cool/auto), measure_humidity | Thermostat / HeaterCooler |');
  L.push('| `lock` | Door lock | locked | Lock mechanism |');
  L.push('| `sensor` | One endpoint per measurement: temperature, humidity, light, occupancy (alarm_motion, alarm_occupancy), contact (alarm_contact), smoke/CO alarm, air quality (co2, pm25, pm10) | measure_temperature, measure_humidity, measure_luminance, alarm_motion, alarm_contact, alarm_smoke, measure_co, measure_co2, measure_pm25, measure_pm10 | Motion / contact / leak (alarm_water) / smoke / CO / temperature / humidity / light / battery sensors |');
  L.push('| `fan`, `airpurifier`, `button`, `remote`, `garagedoor`, `doorbell`, `siren`, `other`... | On/off plug only (base `onoff`), else not bridged | onoff | Fan (onoff + fan_speed/dim), garage door, doorbell, switch/button services |');
  L.push('');
  L.push('Never bridged by Matter Bridge: `alarm_water`, `alarm_co`, `alarm_gas`, `alarm_tamper`, `alarm_battery`, `measure_battery`, energy meters, garage door state, buttons. Those stay in Homey Flows (HomeKitty does map leak, tamper and battery).');
  L.push('');
  L.push('## Totals per branch');
  L.push('');
  const cats = Object.keys(CATEGORIES);
  L.push(`| Branch | Drivers | Flagged | ${cats.join(' | ')} |`);
  L.push(`|---|---|---|${cats.map(() => '---').join('|')}|`);
  for (const [b, rows] of Object.entries(perBranch)) {
    const s = summarize(rows);
    L.push(`| ${b} | ${s.drivers} | ${s.flagged} | ${cats.map((c) => s.byCat[c]).join(' | ')} |`);
  }
  L.push('');
  for (const c of cats) { L.push(`- **${c}**: ${CATEGORIES[c]}${GUARDED.includes(c) ? ' (guarded by CI: new occurrences fail)' : ' (information only)'}`); }
  L.push('');
  L.push(`## Flagged drivers (${mainBranch})`);
  L.push('');
  L.push('| Driver | Class | Categories | Detail |');
  L.push('|---|---|---|---|');
  const esc = (s) => String(s).replace(/\|/g, '/');
  for (const r of perBranch[mainBranch].filter((x) => x.findings.some((y) => GUARDED.includes(y.cat)))) {
    const fs_ = r.findings.filter((y) => GUARDED.includes(y.cat));
    const cs = [...new Set(fs_.map((x) => x.cat))].join(', ');
    L.push(`| \`${r.driver}\` | ${r.class} | ${cs} | ${esc(fs_.map((x) => x.msg).join('; ')).slice(0, 220)} |`);
  }
  L.push('');
  L.push(`### Information only (${mainBranch}): not bridged / class hides standard capabilities`);
  L.push('');
  L.push('| Class | NOT_BRIDGED | CLASS_HIDES (hidden standard capability: drivers) |');
  L.push('|---|---|---|');
  const byClass = {};
  for (const r of perBranch[mainBranch]) {
    const o = (byClass[r.class] = byClass[r.class] || { nb: [], hid: {} });
    if (r.findings.some((y) => y.cat === 'NOT_BRIDGED')) { o.nb.push(r.driver); }
    for (const y of r.findings.filter((z) => z.cat === 'CLASS_HIDES')) {
      for (const c of y.msg.replace(/^.* hides /, '').split(', ')) { o.hid[c] = (o.hid[c] || 0) + 1; }
    }
  }
  for (const [cl, o] of Object.entries(byClass).sort()) {
    if (!o.nb.length && !Object.keys(o.hid).length) { continue; }
    const nb = o.nb.length ? `${o.nb.length}: ${o.nb.slice(0, 6).map((d) => `\`${d}\``).join(', ')}${o.nb.length > 6 ? ', ...' : ''}` : '0';
    const hid = Object.entries(o.hid).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} (${n})`).join(', ') || '-';
    L.push(`| ${cl} | ${nb} | ${hid} |`);
  }
  L.push('');
  L.push('## Review decisions (P3510)');
  L.push('');
  L.push('- **Fixed**: `hybrid_light_windowcoverings` flow actions wrote `100` / `0..100` into `windowcoverings_set` (a 0..1 capability, the write threw and was swallowed); they now write `1` and `position / 100`.');
  L.push('- **Class `other` kept** (35): generic/fallback drivers (the real device type is unknown at pairing, a stricter class such as `sensor` would hide `onoff` from the bridge), sirens, valves and feeders (the bridge default already exposes their base `onoff` as an on/off plug-in unit, so `siren`/`watervalve` would add nothing for Apple Home), repeaters and IR blasters. A class change only applies to new pairings and `setClass` on existing devices would break Flows (see `docs/rules/ECOSYSTEM_AUDIT_2026-10-04.md`).');
  L.push('- **Custom capability without twin kept**: `hvac_system_mode` (cool/heat/fan_only/dry is not the Matter `off/heat/cool/auto`; a `thermostat_mode` mirror needs device code and a hardware test), `onoff_1..3` on the placeholder driver `sr_zs_switch` (generic manufacturer names only, no real device), 8-channel heating controllers (`onoff.l1..l8` / `onoff.z1..z8`: a base `onoff` would mean "all zones", not proven wanted).');
  L.push('- **Not changed on purpose**: irrigation valves (a base `onoff` mirror would let "turn everything off/on" by voice open water valves), `dim.valve` sub-capabilities, `onoff` on thermostat-class drivers (hidden by the bridge but the setpoint and mode are still bridged), placeholder `_needs_device_assignment` drivers.');
  L.push('- **Stable-only BATTERY entries**: mains drivers that still declare `energy.batteries` without a battery capability; harmless for Apple Home, left alone (reliability-only branch).');
  L.push('');
  const only = Object.keys(perBranch).filter((b) => b !== mainBranch);
  if (only.length) {
    L.push('## Drivers flagged on another branch but not on ' + mainBranch);
    L.push('');
    for (const b of only) {
      const mainSet = new Set(perBranch[mainBranch].filter((r) => r.findings.some((y) => GUARDED.includes(y.cat))).map((r) => r.driver));
      const extra = perBranch[b].filter((r) => r.findings.some((y) => GUARDED.includes(y.cat)) && !mainSet.has(r.driver)).map((r) => r.driver);
      L.push(`- ${b}: ${extra.length ? extra.map((d) => `\`${d}\``).join(', ') : 'none'}`);
    }
    L.push('');
  }
  return L.join('\n') + '\n';
}

function run({ root = ROOT, ref = null } = {}) {
  return auditAll(loadManifests({ root, ref }), sysCaps(), sysClasses(), scanCodeRanges({ root, ref }));
}

module.exports = { CATEGORIES, GUARDED, auditDriver, auditAll, loadManifests, summarize, allowlistFrom, renderDoc, run, ALLOWLIST_FILE, DOC_FILE };

if (require.main === module) {
  const arg = (n) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.split('=')[1] : null; };
  const branches = arg('branches') ? arg('branches').split(',') : null;
  const roots = arg('roots') ? arg('roots').split(',').map((x) => x.split(/=(.*)/s)) : null; // name=/path (working trees)
  const perBranch = {};
  if (roots) { for (const [n, p] of roots) { perBranch[n] = run({ root: p }); } }
  else if (branches) { for (const b of branches) { perBranch[b] = run({ ref: b }); } }
  else { perBranch.worktree = run(); }
  const main = Object.keys(perBranch)[0];
  if (process.argv.includes('--json')) { process.stdout.write(`${JSON.stringify(perBranch[main], null, 1)}\n`); }
  else {
    for (const [b, rows] of Object.entries(perBranch)) {
      const s = summarize(rows);
      console.log(`[homekit-matter] ${b}: drivers=${s.drivers} flagged=${s.flagged} ${Object.entries(s.byCat).map(([k, v]) => `${k}=${v}`).join(' ')}`);
    }
  }
  if (process.argv.includes('--write-doc')) { fs.writeFileSync(DOC_FILE, renderDoc(perBranch, main)); console.log(`wrote ${path.relative(ROOT, DOC_FILE)}`); }
  if (process.argv.includes('--write-allowlist')) {
    const rows = perBranch.worktree || run();
    fs.writeFileSync(ALLOWLIST_FILE, `${JSON.stringify({
      $comment: 'Current exceptions for test/critical/p3510-homekit-matter-compat.test.js. A driver may only LOSE entries here (fix it); a new driver or a new category fails the guard. Regenerate with tools/ci/homekit-matter-compat-report.js --write-allowlist only after a review.',
      drivers: allowlistFrom(rows),
    }, null, 1)}\n`);
    console.log(`wrote ${path.relative(ROOT, ALLOWLIST_FILE)}`);
  }
}

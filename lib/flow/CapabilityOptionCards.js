'use strict';

/**
 * P3572 - "Change a display option of a capability" Flow action (per-device capability options).
 *
 * WHY: users can not change decimals, units, Insights logging or the Flow tag of a capability from the
 * Homey app (e.g. a clamp shows 3 decimals, a TRV floods Insights, a "tuya_dp_raw" tag clutters the tag
 * list). The Homey SDK documents these as capability options (title, preventInsights, preventTag for all
 * capabilities; units and decimals for number capabilities): apps.developer.homey.app/the-basics/devices/capabilities.
 *
 * Idea: Device Capabilities app by Arie J. Godschalk (Qluster-IT/nl.qluster-it.DeviceCapabilities, forum
 * topic 43287): per-capability CreateInsights / CreateTag / decimals / units settings of its virtual devices.
 * That repo is GPL-3.0 and this app is MIT: clean-room, no code copied, only the public SDK options.
 *
 * Safety:
 *  - Merged write ({...current, [key]: value}); only when the value differs (setCapabilityOptions is
 *    "expensive" per the SDK reference and re-initialises the device's Flow cards).
 *  - No capability id, class or value change: Apple Home / Siri mapping is untouched. Units are a label only,
 *    the value is not converted (said in the card hint).
 *  - Decimals 0..4, units max 12 chars, insights/tag on|off; empty value = reset to the option before the first change.
 *  - Reset verified by reading back (merge vs replace semantics), like P3572 title reset.
 *  - Flow decimals / units take precedence over P3578 display rules; an empty reset reveals the active rule.
 *  - Kept in store p3572_cap_opts and re-applied at init; HomeyCapabilityUx (P2553) respects a user Insights choice.
 */

const { GenericDeviceCards } = require('./GenericDeviceCards');
const { capabilityList } = require('./CapabilityValueCards');
const { readOptions, readStore, sameTitle } = require('./CapabilityTitleCards');

const { coordinate, activeRuleOption } = require('../intelligence/CapabilityOptionsSync');

const STORE_KEY = 'p3572_cap_opts';
const MAX_CAPS = 32;
const MAX_UNITS = 12;
const OPTIONS = { decimals: 'decimals', units: 'units', insights: 'preventInsights', tag: 'preventTag' };
const NUMERIC_PREFIX = /^(measure_|meter_|target_|dim$|dim\.|volume_set|windowcoverings_set|light_temperature|light_hue|light_saturation)/;

const MSG = {
  no_capability: { en: 'This device has no "{cap}" capability', fr: 'Cet appareil n\'a pas la capacit\u00e9 \u00ab {cap} \u00bb', nl: 'Dit apparaat heeft geen capaciteit "{cap}"', de: 'Dieses Ger\u00e4t hat keine F\u00e4higkeit "{cap}"' },
  bad_option: { en: 'Unknown option "{option}"', fr: 'Option inconnue \u00ab {option} \u00bb', nl: 'Onbekende optie "{option}"', de: 'Unbekannte Option "{option}"' },
  not_numeric: { en: '"{cap}" is not a number, decimals and units do not apply', fr: '\u00ab {cap} \u00bb n\'est pas un nombre : d\u00e9cimales et unit\u00e9s ne s\'appliquent pas', nl: '"{cap}" is geen getal, decimalen en eenheden gelden niet', de: '"{cap}" ist keine Zahl, Dezimalen und Einheiten gelten nicht' },
  bad_value: { en: '"{value}" is not valid for {option}', fr: '\u00ab {value} \u00bb n\'est pas valide pour {option}', nl: '"{value}" is niet geldig voor {option}', de: '"{value}" ist nicht g\u00fcltig f\u00fcr {option}' },
  too_many: { en: 'Too many customised capabilities on this device (max {max})', fr: 'Trop de capacit\u00e9s personnalis\u00e9es sur cet appareil (max {max})', nl: 'Te veel aangepaste capaciteiten op dit apparaat (max {max})', de: 'Zu viele angepasste F\u00e4higkeiten auf diesem Ger\u00e4t (max {max})' },
  no_api: { en: 'This device can not be customised', fr: 'Cet appareil ne peut pas \u00eatre personnalis\u00e9', nl: 'Dit apparaat kan niet worden aangepast', de: 'Dieses Ger\u00e4t kann nicht angepasst werden' },
};

function argId(a) { return a && typeof a === 'object' ? a.id : a; }
function fail(code, params) { return Object.assign(new Error(code), { code, params }); }

function isNumericCap(device, cap) {
  try { if (typeof device.getCapabilityValue(cap) === 'number') {return true;} } catch (_e) { /* fall through */ }
  return NUMERIC_PREFIX.test(String(cap));
}

/** Pure: parse the typed value for one option. undefined = reset, throws on invalid. */
function parseValue(option, raw) {
  const s = raw === null || raw === undefined ? '' : String(raw).trim();
  if (s === '') {return undefined;}
  if (option === 'decimals') {
    const n = Number(s.replace(',', '.'));
    if (!Number.isInteger(n) || n < 0 || n > 4) {throw fail('bad_value', { value: s, option });}
    return n;
  }
  if (option === 'units') {
    let out = '';
    for (const ch of s) {const c = ch.charCodeAt(0); if (c >= 32 && c !== 127) {out += ch;}}
    out = out.trim().slice(0, MAX_UNITS);
    if (!out) {throw fail('bad_value', { value: s, option });}
    return { en: out };
  }
  const v = s.toLowerCase();
  const on = ['on', 'true', '1', 'yes', 'oui', 'aan', 'an', 'ja'].includes(v);
  const off = ['off', 'false', '0', 'no', 'non', 'uit', 'aus', 'nee', 'nein'].includes(v);
  if (!on && !off) {throw fail('bad_value', { value: s, option });}
  return !on; // option is "prevent": insights on = preventInsights false
}

/** Booleans whose SDK default is false: a stuck key can be set back to the default safely. */
const BOOL_DEFAULT = { preventInsights: false, preventTag: false };

async function resetOption(device, cap, key, entry) {
  const base = readOptions(device, cap);
  if (entry.orig !== null && entry.orig !== undefined) {
    if (sameTitle(base[key], entry.orig)) {return 'unchanged';}
    await device.setCapabilityOptions(cap, { ...base, [key]: entry.orig });
    return 'orig';
  }
  if (base[key] === undefined) {return 'unchanged';}
  const next = { ...base };
  delete next[key];
  await device.setCapabilityOptions(cap, next);
  const after = readOptions(device, cap);
  if (!sameTitle(after[key], entry.v)) {return 'deleted';}
  // Merge semantics kept our value: booleans go to their SDK default, others to null.
  const fallback = key in BOOL_DEFAULT ? BOOL_DEFAULT[key] : null;
  try { await device.setCapabilityOptions(cap, { ...after, [key]: fallback }); } catch (_e) { return 'kept'; }
  return 'fallback';
}

function validateTarget(device, cap, option) {
  if (!device || typeof device.setCapabilityOptions !== 'function') {throw fail('no_api');}
  if (!cap || typeof device.hasCapability !== 'function' || !device.hasCapability(cap)) {throw fail('no_capability', { cap });}
  const key = OPTIONS[option];
  if (!key) {throw fail('bad_option', { option });}
  if ((option === 'decimals' || option === 'units') && !isNumericCap(device, cap)) {throw fail('not_numeric', { cap });}
  return key;
}

async function setOptionValue(device, cap, key, value, stored) {
  const base = readOptions(device, cap);
  let changed = false;
  if (!sameTitle(base[key], value)) {
    await device.setCapabilityOptions(cap, { ...base, [key]: value });
    changed = true;
  }
  let orig = stored ? stored.orig : base[key] === undefined ? null : base[key];
  if (!stored && activeRuleOption(device, cap, key) !== undefined) {
    // Remember the value before either user control, not the temporary rule value.
    const rulesOrig = readStore(device, 'iot_cap_opts_orig')[cap];
    if (rulesOrig && Object.prototype.hasOwnProperty.call(rulesOrig, key)) { orig = rulesOrig[key]; }
  }
  return { changed, entry: { v: value, orig } };
}

async function applyOptionNow(device, cap, option, rawValue) {
  const key = validateTarget(device, cap, option);
  const value = parseValue(option, rawValue);
  const store = readStore(device, STORE_KEY);
  const capEntry = store[cap] && typeof store[cap] === 'object' ? { ...store[cap] } : {};
  const stored = capEntry[key] || null;
  if (value !== undefined && !store[cap] && Object.keys(store).length >= MAX_CAPS) {throw fail('too_many', { max: MAX_CAPS });}
  let changed = false;
  if (value === undefined) {
    if (!stored) {return { changed: false };}
    const fallback = activeRuleOption(device, cap, key);
    const reset = fallback === undefined ? stored : { ...stored, orig: fallback };
    changed = !['unchanged', 'kept'].includes(await resetOption(device, cap, key, reset));
    delete capEntry[key];
  } else {
    const r = await setOptionValue(device, cap, key, value, stored);
    changed = r.changed;
    capEntry[key] = r.entry;
  }
  if (Object.keys(capEntry).length) {store[cap] = capEntry;} else {delete store[cap];}
  if (typeof device.setStoreValue === 'function') {await device.setStoreValue(STORE_KEY, store);}
  return { changed };
}

/** Pure: options with the stored user values applied, or null when nothing differs. */
function plannedOptions(base, entry) {
  const next = { ...base };
  let diff = false;
  for (const key of Object.values(OPTIONS)) {
    if (entry[key] && !sameTitle(base[key], entry[key].v)) { next[key] = entry[key].v; diff = true; }
  }
  return diff ? next : null;
}

/** Init hook: re-apply stored options that a capability re-add dropped. Never throws. */
async function reapplyOptionsNow(device) {
  const out = { applied: [], skipped: 0 };
  try {
    if (!device || typeof device.setCapabilityOptions !== 'function') {return out;}
    for (const [cap, entry] of Object.entries(readStore(device, STORE_KEY)).slice(0, MAX_CAPS)) {
      try {
        if (!entry || typeof entry !== 'object' || !device.hasCapability?.(cap)) { out.skipped++; continue; }
        const next = plannedOptions(readOptions(device, cap), entry);
        if (!next) { out.skipped++; continue; }
        await device.setCapabilityOptions(cap, next);
        out.applied.push(cap);
      } catch (_e) { out.skipped++; }
    }
  } catch (_e) { /* soft */ }
  return out;
}

function applyOption(device, cap, option, rawValue) {
  return coordinate(device, () => applyOptionNow(device, cap, option, rawValue));
}

function reapplyOptions(device) {
  return coordinate(device, () => reapplyOptionsNow(device));
}

/** For HomeyCapabilityUx: did the user choose the Insights option of this capability? */
function userSetInsights(device, cap) {
  try {
    const s = typeof device.getStoreValue === 'function' ? device.getStoreValue(STORE_KEY) : null;
    return !!(s && s[cap] && s[cap].preventInsights);
  } catch (_e) { return false; }
}

class CapabilityOptionCards extends GenericDeviceCards {
  err(code, params) {
    const m = MSG[code] || { en: String(code) };
    let s = m[this.lang()] || m.en;
    for (const [k, v] of Object.entries(params || {})) {s = s.split(`{${k}}`).join(String(v));}
    return new Error(s);
  }

  register() {
    const capAC = (q, args) => capabilityList(args && args.device, this.homey, q, this.lang(), false);
    this._reg('action', 'capability_option_set', async (args) => {
      try {
        await applyOption(args && args.device, argId(args && args.capability), argId(args && args.option), args && args.value);
      } catch (e) {
        if (e && e.code && MSG[e.code]) {throw this.err(e.code, e.params);}
        throw e;
      }
      return true;
    }, { capability: capAC });
  }
}

module.exports = { CapabilityOptionCards, applyOption, reapplyOptions, resetOption, parseValue, isNumericCap, userSetInsights, STORE_KEY, OPTIONS, MAX_CAPS, MSG };

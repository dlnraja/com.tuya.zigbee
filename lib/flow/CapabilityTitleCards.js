'use strict';

/**
 * P3570 - rename any capability of a device from a Flow (per-device title override).
 *
 * WHY: Homey has no UI to rename a capability instance, so multi-gang / multi-channel / multi-phase
 * devices show generic titles ("Switch 2", "Power L1", "tuya_dp_raw") that users cannot change
 * (Gabriel #2182; the old UnifiedSwitchBase note "Homey cannot rename capability instances" was fixed in P3572).
 * The Homey SDK capability option title (Device#setCapabilityOptions) DOES rename it per device;
 * this card exposes that, for every capability of every driver, with one app-level card.
 *
 * Idea: Device Capabilities app by Arie J. Godschalk (github.com/Qluster-IT/nl.qluster-it.DeviceCapabilities,
 * GPL-3.0, action "virtualdevice_update_capability_name", forum topic 43287). Clean-room re-implementation
 * (this app is MIT): no code copied, only the public SDK option. Same idea kept from it: compare the old
 * options before writing, keep every other option of the capability, restore the value-free original.
 *
 * P3572: reset is verified by reading the options back (merge vs replace semantics both handled).
 *
 * Safety:
 *  - Only the title option changes; the capability id, class, value, listeners, Insights and HomeKit/Siri
 *    mapping (keyed on the capability id + device class) are untouched.
 *  - Options are merged ({...current, title}); units/decimals/min/max/uiState/preventInsights stay.
 *  - Idempotent: no setCapabilityOptions call when the title is already the wanted one.
 *  - Bounded: 40 chars, control characters stripped, 32 overrides per device.
 *  - Empty text = reset to the title the capability had before the first rename.
 *  - The override is kept in the device store and re-applied at init (survives a capability
 *    remove/add recycle such as P2555/P3361 on measure_battery, or a driver hot swap).
 */

const { GenericDeviceCards } = require('./GenericDeviceCards');
const { capabilityList } = require('./CapabilityValueCards');

const STORE_KEY = 'p3570_cap_titles';
const MAX_LEN = 40;
const MAX_OVERRIDES = 32;

const MSG = {
  no_capability: { en: 'This device has no "{cap}" capability', fr: 'Cet appareil n\'a pas la capacit\u00e9 \u00ab {cap} \u00bb', nl: 'Dit apparaat heeft geen capaciteit "{cap}"', de: 'Dieses Ger\u00e4t hat keine F\u00e4higkeit "{cap}"' },
  too_many: { en: 'Too many renamed capabilities on this device (max {max})', fr: 'Trop de capacit\u00e9s renomm\u00e9es sur cet appareil (max {max})', nl: 'Te veel hernoemde capaciteiten op dit apparaat (max {max})', de: 'Zu viele umbenannte F\u00e4higkeiten auf diesem Ger\u00e4t (max {max})' },
  no_api: { en: 'This device can not be renamed', fr: 'Cet appareil ne peut pas \u00eatre renomm\u00e9', nl: 'Dit apparaat kan niet worden hernoemd', de: 'Dieses Ger\u00e4t kann nicht umbenannt werden' },
};

function argId(a) { return a && typeof a === 'object' ? a.id : a; }

/** Printable, single line, max 40 chars. Non-string input gives ''. */
function sanitizeTitle(raw) {
  if (raw === null || raw === undefined || typeof raw === 'object') {return '';}
  let out = '';
  for (const ch of String(raw)) {
    const code = ch.charCodeAt(0);
    out += code < 32 || code === 127 ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN).trim();
}

function sameTitle(a, b) {
  return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
}

function titleObject(text, lang) {
  const t = { en: text };
  const l = typeof lang === 'string' ? lang.trim().toLowerCase() : '';
  if (/^[a-z]{2}$/.test(l) && l !== 'en') {t[l] = text;}
  return t;
}

/**
 * Pure plan. cur = current options of the capability, stored = previous store entry or null.
 * Returns { changed, next, entry } where entry is the new store entry (null = remove it).
 */
function planTitle(cur, text, lang, stored) {
  const base = cur && typeof cur === 'object' ? cur : {};
  const next = { ...base };
  if (text) {
    next.title = titleObject(text, lang);
    const orig = stored ? stored.orig : base.title === undefined ? null : base.title;
    return { changed: !sameTitle(base.title, next.title), next, entry: { text, lang: lang || 'en', orig } };
  }
  if (!stored) {return { changed: false, next: base, entry: null };}
  if (stored.orig === null || stored.orig === undefined) {delete next.title;} else {next.title = stored.orig;}
  return { changed: !sameTitle(base.title, next.title), next, entry: null };
}

function readStore(device, key = STORE_KEY) {
  try {
    const s = typeof device.getStoreValue === 'function' ? device.getStoreValue(key) : null;
    return s && typeof s === 'object' && !Array.isArray(s) ? { ...s } : {};
  } catch (_e) { return {}; }
}

function readOptions(device, cap) {
  try { return (typeof device.getCapabilityOptions === 'function' && device.getCapabilityOptions(cap)) || {}; } catch (_e) { return {}; }
}

/**
 * Rename (text) or reset (empty text) one capability. Throws { code, params } style errors via
 * the codes of MSG; the card turns them into a localized Flow error.
 */
function assertTarget(device, cap) {
  if (!device || typeof device.setCapabilityOptions !== 'function') {throw Object.assign(new Error('no_api'), { code: 'no_api' });}
  if (!cap || typeof device.hasCapability !== 'function' || !device.hasCapability(cap)) {
    throw Object.assign(new Error('no_capability'), { code: 'no_capability', params: { cap } });
  }
}

async function applyTitle(device, cap, rawText, lang) {
  assertTarget(device, cap);
  const text = sanitizeTitle(rawText);
  const store = readStore(device);
  const stored = store[cap] || null;
  if (text && !stored && Object.keys(store).length >= MAX_OVERRIDES) {
    throw Object.assign(new Error('too_many'), { code: 'too_many', params: { max: MAX_OVERRIDES } });
  }
  let changed = false;
  if (text) {
    const p = planTitle(readOptions(device, cap), text, lang, stored);
    if (p.changed) {await device.setCapabilityOptions(cap, p.next);}
    changed = p.changed;
    store[cap] = p.entry;
  } else if (stored) {
    changed = await resetTitle(device, cap, stored) !== 'unchanged';
    delete store[cap];
  }
  if (typeof device.setStoreValue === 'function' && JSON.stringify(store[cap] || null) !== JSON.stringify(stored)) {
    await device.setStoreValue(STORE_KEY, store);
  }
  return { changed, title: text || null };
}

/** Neutral title built from the capability id (last-resort reset only, never the user text). */
const BASE_LABEL = {
  onoff: 'On/off', dim: 'Dim', measure_power: 'Power', meter_power: 'Energy', measure_temperature: 'Temperature',
  measure_humidity: 'Humidity', measure_battery: 'Battery', measure_voltage: 'Voltage', measure_current: 'Current',
  alarm_motion: 'Motion', alarm_contact: 'Contact', target_temperature: 'Target temperature', windowcoverings_set: 'Position',
};

function defaultLabel(cap) {
  const [base, sub] = String(cap || '').split('.');
  let label = BASE_LABEL[base];
  if (!label) {
    const words = base.replace(/^(measure|meter|alarm|target)_/, '').replace(/_/g, ' ').trim() || base;
    label = words.charAt(0).toUpperCase() + words.slice(1);
  }
  if (sub) {
    const m = /^(?:gang|ch|channel|switch|socket|ep|button)?_?(\d+)$/i.exec(sub);
    label += ` ${  m ? m[1] : sub.toUpperCase()}`;
  }
  return label.slice(0, MAX_LEN);
}

function isOverride(title, stored) {
  if (!title || !stored || !stored.text) {return false;}
  if (sameTitle(title, titleObject(stored.text, stored.lang))) {return true;}
  return typeof title === 'object' ? title.en === stored.text : title === stored.text;
}

/**
 * Reset a renamed capability. WHY (P3572): the SDK3 docs do not say whether setCapabilityOptions
 * replaces or merges the per-device options. Athom's own Home Assistant app (athombv/io.home-assistant,
 * HaUnitConverter) does read-modify-write of the whole object (replace-safe), but nothing proves that a
 * dropped key is cleared. So: write without title, READ BACK, and only if our text is still there
 * (merge semantics) write title null, then a neutral id-based label. Returns the strategy used.
 */
async function resetTitle(device, cap, stored) {
  const base = readOptions(device, cap);
  if (stored.orig !== null && stored.orig !== undefined) {
    if (sameTitle(base.title, stored.orig)) {return 'unchanged';}
    await device.setCapabilityOptions(cap, { ...base, title: stored.orig });
    return 'orig';
  }
  if (!isOverride(base.title, stored) && base.title === undefined) {return 'unchanged';}
  const next = { ...base };
  delete next.title;
  await device.setCapabilityOptions(cap, next);
  const after = readOptions(device, cap);
  if (!isOverride(after.title, stored)) {return 'deleted';}
  try {
    await device.setCapabilityOptions(cap, { ...after, title: null });
    if (!isOverride(readOptions(device, cap).title, stored)) {return 'null';}
  } catch (_e) { /* null refused: last resort below */ }
  await device.setCapabilityOptions(cap, { ...readOptions(device, cap), title: { en: defaultLabel(cap) } });
  return 'fallback';
}

/** Init hook: re-apply stored overrides whose title was lost (capability re-added). Never throws. */
async function reapplyTitles(device) {
  const out = { applied: [], skipped: 0 };
  try {
    if (!device || typeof device.setCapabilityOptions !== 'function') {return out;}
    const store = readStore(device);
    for (const [cap, entry] of Object.entries(store).slice(0, MAX_OVERRIDES)) {
      try {
        if (!entry || !entry.text || !device.hasCapability?.(cap)) { out.skipped++; continue; }
        const p = planTitle(readOptions(device, cap), sanitizeTitle(entry.text), entry.lang, entry);
        if (!p.changed) { out.skipped++; continue; }
        await device.setCapabilityOptions(cap, p.next);
        out.applied.push(cap);
      } catch (_e) { out.skipped++; }
    }
  } catch (_e) { /* soft */ }
  return out;
}

class CapabilityTitleCards extends GenericDeviceCards {
  err(code, params) {
    const m = MSG[code] || { en: String(code) };
    let s = m[this.lang()] || m.en;
    for (const [k, v] of Object.entries(params || {})) {s = s.split(`{${k}}`).join(String(v));}
    return new Error(s);
  }

  register() {
    const capAC = (q, args) => capabilityList(args && args.device, this.homey, q, this.lang(), false);
    this._reg('action', 'capability_title_set', async (args) => {
      try {
        await applyTitle(args && args.device, argId(args && args.capability), args && args.new_title, this.lang());
      } catch (e) {
        if (e && e.code && MSG[e.code]) {throw this.err(e.code, e.params);}
        throw e;
      }
      return true;
    }, { capability: capAC });
  }
}

module.exports = { CapabilityTitleCards, applyTitle, reapplyTitles, resetTitle, defaultLabel, readOptions, readStore, sameTitle, planTitle, sanitizeTitle, titleObject, STORE_KEY, MAX_LEN, MAX_OVERRIDES, MSG };

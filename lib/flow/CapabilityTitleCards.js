'use strict';

/**
 * P3570 - rename any capability of a device from a Flow (per-device title override).
 *
 * WHY: Homey has no UI to rename a capability instance, so multi-gang / multi-channel / multi-phase
 * devices show generic titles ("Switch 2", "Power L1", "tuya_dp_raw") that users cannot change
 * (Gabriel #2182 note in UnifiedSwitchBase: "Homey cannot rename capability instances").
 * The Homey SDK capability option title (Device#setCapabilityOptions) DOES rename it per device;
 * this card exposes that, for every capability of every driver, with one app-level card.
 *
 * Idea: Device Capabilities app by Arie J. Godschalk (github.com/Qluster-IT/nl.qluster-it.DeviceCapabilities,
 * GPL-3.0, action "virtualdevice_update_capability_name", forum topic 43287). Clean-room re-implementation
 * (this app is MIT): no code copied, only the public SDK option. Same idea kept from it: compare the old
 * options before writing, keep every other option of the capability, restore the value-free original.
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

function readStore(device) {
  try {
    const s = typeof device.getStoreValue === 'function' ? device.getStoreValue(STORE_KEY) : null;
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
  const p = planTitle(readOptions(device, cap), text, lang, stored);
  if (p.changed) {await device.setCapabilityOptions(cap, p.next);}
  if (p.entry) {store[cap] = p.entry;} else {delete store[cap];}
  if (typeof device.setStoreValue === 'function' && JSON.stringify(store[cap] || null) !== JSON.stringify(stored)) {
    await device.setStoreValue(STORE_KEY, store);
  }
  return { changed: p.changed, title: text || null };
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

module.exports = { CapabilityTitleCards, applyTitle, reapplyTitles, planTitle, sanitizeTitle, titleObject, STORE_KEY, MAX_LEN, MAX_OVERRIDES, MSG };

'use strict';

/**
 * P3439: Homey stores the Zigbee product id of a paired device in the system setting
 * `zb_product_id` (see homey-zigbeedriver ZigBeeDevice.updateEnergyConfiguration and every
 * Developer Tools dump: zb_product_id / zb_manufacturer_name / zb_device_type ...). There is no
 * native `zb_model_id`, and `getData()` only holds `{ token }`.
 *
 * About 250 call sites in this app read `getSetting('zb_model_id')` (or `settings.zb_model_id`)
 * and silently got '' on real devices, so model-gated code never ran there:
 *  - presence_sensor_radar resolved HOBEIAN ZG-204ZK to the blank-model *_FALLBACK config
 *    (60 s dataQuery loop on a sleepy CR2450 radar, forum 140352 #2283 + diag b75b10d2),
 *  - Ts020cRx never recognised TS020C (silent PIR, #2277),
 *  - soil_sensor never recognised ZS-301Z `_TZE284_hdml1aav|TS0601` (#2278/#2279).
 *
 * WHY a read-only alias on Homey.Device instead of 250 edits: additive, one place, no write to
 * Homey settings (zb_* are system settings and are not writable by apps). The real value always
 * wins; the alias only fills an empty `zb_model_id` / `zb_modelId` read with `zb_product_id`.
 * Never throws: any internal error returns the original value.
 */

const ALIASES = Object.freeze(['zb_model_id', 'zb_modelId']);
const SOURCE = 'zb_product_id';
const PATCHED = Symbol.for('tuya.p3439.zbIdentityAlias');

function isBlank(v) {
  return v === undefined || v === null || v === '';
}

function patchPrototype(proto) {
  if (!proto || proto[PATCHED]) { return false; }
  const origGet = typeof proto.getSetting === 'function' ? proto.getSetting : null;
  const origAll = typeof proto.getSettings === 'function' ? proto.getSettings : null;
  if (!origGet && !origAll) { return false; }
  if (origGet) {
    proto.getSetting = function getSettingP3439(key) {
      const v = origGet.call(this, key);
      if (!isBlank(v) || !ALIASES.includes(key)) { return v; }
      try {
        const alt = origGet.call(this, SOURCE);
        return isBlank(alt) ? v : alt;
      } catch (_e) {
        return v;
      }
    };
  }
  if (origAll) {
    proto.getSettings = function getSettingsP3439(...args) {
      const s = origAll.apply(this, args);
      try {
        if (!s || typeof s !== 'object' || isBlank(s[SOURCE])) { return s; }
        if (ALIASES.every((k) => !isBlank(s[k]))) { return s; }
        const out = Object.assign({}, s);
        for (const k of ALIASES) { if (isBlank(out[k])) { out[k] = s[SOURCE]; } }
        return out;
      } catch (_e) {
        return s;
      }
    };
  }
  Object.defineProperty(proto, PATCHED, { value: true });
  return true;
}

/** Install on Homey.Device (covers ZigBeeDevice and every subclass). Idempotent. */
function install(HomeyModule) {
  try {
    const H = HomeyModule || require('homey');
    const Device = H && H.Device;
    return patchPrototype(Device && Device.prototype);
  } catch (_e) {
    return false;
  }
}

/** Product id of a device from the real Homey setting first, then legacy places. */
function productIdOf(device) {
  try {
    const s = (k) => device && typeof device.getSetting === 'function' ? device.getSetting(k) : undefined;
    const st = (k) => device && typeof device.getStoreValue === 'function' ? device.getStoreValue(k) : undefined;
    const data = (device && typeof device.getData === 'function' && device.getData()) || {};
    return String(s(SOURCE) || s('zb_model_id') || st('zb_model_id') || st('modelId') || st('productId')
      || data.productId || data.modelId || '').trim();
  } catch (_e) {
    return '';
  }
}

module.exports = { install, patchPrototype, productIdOf, ALIASES, SOURCE };

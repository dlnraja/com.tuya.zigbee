'use strict';

const BaseUnifiedDevice = require('./BaseUnifiedDevice');
const { forcePureTuyaDp, sendEf00DpMaxFallback } = require('../zigbee/Ef00OnlyInterview');
const { decode, encode } = require('../tuya/TuyaDpProfileCodec');

/**
 * Small base for exact-pair TS0601 drivers whose datapoints are described by a profile
 * (R22: one shared engine, per-driver data only).
 *
 * A driver subclass implements `profileFor(manufacturerName)` and returns
 *   { capabilities: [...], dps: { <dp>: { cap, kind, type, divisor, invert } } }
 * kind: 'bool' (on/off), 'value' (number, optional divisor), 'presence' (enum 1 = present),
 *       'coverState' (Tuya enum open 0 / stop 1 / close 2 <-> windowcoverings_state up/idle/down),
 *       'coverPos' (0-100 <-> windowcoverings_set 0-1, optional invert),
 *       'inSet' (true when the raw enum is one of def.set; read-only),
 *       'enum' (raw enum <-> capability id through def.map), 'delta' (increment added to the current value; read-only).
 * Optional `mirrors: { <standardCap>: <sourceCap> }` keeps an exact standard capability (for the
 * Matter Bridge, Alexa and Google, which ignore sub-capabilities like `windowcoverings_set.c1`) in
 * sync with one source capability, in both directions. The source capability is never removed
 * (#95: additive).
 * Capabilities that the profile does not list are removed at init (additive for the listed ones).
 */

class TuyaDpProfileDevice extends BaseUnifiedDevice {
  // eslint-disable-next-line no-unused-vars
  profileFor(manufacturerName) { return null; }

  get _mfr() {
    return String(this.getSetting?.('zb_manufacturer_name') || this.getData?.()?.manufacturerName || '');
  }

  get dpProfile() {
    if (!this._dpProfileCache) { this._dpProfileCache = this.profileFor(this._mfr.toLowerCase()) || { capabilities: [], dps: {} }; }
    return this._dpProfileCache;
  }

  async onNodeInit({ zclNode }) {
    // WHY(P3640 / forum #2334): exact-pair profile drivers own their capability set.
    // The generic EF00 map misread ZY-N1 setting DPs (DP1 dB, DP18 collect_time) as
    // measure_temperature/humidity and dynamically added ghost caps. Flag before
    // super init so TuyaEF00Manager skips generic/variant/learner mapping entirely.
    this._dpProfileExclusive = true;
    forcePureTuyaDp(this, { force: true });
    await super.onNodeInit({ zclNode });
    const profile = this.dpProfile;

    for (const cap of profile.capabilities) {
      if (!this.hasCapability(cap)) { await this.addCapability(cap).catch((e) => this.log('[DP-PROFILE] add', cap, e.message)); }
    }
    // WHY(P3640): remove ghost caps even when absent from the manifest - dynamically
    // added caps (generic DP map) are exactly the ones the old manifest-only check kept.
    // Keep profile caps and mirror targets; never strip when profile is empty/unknown.
    const profileCaps = profile.capabilities || [];
    const keep = new Set([...profileCaps, ...Object.keys(profile.mirrors || {})]);
    if (keep.size) {
      for (const cap of [...this.getCapabilities()]) {
        if (!keep.has(cap)) {
          await this.removeCapability(cap).catch(() => {});
        }
      }
    }

    if (this.tuyaEF00Manager?.on && !this._dpProfileListener) {
      this._dpProfileListener = ({ dpId, value }) => {
        try { this._onProfileDP(Number(dpId), value); } catch (e) { this.log('[DP-PROFILE] rx', dpId, e.message); }
      };
      this.tuyaEF00Manager.on('dpReport', this._dpProfileListener);
    }

    for (const [dp, def] of Object.entries(profile.dps)) {
      if (!def.cap || def.kind === 'presence' || def.kind === 'inSet' || def.kind === 'delta' || def.readOnly) { continue; }
      if (!this.hasCapability(def.cap)) { continue; }
      this.registerCapabilityListener(def.cap, async (v) => {
        await this._sendProfileDP(Number(dp), def, v);
        this._syncMirrors(def.cap, v);
      });
    }

    for (const [main, src] of Object.entries(profile.mirrors || {})) {
      const entry = Object.entries(profile.dps).find(([, d]) => d.cap === src);
      if (!entry || !this.hasCapability(main)) { continue; }
      const [dp, def] = entry;
      if (def.kind === 'presence' || def.kind === 'inSet' || def.readOnly) { continue; }
      this.registerCapabilityListener(main, async (v) => {
        await this._sendProfileDP(Number(dp), def, v);
        if (this.hasCapability(src)) { this.safeSetCapabilityValue(src, v); }
      });
    }
  }

  /** Copy a source capability value to every standard capability that mirrors it. */
  _syncMirrors(srcCap, v) {
    for (const [main, src] of Object.entries(this.dpProfile.mirrors || {})) {
      if (src === srcCap && this.hasCapability(main)) { this.safeSetCapabilityValue(main, v); }
    }
  }

  _onProfileDP(dp, raw) {
    if (this._destroyed) { return; }
    const def = this.dpProfile.dps[dp];
    if (!def || !def.cap || !this.hasCapability(def.cap)) { return; }
    let v = decode(def, raw);
    if (v === null) { return; }
    // P3039: kind 'delta' - the device reports the increment since its last report (MakeGood DP20), so the
    // running total is kept here; zero and negative increments (reset/rollover) leave the total unchanged.
    if (def.kind === 'delta') {
      const prev = Number(this.getCapabilityValue?.(def.cap)) || 0;
      if (!(v > 0)) { return; }
      v = Math.round((prev + v) * 1000) / 1000;
    }
    this.safeSetCapabilityValue(def.cap, v);
    this._syncMirrors(def.cap, v);
    this.onProfileValue?.(def.cap, v);
  }

  async _sendProfileDP(dp, def, v) {
    const { value, type } = encode(def, v);
    const r = await sendEf00DpMaxFallback(this, dp, value, type);
    if (r === false) { throw new Error(`dp_${dp}_not_sent`); }
    return true;
  }

  // WHY(P3642 / forum #2334): detach dpReport listener on both onUninit (app restart / re-init)
  // and onDeleted so teardown never leaks closures on TuyaEF00Manager.
  _detachDpProfileListener() {
    if (this.tuyaEF00Manager && this._dpProfileListener) {
      this.tuyaEF00Manager.removeListener('dpReport', this._dpProfileListener);
      this._dpProfileListener = null;
    }
  }

  async onUninit() {
    this._detachDpProfileListener();
    await super.onUninit?.();
  }

  async onDeleted() {
    this._detachDpProfileListener();
    await super.onDeleted?.();
  }
}

module.exports = TuyaDpProfileDevice;

'use strict';

/**
 * P3490 - sustained Flow triggers ("stayed active / above / below for X minutes", fire once or repeat).
 *
 *   trigger capability_alarm_sustained  - [[capability]] of [[device]] stayed active (true) for [[minutes]] min,
 *                                         mode once | repeat every [[interval]] min while it stays active
 *   trigger capability_value_sustained  - numeric [[capability]] stayed above/below [[threshold]] for [[minutes]] min,
 *                                         same mode
 *
 * Why: Homey's own "for X time" cards fire once and need the condition to clear and recur; the Device
 * Capabilities app (Arie_J_Godschalk / SunBeech, topic 43287 #2271-#2272) offers a mode "execute once" vs
 * "continue executing while the condition is true" (keep alerting while a water sensor still sees a leak).
 * Behaviour reimplemented from the public description of those cards (no code copied, see CREDITS.md).
 *
 * Design (lean on purpose, 400+ drivers):
 *  - event driven: fed by FeatureFlowCards.triggerCapabilityChanged(); no polling, no interval.
 *  - a timer exists only for a (device, capability, Flow card arguments) that a Flow really uses and whose
 *    condition is currently true. No Flow using the cards = zero timers and one Map lookup per event.
 *  - the timer is cleared as soon as the condition turns false, the Flow is removed, the device is deleted
 *    (onDeviceListChanged sweep) and on app unload (destroy). Homey-managed timers are cleared by the SDK too.
 *  - the live value is re-read when a timer is due, so a dropped event can never cause a false alert.
 *  - guards: minimum 30 s first delay, minimum 1 min repeat interval, 256 timers app-wide, 16 per device,
 *    1440 repeats per episode. Only the device id is kept (no device object, nothing to leak).
 */

const { safeSetTimeout, safeClearTimeout } = require('../utils/safe-timers');
const { BoundedFifoSet } = require('../memory/BoundedCollections');

const ID_ALARM = 'capability_alarm_sustained';
const ID_VALUE = 'capability_value_sustained';
const MIN_MINUTES = 0.5;
const MAX_MINUTES = 1440;
const MIN_INTERVAL = 1;
const MAX_INTERVAL = 1440;
const DEFAULT_INTERVAL = 5;
const MAX_TIMERS = 256;
const MAX_PER_DEVICE = 16;
const MAX_REPEATS = 1440;
// P3068: the hooked-card set is tiny (two card ids) but must still have a ceiling and be cleared on destroy.
const MAX_HOOKED = 8;
const INDEX_TTL_MS = 60000;
const SEED_DELAY_MS = 90000;

function capId(a) { return a && typeof a === 'object' ? a.id : a; }

function toNum(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') {return null;}
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

function deviceIdOf(device) {
  try { return (device && device.getData && device.getData() && device.getData().id) || (device && (device.id || device.__id)) || null; } catch (_e) { return null; }
}

function sameDevice(argDevice, deviceId) {
  if (!argDevice || !deviceId) {return false;}
  return deviceIdOf(argDevice) === deviceId || argDevice.id === deviceId;
}

/** Normalised Flow arguments -> spec (or null when unusable). The same rules build the run-listener signature. */
function parseSpec(kind, a) {
  if (!a) {return null;}
  const capability = capId(a.capability);
  const minutes = toNum(a.minutes);
  if (!capability || minutes === null) {return null;}
  const spec = {
    kind,
    capability: String(capability),
    minutes: clamp(Math.round(minutes * 2) / 2, MIN_MINUTES, MAX_MINUTES),
    mode: capId(a.mode) === 'repeat' ? 'repeat' : 'once',
    interval: DEFAULT_INTERVAL,
  };
  const iv = toNum(a.interval);
  if (iv !== null) {spec.interval = clamp(Math.round(iv), MIN_INTERVAL, MAX_INTERVAL);}
  if (kind === 'value') {
    const dir = capId(a.direction);
    const th = toNum(a.threshold);
    if ((dir !== 'above' && dir !== 'below') || th === null) {return null;}
    spec.direction = dir;
    spec.threshold = th;
  }
  spec.sig = [kind, spec.capability, spec.direction || '', spec.threshold === undefined ? '' : spec.threshold, spec.minutes, spec.mode, spec.mode === 'repeat' ? spec.interval : 0].join('|');
  return spec;
}

/** Is `value` inside the condition of `spec`? Wrong value types are never active. */
function isActive(spec, value) {
  if (spec.kind === 'alarm') {return value === true;}
  const n = toNum(value);
  if (n === null) {return false;}
  return spec.direction === 'above' ? n > spec.threshold : n < spec.threshold;
}

function safeValue(device, cap) {
  try { return device.getCapabilityValue(cap); } catch (_e) { return undefined; }
}

/** Boolean capabilities (alarm_*, onoff, locked ...) for the alarm card autocomplete. */
function booleanCapabilities(device, query = '') {
  const q = String(query || '').toLowerCase();
  let caps = [];
  try { caps = device.getCapabilities() || []; } catch (_e) { caps = []; }
  return caps
    .filter((c) => /^alarm_/.test(c) || typeof safeValue(device, c) === 'boolean')
    .filter((c) => !q || c.toLowerCase().includes(q))
    .slice(0, 60)
    .map((c) => ({ id: c, name: titled(device, c) }));
}

/** Numeric capabilities for the measurement card autocomplete. */
function numericCapabilities(device, query = '') {
  const q = String(query || '').toLowerCase();
  let caps = [];
  try { caps = device.getCapabilities() || []; } catch (_e) { caps = []; }
  return caps
    .filter((c) => /^(measure_|meter_|dim|target_temperature|windowcoverings_set|volume_set|light_temperature)/.test(c)
      || typeof safeValue(device, c) === 'number')
    .filter((c) => !q || c.toLowerCase().includes(q))
    .slice(0, 60)
    .map((c) => ({ id: c, name: titled(device, c) }));
}

function titled(device, c) {
  try {
    const o = device.getCapabilityOptions && device.getCapabilityOptions(c);
    const ti = o && o.title;
    if (ti) {return `${typeof ti === 'string' ? ti : ti.en || c} (${c})`;}
  } catch (_e) { /* soft */ }
  return c;
}

class SustainedValueCards {
  constructor(host) {
    this.host = host; // FeatureFlowCards
    this.homey = host.homey;
    this._timers = new Map(); // `${deviceId}|${sig}` -> { handle, deviceId, spec, since, count }
    this._perDevice = new Map(); // deviceId -> number of live entries
    this._index = new Map(); // deviceId -> Map(capability -> spec[])
    this._indexAt = 0;
    this._loading = false;
    this._dirty = true;
    this._hooked = new BoundedFifoSet(MAX_HOOKED);
    this._seedHandle = null;
    this._dead = false;
  }

  _card(id) {
    try { return this.homey.flow.getTriggerCard(id); } catch (_e) { return null; }
  }

  register() {
    this._reg(ID_ALARM, 'alarm', booleanCapabilities);
    this._reg(ID_VALUE, 'value', numericCapabilities);
    this._refresh();
    // After a restart nothing fires an event for a state that is already true: arm those once the devices are up.
    this._seedHandle = safeSetTimeout(this.homey, () => { this._seedHandle = null; this._seedActive(); }, SEED_DELAY_MS);
  }

  _reg(id, kind, listFn) {
    const bucket = this.host._registered.triggers;
    if (bucket.has(id)) {return;}
    const card = this._card(id);
    if (!card || card.__flowGuardNoop) {return;}
    try {
      card.registerRunListener(async (args, state) => {
        const s = parseSpec(kind, args);
        return !!s && !!state && sameDevice(args.device, state.deviceId) && s.sig === state.sig;
      });
    } catch (e) { if (!/already registered/i.test(String(e && e.message || e))) {return;} }
    try {
      card.registerArgumentAutocompleteListener('capability', async (q, args) => {
        try { return listFn(args && args.device, q); } catch (_e) { return []; }
      });
    } catch (_e) { /* soft */ }
    try {
      if (typeof card.on === 'function' && !this._hooked.has(id)) {
        card.on('update', () => { this._dirty = true; this._refresh(); });
        this._hooked.add(id);
      }
    } catch (_e) { /* soft */ }
    bucket.add(id);
  }

  /** Rebuild the device -> capability -> specs index from the Flows that use the cards (async, coalesced). */
  _refresh() {
    if (this._dead || this._loading) {return;}
    this._loading = true;
    const read = (id, kind) => {
      try {
        const card = this._card(id);
        if (!card || card.__flowGuardNoop || typeof card.getArgumentValues !== 'function') {return Promise.resolve([]);}
        return Promise.resolve(card.getArgumentValues()).then((vals) => (Array.isArray(vals) ? vals : [])
          .map((a) => ({ a, spec: parseSpec(kind, a) })).filter((x) => x.spec), () => []);
      } catch (_e) { return Promise.resolve([]); }
    };
    Promise.all([read(ID_ALARM, 'alarm'), read(ID_VALUE, 'value')]).then(([al, va]) => {
      const idx = new Map();
      for (const { a, spec } of [...al, ...va]) {
        const did = deviceIdOf(a.device) || (a.device && a.device.id);
        if (!did) {continue;}
        let caps = idx.get(did);
        if (!caps) { caps = new Map(); idx.set(did, caps); }
        let list = caps.get(spec.capability);
        if (!list) { list = []; caps.set(spec.capability, list); }
        if (!list.some((s) => s.sig === spec.sig)) {list.push(spec);}
      }
      this._index = idx;
      this._indexAt = Date.now();
      this._dirty = false;
      this._prune();
      this._seedActive(); // also repairs a start event that the fan-out limiter dropped
    }).catch(() => {}).then(() => { this._loading = false; });
  }

  _specs(deviceId, capability) {
    if (this._dirty || Date.now() - this._indexAt > INDEX_TTL_MS) {this._refresh();}
    const caps = this._index.get(deviceId);
    return caps ? caps.get(capability) : undefined;
  }

  _hasSpec(deviceId, spec) {
    const caps = this._index.get(deviceId);
    const list = caps && caps.get(spec.capability);
    return !!list && list.some((s) => s.sig === spec.sig);
  }

  /** Called for every capability change by the generic observer. */
  onCapabilityChanged(device, deviceId, capability, value) {
    try {
      if (this._dead || !deviceId) {return;}
      const specs = this._specs(deviceId, capability);
      if (!specs) {return;}
      for (const spec of specs) {this._evaluate(deviceId, spec, value);}
    } catch (_e) { /* soft */ }
  }

  _evaluate(deviceId, spec, value) {
    const key = `${deviceId}|${spec.sig}`;
    if (isActive(spec, value)) {
      if (!this._timers.has(key)) {this._arm(key, deviceId, spec);}
    } else if (this._timers.has(key)) {
      this._clear(key);
    }
  }

  _arm(key, deviceId, spec) {
    if (this._timers.size >= MAX_TIMERS) {return false;}
    const n = this._perDevice.get(deviceId) || 0;
    if (n >= MAX_PER_DEVICE) {return false;}
    const entry = { handle: null, deviceId, spec, since: Date.now(), count: 0 };
    this._timers.set(key, entry);
    this._perDevice.set(deviceId, n + 1);
    entry.handle = safeSetTimeout(this.homey, () => this._due(key), Math.round(spec.minutes * 60000));
    return true;
  }

  _clear(key) {
    const e = this._timers.get(key);
    if (!e) {return false;}
    if (e.handle) {safeClearTimeout(this.homey, e.handle);}
    e.handle = null;
    this._timers.delete(key);
    const n = (this._perDevice.get(e.deviceId) || 1) - 1;
    if (n > 0) {this._perDevice.set(e.deviceId, n);} else {this._perDevice.delete(e.deviceId);}
    return true;
  }

  /** Remove timers for Flows that no longer use them and for devices that are gone (device add/delete sweep). */
  _prune() {
    for (const [key, e] of [...this._timers]) {
      let gone = !this._hasSpec(e.deviceId, e.spec);
      if (!gone) {
        try { gone = !this.host._resolveDevice(e.deviceId); } catch (_x) { gone = false; }
      }
      if (gone) {this._clear(key);}
    }
  }

  /** Device added or deleted (FeatureFlowCards.onDeviceListChanged). */
  onDeviceListChanged() {
    try { if (this._timers.size) {this._prune();} } catch (_e) { /* soft */ }
  }

  /** Arm every condition that is already true (app start, Flow created, missed event) - at most one timer per key. */
  _seedActive() {
    try {
      if (this._dead) {return;}
      for (const [deviceId, caps] of this._index) {
        const device = this.host._resolveDevice(deviceId);
        if (!device || typeof device.getCapabilityValue !== 'function') {continue;}
        for (const [cap, specs] of caps) {
          const v = safeValue(device, cap);
          for (const spec of specs) {this._evaluate(deviceId, spec, v);}
        }
      }
    } catch (_e) { /* soft */ }
  }

  _due(key) {
    try {
      const e = this._timers.get(key);
      if (!e) {return;}
      e.handle = null;
      if (this._dead) {this._clear(key); return;}
      const device = this.host._resolveDevice(e.deviceId);
      if (!device || !this._hasSpec(e.deviceId, e.spec)) {this._clear(key); return;}
      const live = safeValue(device, e.spec.capability);
      if (!isActive(e.spec, live)) {this._clear(key); return;}
      e.count++;
      const seconds = Math.round((Date.now() - e.since) / 1000);
      const tokens = { capability: e.spec.capability, seconds, count: e.count };
      if (e.spec.kind === 'value') {tokens.value = toNum(live);}
      this._fire(e.spec.kind === 'alarm' ? ID_ALARM : ID_VALUE, tokens, { deviceId: e.deviceId, sig: e.spec.sig });
      if (e.spec.mode === 'repeat' && e.count < MAX_REPEATS && this._timers.get(key) === e) {
        e.handle = safeSetTimeout(this.homey, () => this._due(key), e.spec.interval * 60000);
      }
      // mode once: the entry stays (no timer) until the condition clears, so it is never re-armed while still active
    } catch (_e) { /* soft */ }
  }

  _fire(id, tokens, state) {
    try {
      if (!this.host._registered.triggers.has(id)) {return;}
      const guard = require('./FlowStormGuard').guardOf(this.host);
      if (!guard.allow(id, state.deviceId, tokens, 1000)) {return;}
      const card = this._card(id);
      if (!card || card.__flowGuardNoop) {return;}
      const p = card.trigger(tokens, state);
      if (p && p.catch) {p.catch(() => {});}
    } catch (_e) { /* soft */ }
  }

  stats() { return { timers: this._timers.size, devices: this._perDevice.size, indexed: this._index.size }; }

  destroy() {
    this._dead = true;
    for (const key of [...this._timers.keys()]) {this._clear(key);}
    if (this._seedHandle) { safeClearTimeout(this.homey, this._seedHandle); this._seedHandle = null; }
    this._index.clear();
    this._perDevice.clear();
    this._hooked.clear();
    this._timers.clear();
  }
}

module.exports = {
  SustainedValueCards, parseSpec, isActive, booleanCapabilities, numericCapabilities, sameDevice,
  ID_ALARM, ID_VALUE, MIN_MINUTES, MIN_INTERVAL, MAX_TIMERS, MAX_PER_DEVICE, MAX_REPEATS,
};

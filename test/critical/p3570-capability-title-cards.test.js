'use strict';

/**
 * P3570 - "Rename a capability" Flow action (per-device title option).
 * Idea: Device Capabilities app by Arie J. Godschalk (Qluster-IT/nl.qluster-it.DeviceCapabilities, GPL-3.0),
 * clean-room. Runtime parts use a fake device that keeps options + store; static parts pin the card.
 */

const { describe, it } = require('../_support/dual-runner'); // P3020
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../..');
const T = require('../../lib/flow/CapabilityTitleCards');

function makeDevice(caps, opts = {}) {
  const options = JSON.parse(JSON.stringify(opts));
  const store = {};
  const calls = [];
  return {
    calls, options, store,
    getCapabilities: () => caps.slice(),
    hasCapability: (c) => caps.includes(c),
    getCapabilityOptions: (c) => { if (!caps.includes(c)) {throw new Error(`Invalid Capability: ${c}`);} return { ...options[c] }; },
    async setCapabilityOptions(c, o) { calls.push([c, o]); options[c] = JSON.parse(JSON.stringify(o)); },
    getStoreValue: (k) => store[k],
    async setStoreValue(k, v) { store[k] = JSON.parse(JSON.stringify(v)); },
  };
}

function makeHost() {
  const cards = {};
  const mk = (id) => cards[id] = cards[id] || {
    id,
    registerRunListener(fn) { this.run = fn; return this; },
    registerArgumentAutocompleteListener(a, fn) { this.listeners = this.listeners || {}; this.listeners[a] = fn; return this; },
  };
  const homey = { flow: { getActionCard: mk, getTriggerCard: mk, getConditionCard: mk }, i18n: { getLanguage: () => 'fr' }, manifest: { capabilities: {} }, log() {} };
  return { cards, host: { homey, _registered: { triggers: new Set(), conditions: new Set(), actions: new Set() } } };
}

describe('P3570 capability title cards', () => {
  it('sanitizes: trims, strips control chars, caps at 40, rejects objects', () => {
    assert.strictEqual(T.sanitizeTitle('  Kitchen\n light\t '), 'Kitchen light');
    assert.strictEqual(T.sanitizeTitle('x'.repeat(80)).length, T.MAX_LEN);
    assert.strictEqual(T.sanitizeTitle({ en: 'a' }), '');
    assert.strictEqual(T.sanitizeTitle(null), '');
    assert.strictEqual(T.sanitizeTitle(42), '42');
  });

  it('renames a sub-capability, keeps every other option and the original for reset', async () => {
    const d = makeDevice(['onoff', 'onoff.gang2'], { 'onoff.gang2': { title: { en: 'Switch 2' }, uiState: false } });
    const r = await T.applyTitle(d, 'onoff.gang2', 'Kitchen', 'fr');
    assert.strictEqual(r.changed, true);
    assert.deepStrictEqual(d.options['onoff.gang2'], { title: { en: 'Kitchen', fr: 'Kitchen' }, uiState: false });
    assert.deepStrictEqual(d.store[T.STORE_KEY]['onoff.gang2'].orig, { en: 'Switch 2' });
    // second rename keeps the very first original
    await T.applyTitle(d, 'onoff.gang2', 'Hall', 'fr');
    assert.deepStrictEqual(d.store[T.STORE_KEY]['onoff.gang2'].orig, { en: 'Switch 2' });
    // reset with empty text restores it and drops the store entry
    await T.applyTitle(d, 'onoff.gang2', '', 'fr');
    assert.deepStrictEqual(d.options['onoff.gang2'], { title: { en: 'Switch 2' }, uiState: false });
    assert.strictEqual(d.store[T.STORE_KEY]['onoff.gang2'], undefined);
  });

  it('reset of a capability that had no title removes the title key (system default comes back)', async () => {
    const d = makeDevice(['measure_power'], { measure_power: { decimals: 1 } });
    await T.applyTitle(d, 'measure_power', 'Heater', 'en');
    assert.deepStrictEqual(d.options.measure_power, { decimals: 1, title: { en: 'Heater' } });
    await T.applyTitle(d, 'measure_power', '   ', 'en');
    assert.deepStrictEqual(d.options.measure_power, { decimals: 1 });
  });

  it('is idempotent: no setCapabilityOptions when the title is already the wanted one', async () => {
    const d = makeDevice(['onoff']);
    await T.applyTitle(d, 'onoff', 'Lamp', 'en');
    const n = d.calls.length;
    const r = await T.applyTitle(d, 'onoff', 'Lamp', 'en');
    assert.strictEqual(r.changed, false);
    assert.strictEqual(d.calls.length, n);
    // reset without any override: nothing written
    const e = makeDevice(['onoff']);
    await T.applyTitle(e, 'onoff', '', 'en');
    assert.strictEqual(e.calls.length, 0);
  });

  it('refuses unknown capabilities and too many overrides with clear codes', async () => {
    const caps = [];
    for (let i = 1; i <= T.MAX_OVERRIDES + 1; i++) {caps.push(`onoff.gang${i}`);}
    const d = makeDevice(caps);
    await assert.rejects(() => T.applyTitle(d, 'dim', 'x', 'en'), (e) => e.code === 'no_capability');
    for (let i = 1; i <= T.MAX_OVERRIDES; i++) {await T.applyTitle(d, `onoff.gang${i}`, `G${i}`, 'en');}
    await assert.rejects(() => T.applyTitle(d, `onoff.gang${T.MAX_OVERRIDES + 1}`, 'x', 'en'), (e) => e.code === 'too_many');
    // an existing override can still be changed or reset at the limit
    await T.applyTitle(d, 'onoff.gang1', 'Again', 'en');
    await T.applyTitle(d, 'onoff.gang1', '', 'en');
    await assert.rejects(() => T.applyTitle({}, 'onoff', 'x', 'en'), (e) => e.code === 'no_api');
  });

  it('re-applies stored titles after a capability recycle, and only when needed', async () => {
    const d = makeDevice(['measure_battery', 'onoff']);
    await T.applyTitle(d, 'measure_battery', 'Remote battery', 'nl');
    d.options.measure_battery = { units: '%', title: { en: 'Battery' } }; // P2555-style remove/add + own title
    const r = await T.reapplyTitles(d);
    assert.deepStrictEqual(r.applied, ['measure_battery']);
    assert.deepStrictEqual(d.options.measure_battery, { units: '%', title: { en: 'Remote battery', nl: 'Remote battery' } });
    const n = d.calls.length;
    assert.deepStrictEqual((await T.reapplyTitles(d)).applied, []);
    assert.strictEqual(d.calls.length, n);
    // missing capability or broken store never throws
    d.store[T.STORE_KEY].gone = { text: 'x', lang: 'en', orig: null };
    d.store[T.STORE_KEY].bad = null;
    assert.deepStrictEqual((await T.reapplyTitles(d)).applied, []);
    assert.deepStrictEqual(await T.reapplyTitles(null), { applied: [], skipped: 0 });
  });

  it('card: run listener renames, autocomplete lists every capability, errors are localized', async () => {
    const { cards, host } = makeHost();
    const c = new T.CapabilityTitleCards(host);
    c.register();
    const card = cards.capability_title_set;
    assert.ok(card.run && card.listeners.capability);
    const d = makeDevice(['onoff', 'onoff.gang2', 'measure_power']);
    const list = (await card.listeners.capability('', { device: d })).map((x) => x.id);
    assert.deepStrictEqual(list, ['onoff', 'onoff.gang2', 'measure_power']);
    assert.strictEqual(await card.run({ device: d, capability: { id: 'onoff.gang2' }, new_title: 'Salon' }), true);
    assert.deepStrictEqual(d.options['onoff.gang2'].title, { en: 'Salon', fr: 'Salon' });
    await assert.rejects(() => card.run({ device: d, capability: 'dim', new_title: 'x' }), /capacit/);
    // optional text arg missing = reset
    assert.strictEqual(await card.run({ device: d, capability: 'onoff.gang2' }), true);
    assert.strictEqual(d.options['onoff.gang2'].title, undefined);
  });

  it('manifest: compose card and app.json card are identical, en/fr/nl/de, Latin-1 only, wired in FeatureFlowCards and init', () => {
    const comp = JSON.parse(fs.readFileSync(path.join(root, '.homeycompose/flow/actions/capability_title_set.json'), 'utf8'));
    const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
    const inApp = app.flow.actions.find((x) => x.id === 'capability_title_set');
    assert.deepStrictEqual(inApp, comp);
    for (const k of ['title', 'titleFormatted', 'hint']) {
      for (const l of ['en', 'fr', 'nl', 'de']) {assert.ok(comp[k][l], `${k}.${l}`);}
    }
    assert.deepStrictEqual(comp.args.map((a) => a.name), ['device', 'capability', 'new_title']);
    for (const l of ['en', 'fr', 'nl', 'de']) {assert.ok(comp.titleFormatted[l].includes('[[new_title]]'));}
    const src = fs.readFileSync(path.join(root, 'lib/flow/CapabilityTitleCards.js'), 'utf8');
    assert.ok([...src].every((ch) => ch.charCodeAt(0) < 128), 'JS stays ASCII');
    assert.ok([...JSON.stringify(comp)].every((ch) => ch.charCodeAt(0) < 256), 'card stays Latin-1');
    assert.ok(fs.readFileSync(path.join(root, 'lib/flow/FeatureFlowCards.js'), 'utf8').includes("require('./CapabilityTitleCards')"));
    const tzd = fs.readFileSync(path.join(root, 'lib/tuya/TuyaZigbeeDevice.js'), 'utf8');
    assert.ok(tzd.includes('reapplyTitles(this)'));
    assert.ok(tzd.includes(["getStoreValue('", T.STORE_KEY, "')"].join('')), 'init hook is gated on the store key');
  });
});

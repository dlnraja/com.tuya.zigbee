'use strict';

/**
 * P3572 - Device Capabilities follow-up: verified title reset (merge vs replace semantics of
 * setCapabilityOptions), "Change a capability option" action, history window tokens, HomeyCapabilityUx
 * respects a user Insights choice. Fake devices model BOTH SDK semantics. No IEEE addresses.
 */

const { describe, it } = require('../_support/dual-runner'); // P3020
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../..');
const T = require('../../lib/flow/CapabilityTitleCards');
const O = require('../../lib/flow/CapabilityOptionCards');
const { historyStats } = require('../../lib/flow/HistoryStats');
const Ux = require('../../lib/utils/HomeyCapabilityUx');

/** mode 'replace' = options object replaced; 'merge' = keys merged, missing keys kept; 'merge-nonull' also refuses null. */
function makeDevice(caps, opts = {}, mode = 'replace', values = {}) {
  const options = JSON.parse(JSON.stringify(opts));
  const store = {};
  const calls = [];
  return {
    calls, options, store,
    getCapabilities: () => caps.slice(),
    hasCapability: (c) => caps.includes(c),
    getCapabilityValue: (c) => values[c],
    getCapabilityOptions: (c) => ({ ...options[c] }),
    async setCapabilityOptions(c, o) {
      calls.push([c, o]);
      if (mode === 'merge-nonull' && Object.values(o).some((v) => v === null)) {throw new Error('invalid option');}
      const next = JSON.parse(JSON.stringify(o));
      options[c] = mode === 'replace' ? next : { ...options[c], ...next };
      if (mode !== 'replace') {for (const [k, v] of Object.entries(next)) {if (v === null) {delete options[c][k];}}}
    },
    getStoreValue: (k) => store[k],
    async setStoreValue(k, v) { store[k] = JSON.parse(JSON.stringify(v)); },
  };
}

describe('P3572 title reset works whatever setCapabilityOptions does', () => {
  it('replace semantics: dropping the key is enough (strategy deleted)', async () => {
    const d = makeDevice(['measure_power'], { measure_power: { decimals: 1 } }, 'replace');
    await T.applyTitle(d, 'measure_power', 'Heater', 'en');
    const st = d.store[T.STORE_KEY].measure_power;
    assert.strictEqual(await T.resetTitle(d, 'measure_power', st), 'deleted');
    assert.deepStrictEqual(d.options.measure_power, { decimals: 1 });
  });
  it('merge semantics: a kept title is cleared with null (strategy null)', async () => {
    const d = makeDevice(['onoff.gang2'], {}, 'merge');
    await T.applyTitle(d, 'onoff.gang2', 'Kitchen', 'fr');
    await T.applyTitle(d, 'onoff.gang2', '', 'fr');
    assert.strictEqual(d.options['onoff.gang2'].title, undefined);
    assert.strictEqual(d.store[T.STORE_KEY]['onoff.gang2'], undefined);
  });
  it('merge semantics refusing null: neutral id-based label, never the user text', async () => {
    const d = makeDevice(['onoff.gang2'], {}, 'merge-nonull');
    await T.applyTitle(d, 'onoff.gang2', 'Kitchen', 'en');
    const st = d.store[T.STORE_KEY]['onoff.gang2'];
    assert.strictEqual(await T.resetTitle(d, 'onoff.gang2', st), 'fallback');
    assert.deepStrictEqual(d.options['onoff.gang2'].title, { en: 'On/off 2' });
  });
  it('original title is restored directly in every mode', async () => {
    for (const mode of ['replace', 'merge', 'merge-nonull']) {
      const d = makeDevice(['onoff.gang2'], { 'onoff.gang2': { title: { en: 'Switch 2' } } }, mode);
      await T.applyTitle(d, 'onoff.gang2', 'Hall', 'en');
      await T.applyTitle(d, 'onoff.gang2', '', 'en');
      assert.deepStrictEqual(d.options['onoff.gang2'].title, { en: 'Switch 2' }, mode);
    }
  });
  it('defaultLabel humanizes ids and keeps the channel', () => {
    assert.strictEqual(T.defaultLabel('measure_power.l1'), 'Power L1');
    assert.strictEqual(T.defaultLabel('onoff.gang3'), 'On/off 3');
    assert.strictEqual(T.defaultLabel('measure_pm25'), 'Pm25');
    assert.strictEqual(T.defaultLabel('child_lock'), 'Child lock');
  });
});

describe('P3572 capability_option_set', () => {
  it('parses values strictly', () => {
    assert.strictEqual(O.parseValue('decimals', '2'), 2);
    assert.strictEqual(O.parseValue('decimals', ''), undefined);
    assert.throws(() => O.parseValue('decimals', '7'), (e) => e.code === 'bad_value');
    assert.throws(() => O.parseValue('decimals', '1.5'), (e) => e.code === 'bad_value');
    assert.deepStrictEqual(O.parseValue('units', ' kW\n'), { en: 'kW' });
    assert.strictEqual(O.parseValue('units', 'x'.repeat(40)).en.length, 12);
    assert.strictEqual(O.parseValue('insights', 'off'), true, 'insights off = preventInsights true');
    assert.strictEqual(O.parseValue('tag', 'on'), false);
    assert.throws(() => O.parseValue('tag', 'maybe'), (e) => e.code === 'bad_value');
  });
  it('sets decimals merged with other options, idempotent, reset restores', async () => {
    for (const mode of ['replace', 'merge']) {
      const d = makeDevice(['measure_power'], { measure_power: { units: { en: 'W' } } }, mode, { measure_power: 12.345 });
      assert.deepStrictEqual(await O.applyOption(d, 'measure_power', 'decimals', '1'), { changed: true });
      assert.deepStrictEqual(d.options.measure_power, { units: { en: 'W' }, decimals: 1 });
      const n = d.calls.length;
      assert.deepStrictEqual(await O.applyOption(d, 'measure_power', 'decimals', 1), { changed: false });
      assert.strictEqual(d.calls.length, n);
      await O.applyOption(d, 'measure_power', 'decimals', '');
      assert.strictEqual(d.options.measure_power.decimals, undefined, mode);
      assert.deepStrictEqual(d.store[O.STORE_KEY], {});
    }
  });
  it('insights reset in merge mode falls back to the SDK default false', async () => {
    const d = makeDevice(['measure_temperature'], {}, 'merge-nonull', { measure_temperature: 20 });
    await O.applyOption(d, 'measure_temperature', 'insights', 'off');
    assert.strictEqual(d.options.measure_temperature.preventInsights, true);
    await O.applyOption(d, 'measure_temperature', 'insights', '');
    assert.strictEqual(d.options.measure_temperature.preventInsights, false);
  });
  it('refuses decimals/units on non-numbers, unknown options and capabilities', async () => {
    const d = makeDevice(['onoff', 'measure_power'], {}, 'replace', { onoff: true });
    await assert.rejects(() => O.applyOption(d, 'onoff', 'decimals', '1'), (e) => e.code === 'not_numeric');
    await assert.rejects(() => O.applyOption(d, 'onoff', 'colour', '1'), (e) => e.code === 'bad_option');
    await assert.rejects(() => O.applyOption(d, 'dim', 'tag', 'off'), (e) => e.code === 'no_capability');
    await assert.rejects(() => O.applyOption({}, 'onoff', 'tag', 'off'), (e) => e.code === 'no_api');
    assert.deepStrictEqual(await O.applyOption(d, 'onoff', 'tag', 'off'), { changed: true });
    assert.deepStrictEqual(await O.applyOption(d, 'measure_power', 'units', 'kW'), { changed: true }, 'measure_ prefix counts as numeric');
  });
  it('re-applies after a capability recycle, only when needed', async () => {
    const d = makeDevice(['measure_power'], {}, 'replace', { measure_power: 5 });
    await O.applyOption(d, 'measure_power', 'decimals', '0');
    await O.applyOption(d, 'measure_power', 'tag', 'off');
    d.options.measure_power = {};
    assert.deepStrictEqual((await O.reapplyOptions(d)).applied, ['measure_power']);
    assert.deepStrictEqual(d.options.measure_power, { decimals: 0, preventTag: true });
    assert.deepStrictEqual((await O.reapplyOptions(d)).applied, []);
    assert.deepStrictEqual(await O.reapplyOptions(null), { applied: [], skipped: 0 });
  });
  it('card registers with capability autocomplete and localized errors', async () => {
    const cards = {};
    const mk = (id) => cards[id] = cards[id] || { registerRunListener(fn) { this.run = fn; }, registerArgumentAutocompleteListener(a, fn) { this.ac = fn; } };
    const homey = { flow: { getActionCard: mk }, i18n: { getLanguage: () => 'nl' }, manifest: { capabilities: {} }, log() {} };
    const c = new O.CapabilityOptionCards({ homey, _registered: { triggers: new Set(), conditions: new Set(), actions: new Set() } });
    c.register();
    const d = makeDevice(['measure_power'], {}, 'replace', { measure_power: 1 });
    assert.strictEqual(await cards.capability_option_set.run({ device: d, capability: { id: 'measure_power' }, option: 'decimals', value: '2' }), true);
    await assert.rejects(() => cards.capability_option_set.run({ device: d, capability: 'measure_power', option: 'decimals', value: '9' }), /niet geldig/);
  });
});

describe('P3572 HomeyCapabilityUx keeps a user Insights choice', () => {
  it('does not force Insights back on when the user turned them off', async () => {
    const d = makeDevice(['measure_temperature'], { measure_temperature: { preventInsights: true, units: { en: '\u00b0C' } } });
    d.store[O.STORE_KEY] = { measure_temperature: { preventInsights: { v: true, orig: null } } };
    await Ux.healSensorCapabilityGetable(d);
    assert.strictEqual(d.options.measure_temperature.preventInsights, true);
    const e = makeDevice(['measure_temperature'], { measure_temperature: { preventInsights: true, units: { en: '\u00b0C' } } });
    await Ux.healSensorCapabilityGetable(e);
    assert.strictEqual(e.options.measure_temperature.preventInsights, false, 'without a user choice the P2553 heal still runs');
  });
});

describe('P3572 history window tokens', () => {
  const now = 10000000;
  const h = [{ ts: now - 600000, value: 18 }, { ts: now - 300000, value: 21 }, { ts: now - 120000, value: 21 }, { ts: now - 60000, value: 24 }];
  it('min/max/avg/changes over the window, seconds since last change', () => {
    assert.deepStrictEqual(historyStats(h, 6, now), { min: 21, max: 24, avg: 22, samples: 3, changes: 1, seconds_since_change: 60 });
    assert.deepStrictEqual(historyStats(h, 0, now), { min: 18, max: 24, avg: 21, samples: 4, changes: 2, seconds_since_change: 60 });
  });
  it('booleans count 0/1, empty history gives samples 0 and -1', () => {
    assert.strictEqual(historyStats([{ ts: now - 1000, value: true }, { ts: now - 500, value: false }], 0, now).avg, 0.5);
    assert.deepStrictEqual(historyStats([], 5, now), { min: 0, max: 0, avg: 0, samples: 0, changes: 0, seconds_since_change: -1 });
  });
});

describe('P3572 manifest + wiring', () => {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const comp = (id) => JSON.parse(fs.readFileSync(path.join(root, '.homeycompose/flow/actions', `${id}.json`), 'utf8'));
  it('compose and app.json cards are identical, Latin-1, en/fr/nl/de', () => {
    for (const id of ['capability_option_set', 'capability_historical_value', 'capability_title_set']) {
      const c = comp(id);
      assert.deepStrictEqual(app.flow.actions.find((x) => x.id === id), c, id);
      // capability_historical_value keeps its pre-existing P2687 placeholder text; only new cards are pinned Latin-1
      if (id !== 'capability_historical_value') {assert.ok([...JSON.stringify(c)].every((ch) => ch.charCodeAt(0) < 256), id);}
    }
    const o = comp('capability_option_set');
    for (const l of ['en', 'fr', 'nl', 'de']) {assert.ok(o.titleFormatted[l] && o.hint[l]);}
    assert.deepStrictEqual(o.args.find((a) => a.name === 'option').values.map((v) => v.id), ['decimals', 'units', 'insights', 'tag']);
    const toks = comp('capability_historical_value').tokens.map((x) => x.name);
    assert.deepStrictEqual(toks, ['value', 'min', 'max', 'avg', 'samples', 'changes', 'seconds_since_change']);
  });
  it('wired: FeatureFlowCards registers, init re-applies (gated), JS ASCII, stale comment fixed', () => {
    const ffc = fs.readFileSync(path.join(root, 'lib/flow/FeatureFlowCards.js'), 'utf8');
    assert.ok(ffc.includes("require('./CapabilityOptionCards')") && ffc.includes("require('./HistoryStats')"));
    assert.ok(!ffc.includes('insights.getLogEntries'), 'no non-SDK3 Insights call');
    const tzd = fs.readFileSync(path.join(root, 'lib/tuya/TuyaZigbeeDevice.js'), 'utf8');
    assert.ok(tzd.includes('reapplyOptions(this)') && tzd.includes(["getStoreValue('", O.STORE_KEY, "')"].join('')));
    for (const f of ['lib/flow/CapabilityOptionCards.js', 'lib/flow/HistoryStats.js', 'lib/flow/CapabilityTitleCards.js']) {
      assert.ok([...fs.readFileSync(path.join(root, f), 'utf8')].every((ch) => ch.charCodeAt(0) < 128), f);
    }
    assert.ok(!fs.readFileSync(path.join(root, 'lib/devices/UnifiedSwitchBase.js'), 'utf8').includes('Homey cannot rename capability instances'));
  });
});

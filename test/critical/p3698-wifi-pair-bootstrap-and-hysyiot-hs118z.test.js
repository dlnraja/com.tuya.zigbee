'use strict';

/**
 * P3698 — Regression guards for:
 *  1) PhysicalButtonMixin _isPhysicalAfterAppEcho helper (keeps P2681/P2714 offsets green)
 *  2) Forum 140352 #2375 (@Victor_Bicknese): SDK3 global Homey bootstrap in WiFi pair/repair views
 *     so auto-pair does not hang forever on "Pairing in progress..."
 *  3) Forum 140352 #2376 (@JohanP): HYSYIOT / HS118Z rain sensor routed to rain_sensor
 */

const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');

function extractLastScript(html) {
  const matches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(matches.length > 0, 'Expected at least one inline <script> tag');
  return matches[matches.length - 1][1];
}

function makeFakeDom() {
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) {
      els.set(id, {
        id,
        value: '',
        innerHTML: '',
        textContent: '',
        disabled: false,
        dataset: {},
        style: {},
        onclick: null,
        options: [],
        selectedIndex: 0,
        classList: { add() {}, remove() {}, toggle() {} },
        addEventListener() {},
        appendChild() {},
      });
    }
    return els.get(id);
  };
  return {
    els,
    document: {
      body: { insertBefore() {}, firstChild: null },
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => ({ tag, style: {}, dataset: {}, textContent: '' }),
      addEventListener() {},
    },
  };
}

describe('P3698 - PhysicalButtonMixin, WiFi SDK3 bootstrap (#2375), HYSYIOT HS118Z (#2376)', function () {
  it('PhysicalButtonMixin extracts _isPhysicalAfterAppEcho and keeps ZCL bootstrap/debounce offsets', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib/mixins/PhysicalButtonMixin.js'), 'utf8');
    assert.ok(src.includes('_isPhysicalAfterAppEcho(state, value, now)'), 'helper method missing');
    const zclIdx = src.indexOf('  _handleAttributeReport(gang, value, data)');
    assert.ok(zclIdx > 0, 'ZCL handler missing');
    const zclRest = src.slice(zclIdx);
    const seedOff = zclRest.indexOf('bootstrap seed');
    const debOff = zclRest.indexOf('if (this._isDebounced(gang))');
    assert.ok(seedOff > 0 && seedOff < 4000, `ZCL bootstrap seed offset too far: ${seedOff}`);
    assert.ok(debOff > seedOff && debOff < 4500, `ZCL debounce offset too far: ${debOff}`);
  });

  it('wifi_generic/pair/configure.html auto-boots from global Homey without onHomeyReady and unspins on error', () => {
    const htmlPath = path.join(ROOT, 'drivers/wifi_generic/pair/configure.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    const script = extractLastScript(html);

    let readyCalls = 0;
    const emitted = [];
    const { els, document } = makeFakeDom();

    const Homey = {
      ready() { readyCalls++; },
      emit(evt, payload, cb) {
        emitted.push(evt);
        if (evt === 'getSavedCredentials') cb(null, { hasSaved: false, hasSecret: false });
        if (evt === 'one_click_auto_pair') cb(new Error('test failure'));
      },
      on() {},
      showView() {},
    };

    const ctx = vm.createContext({
      Homey,
      document,
      console,
      setTimeout,
      clearTimeout,
    });
    vm.runInContext(script, ctx);

    assert.strictEqual(readyCalls, 1, 'Homey.ready() must fire automatically via global Homey');
    assert.ok(emitted.includes('getSavedCredentials'), 'getSavedCredentials must be emitted on auto-boot');

    // Trigger doAutoPair and ensure it emits one_click_auto_pair and resets button on error
    vm.runInContext('doAutoPair()', ctx);
    assert.ok(emitted.includes('one_click_auto_pair'), 'doAutoPair must emit one_click_auto_pair');
    assert.strictEqual(els.get('btn-auto').disabled, false, 'btn-auto must re-enable after error');
    assert.strictEqual(els.get('auto-err').textContent, 'test failure');

    // Calling onHomeyReady manually afterwards must be idempotent
    vm.runInContext('onHomeyReady(Homey)', ctx);
    assert.strictEqual(readyCalls, 1, 'auto-boot must be idempotent when onHomeyReady is also called');
  });

  it('wifi_generic/pair/configure.html unspins cleanly when Homey bridge throws synchronously', () => {
    const html = fs.readFileSync(path.join(ROOT, 'drivers/wifi_generic/pair/configure.html'), 'utf8');
    const script = extractLastScript(html);
    const { els, document } = makeFakeDom();

    const ctx = vm.createContext({ document, console, setTimeout, clearTimeout });
    vm.runInContext(script, ctx);
    vm.runInContext('doAutoPair()', ctx);

    assert.strictEqual(els.get('btn-auto').disabled, false, 'btn-auto must not hang when Homey is absent');
    assert.ok(/unavailable/i.test(els.get('auto-err').textContent), 'must surface clear error when bridge is unavailable');
  });

  it('all wifi_* pair/repair configure.html views include idempotent _bootHomey auto-boot', () => {
    const driversDir = path.join(ROOT, 'drivers');
    const missing = [];
    for (const d of fs.readdirSync(driversDir)) {
      if (!d.startsWith('wifi_')) continue;
      for (const rel of ['pair/configure.html', 'repair/configure.html']) {
        const f = path.join(driversDir, d, rel);
        if (!fs.existsSync(f)) continue;
        const txt = fs.readFileSync(f, 'utf8');
        if (!txt.includes('_bootHomey') || !txt.includes("typeof Homey!=='undefined'")) {
          missing.push(`${d}/${rel}`);
        }
      }
    }
    assert.deepStrictEqual(missing, [], `Missing SDK3 auto-boot in: ${missing.join(', ')}`);
  });

  it('rain_sensor claims HYSYIOT + HS118Z in compose, app.json, device.js, and DeviceFingerprintDB', () => {
    const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/rain_sensor/driver.compose.json'), 'utf8').replace(/^\uFEFF/, ''));
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8').replace(/^\uFEFF/, ''));
    const appRain = app.drivers.find((d) => d.id === 'rain_sensor');
    assert.ok(appRain, 'rain_sensor must exist in app.json');

    for (const [label, z] of [['compose', compose.zigbee], ['app.json', appRain.zigbee]]) {
      assert.ok((z.manufacturerName || []).some((m) => String(m).toUpperCase() === 'HYSYIOT'), `${label} missing HYSYIOT`);
      assert.ok((z.productId || []).some((p) => String(p).toUpperCase() === 'HS118Z'), `${label} missing HS118Z`);
    }

    const devSrc = fs.readFileSync(path.join(ROOT, 'drivers/rain_sensor/device.js'), 'utf8');
    assert.ok(devSrc.includes("containsCI(mfr, 'HYSYIOT')"), 'rain_sensor/device.js must route HYSYIOT to ZG-223Z layout');

    const dbPath = path.join(ROOT, 'lib/DeviceFingerprintDB.js');
    if (fs.existsSync(dbPath)) {
      const dbSrc = fs.readFileSync(dbPath, 'utf8');
      assert.ok(dbSrc.includes("'HYSYIOT|HS118Z'"), 'DeviceFingerprintDB must lock HYSYIOT|HS118Z -> rain_sensor');
    }
  });
});

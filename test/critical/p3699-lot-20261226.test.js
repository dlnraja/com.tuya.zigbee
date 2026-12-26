'use strict';
/**
 * P3699 lot 2026-12-26:
 *  1. Node 22 strict red (run 51832363281): P3698 routed wifi pair showView
 *     through getH() (h.showView), breaking a source-text assertion on
 *     H.showView. Behavioural lock: _goListNow reaches the global Homey
 *     showView('list_devices') and never throws without a bridge.
 *  2. Auto-bot triage must never close protected tracking issues (#557 daily
 *     digest, upstream-watch digest #855 closed untreated on 2026-12-25).
 *  3. compose <-> app.json fingerprint drift gate green at the lot tip
 *     (curtain_motor _TZE600_ogyg1y6b/TS0105, rain_sensor HYSYIOT/HS118Z).
 *  4. _TZE200_kb5noeto/TS0601 stays on pir_sensor_2 only (Johan #1481 real
 *     device is IAS motion; Z2M/ZHA ZG-204ZM radar claim deliberately not
 *     followed, P2760/P3141) - not moved to presence_sensor_radar.
 */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

function lastScript(html) {
  const matches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(matches.length > 0, 'inline script expected');
  return matches[matches.length - 1][1];
}

function fakeDom() {
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) {
      els.set(id, {
        id, value: '', innerHTML: '', textContent: '', disabled: false,
        dataset: {}, style: {}, onclick: null, options: [], selectedIndex: 0,
        classList: { add() {}, remove() {}, toggle() {} },
        addEventListener() {}, appendChild() {},
      });
    }
    return els.get(id);
  };
  return {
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

describe('P3699 wifi pair showView via getH (Node 22 strict)', () => {
  it('_goListNow calls global Homey.showView(list_devices) without onHomeyReady', () => {
    const html = fs.readFileSync(path.join(ROOT, 'drivers/wifi_generic/pair/configure.html'), 'utf8');
    const shown = [];
    const Homey = {
      ready() {},
      emit(evt, payload, cb) { if (cb) cb(null, { hasSaved: false, hasSecret: false }); },
      on() {},
      showView(view) { shown.push(view); },
    };
    const ctx = vm.createContext({ Homey, ...fakeDom(), console, setTimeout, clearTimeout });
    vm.runInContext(lastScript(html), ctx);
    vm.runInContext('_goListNow()', ctx);
    assert.deepStrictEqual(shown, ['list_devices']);
  });

  it('_goListNow never throws when the Homey bridge is absent', () => {
    const html = fs.readFileSync(path.join(ROOT, 'drivers/wifi_generic/pair/configure.html'), 'utf8');
    const ctx = vm.createContext({ ...fakeDom(), console, setTimeout, clearTimeout });
    vm.runInContext(lastScript(html), ctx);
    vm.runInContext('_goListNow()', ctx); // must not throw
  });
});

describe('P3699 auto-bot triage protected issues', () => {
  const triage = require('../../tools/ci/auto-bot-issue-triage');

  it('upstream-watch digest and #557 are protected, normal bot scans are not', () => {
    const upstream = { number: 855, title: 'Upstream watch digest', user: { login: 'github-actions[bot]' }, labels: [] };
    assert.strictEqual(triage.isBotIssue(upstream), true, 'precondition: bot-authored');
    assert.strictEqual(triage.isProtectedIssue(upstream), true, 'upstream digest never auto-closed');
    assert.strictEqual(
      triage.isProtectedIssue({ number: 557, title: 'Daily digest', user: { login: 'github-actions[bot]' } }),
      true,
      '#557 never auto-closed',
    );
    assert.strictEqual(
      triage.isProtectedIssue({ number: 900, title: '[Auto] fingerprint scan', user: { login: 'github-actions[bot]' } }),
      false,
      'ordinary bot scan still triaged',
    );
    assert.strictEqual(triage.isProtectedIssue(null), false);
  });
});

describe('P3699 compose/app.json fingerprint sync', () => {
  it('drift gate is green and curtain/rain couples match in compose and app.json', () => {
    const { check } = require('../../tools/ci/compose-appjson-fingerprint-sync-gate');
    assert.deepStrictEqual(check(ROOT), [], 'no compose/app.json fingerprint drift');
    const app = readJson('app.json');
    const has = (drv, key, value) => {
      const compose = readJson(`drivers/${drv}/driver.compose.json`).zigbee[key] || [];
      const inApp = (app.drivers.find((d) => d.id === drv).zigbee[key] || []);
      return compose.includes(value) && inApp.includes(value);
    };
    assert.ok(has('curtain_motor', 'manufacturerName', '_TZE600_ogyg1y6b'));
    assert.ok(has('curtain_motor', 'productId', 'TS0105'));
    assert.ok(has('rain_sensor', 'manufacturerName', 'HYSYIOT'));
    assert.ok(has('rain_sensor', 'productId', 'HS118Z'));
  });

  it('_TZE200_kb5noeto/TS0601 single owner stays pir_sensor_2', () => {
    const owners = [];
    for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      const p = path.join(ROOT, 'drivers', d, 'driver.compose.json');
      if (!fs.existsSync(p)) continue;
      const z = JSON.parse(fs.readFileSync(p, 'utf8')).zigbee || {};
      const mfrs = (z.manufacturerName || []).map((x) => String(x).toLowerCase());
      const pids = (z.productId || []).map((x) => String(x).toUpperCase());
      if (mfrs.includes('_tze200_kb5noeto') && pids.includes('TS0601')) owners.push(d);
    }
    assert.deepStrictEqual(owners, ['pir_sensor_2']);
  });
});

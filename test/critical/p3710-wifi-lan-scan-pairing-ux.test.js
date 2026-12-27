'use strict';

/**
 * P3710 (forum 140352 #2384): WiFi Local / Ad hoc LAN scan pairing UX + flow guard.
 * - No literal <b> tags in show() (textContent) and no misleading "Pick an IP or paste local_key then Next."
 * - Clear next-step guidance pointing to IP dropdown + Local Key + "Add this device".
 * - nextView keeps the user on configure when credentials are missing.
 * - TuyaLocalDriver list_devices returns [] by default, or throws an actionable Local Key error
 *   when a LAN scan found devices and the user advanced without submitting credentials.
 */

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');
const vm = require('vm');
const { describe, it } = typeof globalThis.describe === 'function' ? globalThis : require('node:test');

const ROOT = path.resolve(__dirname, '..', '..');

function loadDriverWithStubs(mockMaxDiscover) {
  const drvPath = path.join(ROOT, 'lib', 'tuya-local', 'TuyaLocalDriver.js');
  const origLoad = Module._load;
  const savedCache = require.cache[drvPath];
  delete require.cache[drvPath];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'homey') {
      return { Driver: class Driver {} };
    }
    if (request === 'qrcode') {
      return { toDataURL: async () => '' };
    }
    if (request === './TuyaPairingOrchestrator' && parent && parent.filename === drvPath) {
      const real = origLoad.call(this, request, parent, isMain);
      return { ...real, maxDiscover: mockMaxDiscover };
    }
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    return require(drvPath);
  } finally {
    Module._load = origLoad;
    delete require.cache[drvPath];
    if (savedCache) { require.cache[drvPath] = savedCache; }
  }
}

describe('P3710 WiFi Local/Ad-hoc LAN scan pairing UX (forum #2384)', () => {
  it('all wifi_*/pair/configure.html views remove literal <b> and misleading Next instruction', () => {
    const driversDir = path.join(ROOT, 'drivers');
    const wifiDirs = fs.readdirSync(driversDir).filter((d) => d.startsWith('wifi_'));
    let checked = 0;
    for (const d of wifiDirs) {
      const f = path.join(driversDir, d, 'pair', 'configure.html');
      if (!fs.existsSync(f)) { continue; }
      const html = fs.readFileSync(f, 'utf8');
      if (!html.includes('doLanScan')) { continue; }
      checked++;
      assert.ok(!html.includes('Found <b>'), `${d} must not put raw <b> in textContent`);
      assert.ok(
        !html.includes('Pick an IP or paste local_key then Next'),
        `${d} must not tell users to press Next without local_key`,
      );
      assert.ok(html.includes('Add this device'), `${d} must reference Add this device`);
      assert.ok(
        html.includes("Homey.showView('configure')"),
        `${d} nextView must bounce back to configure when credentials are missing`,
      );
    }
    assert.ok(checked >= 29, `expected at least 29 wifi configure.html views, got ${checked}`);
  });

  it('configure.html doLanScan and nextView behave cleanly in sandbox', () => {
    const html = fs.readFileSync(path.join(ROOT, 'drivers', 'wifi_generic', 'pair', 'configure.html'), 'utf8');
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(m, 'script block present');

    const elems = {};
    const makeEl = (id) => ({
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      disabled: false,
      dataset: {},
      style: {},
      options: [],
      selectedIndex: 0,
      appendChild(o) { this.options.push(o); },
      addEventListener() { /* noop */ },
      classList: { add() { /* noop */ }, remove() { /* noop */ } },
    });
    const getEl = (id) => {
      if (!elems[id]) { elems[id] = makeEl(id); }
      return elems[id];
    };

    const shownViews = [];
    const nextHandlers = [];
    const Homey = {
      ready() { /* noop */ },
      showView(v) { shownViews.push(v); },
      on(evt, fn) { if (evt === 'nextView') { nextHandlers.push(fn); } },
      emit(evt, payload, cb) {
        if (evt === 'max_discover') {
          cb(null, {
            success: true,
            stats: { total: 5, udp: 3, tcpOpen: 2, mdns: 0 },
            devices: [{ id: 'bf1234567890', ip: '192.0.2.10', version: '3.3', source: 'udp' }],
          });
        } else if (evt === 'getSavedCredentials') {
          cb(null, { hasSaved: false, hasSecret: false });
        }
      },
    };

    const activeTab = { dataset: { t: 'man' } };
    const ctx = {
      Homey,
      document: {
        getElementById: getEl,
        createElement: () => makeEl('opt'),
        querySelector: (sel) => sel === '.tab.active' ? activeTab : null,
        querySelectorAll: () => [],
        addEventListener() { /* noop */ },
        body: { insertBefore() { /* noop */ }, firstChild: null },
      },
      setTimeout,
      clearTimeout,
    };
    vm.runInNewContext(m[1], ctx);

    ctx.doLanScan();
    const okMsg = elems['lan-ok'].textContent;
    assert.ok(okMsg.includes('Found 5 device(s)'), `shows count: ${okMsg}`);
    assert.ok(!okMsg.includes('<b>'), `no raw HTML tags: ${okMsg}`);
    assert.ok(okMsg.includes('Add this device'), `points to Add this device: ${okMsg}`);

    assert.strictEqual(nextHandlers.length, 1);
    nextHandlers[0]();
    assert.ok(elems['man-err'].textContent.includes('Device ID and Local Key required'));
    assert.deepStrictEqual(shownViews, ['configure']);
  });

  it('TuyaLocalDriver list_devices returns [] before scan and throws actionable error after scan without configure', async () => {
    const TuyaLocalDriver = loadDriverWithStubs(async () => ({
      success: true,
      stats: { total: 5, udp: 5, tcpOpen: 0, mdns: 0 },
      devices: [{ id: 'bf11111111', ip: '192.0.2.11', version: '3.3', source: 'udp' }],
    }));

    const drv = Object.create(TuyaLocalDriver.prototype);
    drv.id = 'wifi_generic';
    drv.log = () => { /* noop */ };
    drv.error = () => { /* noop */ };
    drv.homey = {
      settings: { get: () => null, set: () => { /* noop */ } },
      i18n: { getLanguage: () => 'en' },
    };

    const handlers = {};
    await drv.onPair({ setHandler(name, fn) { handlers[name] = fn; } });

    assert.deepStrictEqual(await handlers.list_devices(), []);

    const scanRes = await handlers.max_discover();
    assert.strictEqual(scanRes.stats.total, 5);
    await assert.rejects(
      () => handlers.list_devices(),
      (err) => Boolean(err && err.message.includes('5 device(s)') && err.message.includes('Local Key')),
    );
  });
});

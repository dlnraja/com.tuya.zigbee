'use strict';
// Forum 140352 #2399: Western Europe login succeeded but returned no local keys.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const Auth = require('../../lib/tuya-local/TuyaSmartLifeAuth');
const { lazy } = require('../../lib/utils/lazyRequire');
const { recoverAutoPair } = require('../../lib/tuya-local/AutoPairFallback');
const { matchCloudToLan } = require('../../lib/tuya-local/TuyaPairingOrchestrator');

const KEY = '0123456789abcdef';

function scenario(options = {}) {
  const calls = [];
  class FakeAuth extends Auth {
    constructor(opts) {
      super(opts);
      this._signedRequest = async (method, fullPath) => {
        const p = fullPath.split('?')[0];
        calls.push({ region: this.region, path: p });
        if (p === '/v1.0/token') {
          if (options.throwRegion === this.region) { throw new Error('network'); }
          if (this.region === 'we' || this.region === 'eu') {
            return { success: true, result: { access_token: 'token-' + this.region, uid: 'project-user' } };
          }
          return { success: false, code: 1106, msg: 'permission deny' };
        }
        if (this.region === 'eu') {
          if (options.directOnly) {
            if (p === '/v1.0/devices/dev-lan') {
              return { success: true, result: { id: 'dev-lan', name: 'Air washer', local_key: KEY } };
            }
          } else if (p === '/v1.0/iot-01/associated-users/devices') {
            return { success: true, result: { devices: [
              { id: 'dev-lan', name: 'Air washer', local_key: options.invalid ? 'bad' : KEY },
              { id: 'dev-offline', name: 'Thermostat', local_key: options.invalid ? 'bad' : KEY },
            ], has_more: false } };
          }
        }
        if (p.includes('iot-03')) { return { success: false, code: 1109, msg: 'param is illegal' }; }
        if (p.includes('project') || p === '/v2.0/cloud/thing/device') { return { success: false, code: 40001900, msg: 'No space permission' }; }
        return { success: false, code: 1106, msg: 'permission deny' };
      };
    }
  }
  return { FakeAuth, calls };
}

async function run(options = {}) {
  const { FakeAuth, calls } = scenario(options);
  const auth = new FakeAuth({ region: 'we', autoRegion: true });
  await auth.loginWithApiKey('test-access', 'test-secret');
  const devRes = await auth.getDevicesWithLocalKeys();
  const lan = [{ id: 'dev-lan', ip: 'lan-address', version: '3.5' }];
  const matched = { devices: matchCloudToLan(devRes.devices, lan), cloud_count: 0, lan_count: 1 };
  const settings = options.disabled ? { tuya_cloud_auto_region: '0' } : {};
  const logs = [];
  const driver = { log: (...a) => logs.push(a.join(' ')), _loadSharingSession: () => null, homey: { settings: { get: (k) => settings[k] } } };
  calls.length = 0;
  const LazyAuth = lazy(() => FakeAuth, { name: 'LazyAuth' });
  const out = await recoverAutoPair(driver, auth, devRes, matched, LazyAuth);
  return { out, auth, calls, logs };
}

describe('WiFi automatic pairing across Tuya data centers (#2399)', () => {
  it('recovers devices from Central Europe after a Western Europe login returns no keys', async () => {
    const { out, calls, logs } = await run();
    assert.strictEqual(out.region, 'eu');
    assert.strictEqual(out.auth.region, 'eu');
    assert.strictEqual(out.message, undefined);
    assert.strictEqual(out.matched.cloud_count, 2);
    assert.strictEqual(out.matched.devices.find((d) => d.id === 'dev-lan').ip, 'lan-address');
    assert.ok(out.matched.devices.every((d) => d.local_key === KEY));
    assert.strictEqual(calls.find((c) => c.path === '/v1.0/token').region, 'eu');
    assert.ok(!calls.some((c) => c.region === 'us'));
    assert.ok(!logs.join(' ').includes(KEY));
    assert.ok(!logs.join(' ').includes('test-secret'));
  });

  it('looks up a LAN device directly in the alternate data center', async () => {
    const { out } = await run({ directOnly: true });
    assert.strictEqual(out.region, 'eu');
    assert.strictEqual(out.matched.devices[0].local_key, KEY);
  });

  it('respects the disabled automatic region setting', async () => {
    const { out, auth, calls } = await run({ disabled: true });
    assert.ok(calls.every((c) => c.region === 'we'));
    assert.strictEqual(out.auth, auth);
    assert.ok(out.message.includes('1106'));
  });

  it('keeps the original error and rejects invalid keys when no region helps', async () => {
    const { out, auth } = await run({ invalid: true });
    assert.strictEqual(out.auth, auth);
    assert.strictEqual(out.region, 'we');
    assert.ok(out.message.includes('region: we'));
    assert.ok(out.message.includes('1106'));
    assert.ok(out.message.includes('1109'));
    assert.ok(out.message.includes('40001900'));
  });

  it('continues with other data centers after a failed request', async () => {
    const { out, calls } = await run({ throwRegion: 'eu' });
    assert.ok(calls.some((c) => c.region === 'cn'));
    assert.strictEqual(out.region, 'we');
  });
});

describe('Guided QR pairing (#2399)', () => {
  function ui(language = 'nl') {
    const html = fs.readFileSync(path.join(__dirname, '../../drivers/wifi_generic/pair/configure.html'), 'utf8');
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    const elements = new Map();
    function element(id) {
      if (!elements.has(id)) {
        elements.set(id, {
          id, value: '', textContent: '', innerHTML: '', style: {}, dataset: {},
          firstChild: null,
          focus() { this.focused = true; },
          scrollIntoView() {},
          appendChild(e) { elements.set(e.id, e); },
          insertBefore(e) { elements.set(e.id, e); },
          addEventListener() {},
          classList: { add() {}, remove() {}, contains() { return true; } },
        });
        elements.get(id).parentNode = elements.get(id);
      }
      return elements.get(id);
    }
    // Real parent nodes contain the field; self-reference is sufficient for insertion here.
    const calls = [];
    const tabs = [{ dataset: { t: 'sl' }, clicked: false, click() { this.clicked = true; }, addEventListener() {} }];
    const document = {
      getElementById: (id) => ['auto-qr', 'qr-guide'].includes(id) && !elements.has(id) ? null : element(id),
      createElement: () => {
        const e = element('created-' + elements.size);
        return e;
      },
      querySelector: (q) => q === '.tab[data-t="sl"]' ? tabs[0] : null,
      querySelectorAll: () => [],
      addEventListener() {},
    };
    const Homey = {
      ready() {},
      on() {},
      emit(name, data, cb) {
        calls.push({ name, data });
        if (name === 'getSavedCredentials') {cb(null, { hasSaved: true, hasSecret: true, accessId: 'test-access', region: 'we', language });}
        else if (name === 'one_click_auto_pair') {cb(null, { success: true, count: 0, cloud_count: 0, lan_count: 1, message: 'refused' });}
        else if (name === 'login') {cb(new Error('test stop'));}
      },
    };
    const context = { document, Homey, navigator: { language: 'en-US' }, setTimeout, clearTimeout, console };
    vm.createContext(context);
    vm.runInContext(script, context);
    return { context, element, elements, calls, tabs };
  }

  it('shows Dutch step-by-step QR guidance after automatic pairing fails', () => {
    const { context, element, elements, tabs } = ui('nl');
    context.doAutoPair();
    const button = elements.get('auto-qr');
    assert.ok(button);
    assert.strictEqual(button.style.display, 'block');
    assert.ok(button.textContent.includes('Koppelen'));
    button.onclick();
    assert.ok(tabs[0].clicked);
    assert.ok(elements.get('qr-guide').textContent.includes('Gebruikerscode'));
    assert.strictEqual(element('btn-qr-only').textContent, 'QR-code tonen');
  });

  it('never repeats the failed cloud login from the dedicated QR button', () => {
    const { context, element, calls } = ui();
    context.doQrOnly();
    assert.ok(!calls.some((c) => c.name === 'login'));
    assert.ok(element('sl-err').textContent.includes('gebruikerscode'));
    element('sl_uc').value = 'AbCdEf12';
    context.doQrOnly();
    const login = calls.find((c) => c.name === 'login');
    assert.strictEqual(login.data.mode, 'smartlife_qr');
    assert.strictEqual(login.data.userCode, 'AbCdEf12');
    assert.strictEqual(element('sl_aid').value, 'test-access');
  });

  it('keeps the existing cloud login option and falls back to English', () => {
    const { context, element, calls } = ui('xx');
    context.doSmartLife();
    assert.strictEqual(calls.find((c) => c.name === 'login').data.mode, 'cloud');
    context.doAutoPair();
    assert.ok(element('auto-qr').textContent.startsWith('Connect with'));
  });

  it('synchronizes the guided interface across all Wi-Fi drivers', () => {
    const root = path.join(__dirname, '../..');
    const base = fs.readFileSync(path.join(root, 'drivers/wifi_generic/pair/configure.html'), 'utf8');
    for (const d of fs.readdirSync(path.join(root, 'drivers'))) {
      const f = path.join(root, 'drivers', d, 'pair/configure.html');
      if (d.startsWith('wifi_') && fs.existsSync(f)) {
        const other = fs.readFileSync(f, 'utf8');
        if (other.includes('function doAutoPair()')) {assert.strictEqual(other, base, d);}
      }
    }
  });
});

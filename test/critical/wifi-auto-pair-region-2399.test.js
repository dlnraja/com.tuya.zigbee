'use strict';
// Forum 140352 #2399: Western Europe login succeeded but returned no local keys.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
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

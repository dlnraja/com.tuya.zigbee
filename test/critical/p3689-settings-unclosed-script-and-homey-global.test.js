'use strict';
/**
 * P3689 - Forum 140352 #2372 (@Victor_Bicknese): App Settings infinite loading.
 * Ensures every <script> block is properly closed (no escaped <\/script>),
 * parses cleanly, and preserves a pre-existing window.Homey global so both
 * onHomeyReady and the ready() fallback timers dismiss the Athom spinner.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const _nodeTest = typeof globalThis.describe === 'function' && typeof globalThis.it === 'function'
  ? null
  : require('node:test');
const describe = _nodeTest ? _nodeTest.describe : globalThis.describe;
const it = _nodeTest ? _nodeTest.it : globalThis.it;

const SETTINGS = path.join(__dirname, '..', '..', 'settings', 'index.html');

function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    scripts.push(m[1]);
  }
  return scripts;
}

function makeSandbox(initialHomey) {
  const timers = [];
  const noopEl = () => ({
    value: '',
    textContent: '',
    innerHTML: '',
    checked: false,
    disabled: false,
    style: {},
    addEventListener() {},
    setAttribute() {},
    getAttribute() { return ''; },
    appendChild() {},
  });
  const doc = {
    readyState: 'complete',
    head: { appendChild() {} },
    body: { appendChild() {} },
    getElementById: () => noopEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => noopEl(),
    addEventListener() {},
  };
  const sandbox = {
    document: doc,
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout() {},
    Homey: initialHomey,
    navigator: { userAgent: 'Mozilla/5.0' },
  };
  sandbox.window = sandbox;
  return { sandbox, timers };
}

describe('P3689 settings unclosed script tag and window.Homey global', () => {
  it('balances all <script> open/close tags and forbids escaped closing tags', () => {
    const html = fs.readFileSync(SETTINGS, 'utf8');
    const opens = (html.match(/<script\b/gi) || []).length;
    const closes = (html.match(/<\/script>/gi) || []).length;
    assert.strictEqual(opens, closes, `Expected balanced <script> tags, got ${opens} opens vs ${closes} closes`);
    const escaped = html.match(/<\\\/[a-z]+>/gi) || [];
    assert.strictEqual(escaped.length, 0, `Unexpected escaped closing tags: ${escaped.join(', ')}`);
  });

  it('parses every inline <script> block cleanly with vm.Script', () => {
    const html = fs.readFileSync(SETTINGS, 'utf8');
    const scripts = extractInlineScripts(html);
    assert.ok(scripts.length >= 1, 'Expected at least one inline <script> block');
    scripts.forEach((src, i) => {
      assert.doesNotThrow(() => {
        new vm.Script(src, { filename: `settings-inline-${i + 1}.js` });
      }, `Inline script #${i + 1} must parse without syntax errors`);
    });
  });

  it('does not clobber window.Homey with bare var Homey = null', () => {
    const html = fs.readFileSync(SETTINGS, 'utf8');
    assert.ok(
      !/^\s*var\s+Homey\s*=\s*null\s*;/m.test(html),
      'settings/index.html must not declare bare `var Homey = null;`'
    );
  });

  it('calls ready() synchronously on normal onHomeyReady boot and preserves window.Homey', () => {
    const html = fs.readFileSync(SETTINGS, 'utf8');
    const scripts = extractInlineScripts(html);
    let readyCalls = 0;
    const homeyMock = {
      ready() { readyCalls += 1; },
      get() {},
      set() {},
      api() {},
    };
    const { sandbox } = makeSandbox(homeyMock);
    vm.createContext(sandbox);
    scripts.forEach((src, i) => {
      vm.runInContext(src, sandbox, { filename: `settings-normal-${i + 1}.js` });
    });
    assert.strictEqual(sandbox.window.Homey, homeyMock, 'window.Homey must not be overwritten to null');
    assert.strictEqual(typeof sandbox.window.onHomeyReady, 'function', 'window.onHomeyReady must be defined');
    sandbox.window.onHomeyReady(homeyMock);
    assert.strictEqual(readyCalls, 1, 'homey.ready() must run synchronously inside onHomeyReady');
  });

  it('rescues spinner via fallback timer when onHomeyReady never fires', () => {
    const html = fs.readFileSync(SETTINGS, 'utf8');
    const scripts = extractInlineScripts(html);
    let readyCalls = 0;
    const homeyMock = {
      ready() { readyCalls += 1; },
      get() {},
      set() {},
      api() {},
    };
    const { sandbox, timers } = makeSandbox(homeyMock);
    vm.createContext(sandbox);
    scripts.forEach((src, i) => {
      vm.runInContext(src, sandbox, { filename: `settings-fallback-${i + 1}.js` });
    });
    assert.strictEqual(readyCalls, 0, 'ready() should wait for onHomeyReady or fallback timer');
    const fbTimers = timers.filter((t) => t.ms >= 800 && t.ms <= 5000);
    assert.ok(fbTimers.length >= 2, `Expected fallback timers (800/2500/5000ms), found ${fbTimers.length}`);
    fbTimers.forEach((t) => t.fn());
    assert.strictEqual(readyCalls, 1, 'Fallback timer must call window.Homey.ready() exactly once');
  });
});

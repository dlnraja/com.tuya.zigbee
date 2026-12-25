'use strict';

/**
 * P3695 - Settings API route parity (fixes dead GET /wifi-fix-it on bastien-home)
 * and clear 403 Missing Scopes error reporting in Flow Repair settings.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;

const ROOT = path.join(__dirname, '..', '..');
const APP_JSON = path.join(ROOT, 'app.json');
const SETTINGS_HTML = path.join(ROOT, 'settings', 'index.html');
const API_JS = path.join(ROOT, 'api.js');

describe('P3695 settings API parity and permission error clarity', function () {
  it('declares every Homey.api path used by settings/index.html in app.json and api.js', () => {
    const app = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'));
    const html = fs.readFileSync(SETTINGS_HTML, 'utf8');
    const apiMod = require(API_JS);
    const apiSpec = app.api || {};
    const calls = [...html.matchAll(/Homey\.api\(\s*'([A-Z]+)'\s*,\s*'([^']+)'/g)];
    assert.ok(calls.length >= 4, 'expected settings/index.html to call Homey.api routes');
    for (const m of calls) {
      const method = m[1];
      const routePath = m[2];
      const hit = Object.entries(apiSpec).find(([, def]) => {
        if (!def || def.path !== routePath) { return false; }
        const methods = Array.isArray(def.method) ? def.method : [def.method];
        return methods.includes(method);
      });
      assert.ok(hit, 'missing app.json api route for ' + method + ' ' + routePath);
      assert.strictEqual(typeof apiMod[hit[0]], 'function', 'api.js missing export ' + hit[0]);
    }
  });

  it('does not expose /devices or /flow-remap/candidates as public endpoints', () => {
    const app = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'));
    const apiSpec = app.api || {};
    assert.notStrictEqual(apiSpec.getDevices && apiSpec.getDevices.public, true);
    assert.notStrictEqual(apiSpec.getFlowRecoveryCandidates && apiSpec.getFlowRecoveryCandidates.public, true);
  });

  it('runs api.getWifiFixIt cleanly with zero WiFi devices', async () => {
    const apiMod = require(API_JS);
    assert.strictEqual(typeof apiMod.getWifiFixIt, 'function');
    const fakeHomey = { drivers: { getDrivers: () => ({}) }, error: () => {}, log: () => {} };
    const res = await apiMod.getWifiFixIt({ homey: fakeHomey });
    assert.ok(res && typeof res === 'object', 'expected object response');
    assert.ok(Array.isArray(res.devices), 'expected devices array');
    assert.ok(Array.isArray(res.findings), 'expected findings array');
    assert.strictEqual(res.devices.length, 0);
  });

  it('surfaces Missing Scopes clearly in settings/index.html Flow Repair handlers', () => {
    const html = fs.readFileSync(SETTINGS_HTML, 'utf8');
    assert.ok(html.includes('function formatSettingsApiError('), 'missing helper');
    assert.ok(html.includes('Permission denied (Missing Scopes)'), 'missing scope message');
    assert.ok(html.includes('setSelectErrorOption(oldSel, devErrText)'), 'oldSel safe option');
    assert.ok(html.includes('Cannot load re-pair candidates'), 'candidates error message');
  });
});

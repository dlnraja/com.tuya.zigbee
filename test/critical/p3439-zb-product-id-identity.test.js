'use strict';
/**
 * P3439 - Homey's product id key is `zb_product_id` (homey-zigbeedriver + every Developer Tools
 * dump); `zb_model_id` is never set by Homey and getData() only holds { token }. Model-gated code
 * read '' on real devices. Seen in diag b75b10d2 (9.0.1646, HOBEIAN ZG-204ZK "not reporting at
 * all"): FALLBACK radar config -> 60 s dataQuery loop, DP101 burst, measure_luminance expected.
 */
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function fakeProto() {
  return {
    getSetting(k) { return this._s[k]; },
    getSettings() { return this._s; },
  };
}
function realDevice(settings) {
  // What Homey really gives a paired Zigbee device.
  return {
    _s: settings,
    getSetting(k) { return this._s[k]; },
    getSettings() { return this._s; },
    getStoreValue() { return undefined; },
    getData() { return { token: 't' }; },
  };
}

describe('P3439 zb_product_id identity alias', () => {
  it('aliases empty zb_model_id / zb_modelId reads to zb_product_id, real values win', () => {
    const { patchPrototype } = require('../../lib/utils/ZbIdentityAlias');
    const proto = fakeProto();
    assert.strictEqual(patchPrototype(proto), true);
    assert.strictEqual(patchPrototype(proto), false, 'idempotent');
    const d = Object.create(proto);
    d._s = { zb_product_id: 'ZG-204ZK', zb_manufacturer_name: 'HOBEIAN' };
    assert.strictEqual(d.getSetting('zb_model_id'), 'ZG-204ZK');
    assert.strictEqual(d.getSetting('zb_modelId'), 'ZG-204ZK');
    assert.strictEqual(d.getSetting('other'), undefined);
    assert.strictEqual(d.getSettings().zb_model_id, 'ZG-204ZK');
    assert.strictEqual(d._s.zb_model_id, undefined, 'never writes into Homey settings');
    const e = Object.create(proto);
    e._s = { zb_product_id: 'TS0601', zb_model_id: 'ZG-301Z' };
    assert.strictEqual(e.getSetting('zb_model_id'), 'ZG-301Z');
    const f = Object.create(proto);
    f._s = {};
    assert.strictEqual(f.getSetting('zb_model_id'), undefined);
  });

  it('app.js installs the alias on Homey.Device right after requiring homey', () => {
    const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const i = src.indexOf("require('./lib/utils/ZbIdentityAlias').install(Homey)");
    assert.ok(i > src.indexOf("const Homey = require('homey')"));
  });

  it('radar resolves HOBEIAN ZG-204ZK (needsPolling:false) from zb_product_id alone', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/device.js'), 'utf8');
    const body = src.slice(src.indexOf('_getRadarConfig() {'), src.indexOf('_getRadarConfig() {') + 1200);
    assert.ok(/getSetting\?\.\('zb_product_id'\)/.test(body));
    const { getSensorConfig } = require('../../drivers/presence_sensor_radar/configs.js');
    const cfg = getSensorConfig('HOBEIAN', 'ZG-204ZK');
    assert.strictEqual(cfg.configName, 'HOBEIAN_ZG204ZK');
    assert.strictEqual(cfg.needsPolling, false);
  });

  it('Ts020cRx recognises TS020C from zb_product_id alone (real Homey device shape)', () => {
    const Rx = require('../../lib/zigbee/Ts020cRx');
    assert.strictEqual(Rx.isTs020c(realDevice({ zb_product_id: 'TS020C', zb_manufacturer_name: '_TZ3250_n8vj4qkh' })), true);
    assert.strictEqual(Rx.isTs020c(realDevice({ zb_product_id: 'TS0202', zb_manufacturer_name: '_TZ3000_x' })), false);
  });

  it('soil_sensor ZS-301Z check reads zb_product_id first', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/soil_sensor/device.js'), 'utf8');
    const body = src.slice(src.indexOf('get isZs300TfVariant()'), src.indexOf('get isZs300TfVariant()') + 600);
    assert.ok(/getSetting\?\.\('zb_product_id'\)/.test(body));
    const { isZs300Tf } = require('../../lib/profiles/ZsSoil300TfProfile');
    assert.strictEqual(isZs300Tf('_TZE284_hdml1aav', 'TS0601'), true);
  });

  it('productIdOf prefers the real Homey key', () => {
    const { productIdOf } = require('../../lib/utils/ZbIdentityAlias');
    assert.strictEqual(productIdOf(realDevice({ zb_product_id: 'TS020C' })), 'TS020C');
    assert.strictEqual(productIdOf(null), '');
  });

  it('the old auto-fixers no longer rewrite zb_product_id into zb_model_id', () => {
    const a = fs.readFileSync(path.join(ROOT, 'scripts/automation/auto-fix-patterns.js'), 'utf8');
    const c = fs.readFileSync(path.join(ROOT, 'scripts/ci/pre-commit-checks.js'), 'utf8');
    assert.ok(!/const fix1 = fixZbProductId\(/.test(a));
    assert.ok(!/^\s*checkZbProductId\(content, file\);/m.test(c));
  });

  it('GH#632 TRV602Z: DP6 battery 0 is skipped (placeholder), real % passes, capped at 100', () => {
    const Cls = require('../../drivers/device_radiator_valve/device.js');
    const d = Object.create(Cls.prototype);
    d._resolveMfr = () => '_TZE204_ltwbm23f';
    d.getSetting = () => undefined;
    assert.strictEqual(d.dpProfile, 'trv602z');
    const m = d.dpMappings[6];
    assert.strictEqual(m.capability, 'measure_battery');
    assert.strictEqual(m.transform(0), null);
    assert.strictEqual(m.transform(87), 87);
    assert.strictEqual(m.transform(130), 100);
  });

  it('every api.js export has an app.json api spec (no _flowRemap boot error)', () => {
    const api = require('../../api.js');
    const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8')).api || {};
    const missing = Object.keys(api).filter((k) => !spec[k]);
    assert.deepStrictEqual(missing, []);
    assert.strictEqual(typeof api.previewFlowRemap, 'function');
  });
});

'use strict';
/**
 * P3473 - GH#674 (LCD temperature/humidity sensor shown "unavailable" after 9.0.164x).
 *
 * Verification of the P3439 hypothesis (zb_model_id now answers with zb_product_id): none of the
 * app's own availability paths can fire for a sensor that Homey matched through a driver's own
 * manifest. This pins that, so a later registry or alias change cannot silently start marking a
 * correctly paired LCD sensor "unavailable".
 *
 *  - the wrong-driver guard (TuyaZigbeeDevice._warnIfMisattributedDriver) is the only
 *    model-gated setUnavailable: it needs registry.isForbiddenDriver(mfr, pid, driverId)
 *    (or isForbiddenPlacement for a blank pid) to be true;
 *  - the P3439 alias is read-only: it never writes, never touches availability.
 */
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const DRIVERS = path.join(ROOT, 'drivers');
const reg = require('../../lib/pairing/UserMisattributionRegistry');

function lc(a) { return (Array.isArray(a) ? a : a == null ? [] : [a]).map((x) => String(x).toLowerCase()); }

function manifests() {
  const out = {};
  for (const id of fs.readdirSync(DRIVERS)) {
    const f = path.join(DRIVERS, id, 'driver.compose.json');
    if (!fs.existsSync(f)) { continue; }
    try {
      const z = JSON.parse(fs.readFileSync(f, 'utf8')).zigbee || {};
      out[id] = { mfr: lc(z.manufacturerName), pid: lc(z.productId), rawMfr: z.manufacturerName || [], rawPid: z.productId || [] };
    } catch (_e) { /* not a zigbee manifest */ }
  }
  return out;
}

describe('P3473 GH#674 LCD sensor availability (P3439 hypothesis check)', () => {
  it('no registry case forbids a driver that itself lists that exact manufacturer + product id', () => {
    const m = manifests();
    const clashes = [];
    for (const c of reg.loadRegistry().cases || []) {
      let mfrs = lc(c.mfr);
      let pids = lc(c.productId);
      if (!mfrs.length && Array.isArray(c.couple)) {
        mfrs = c.couple.map((x) => String(x).split('+')[0].toLowerCase());
        pids = c.couple.map((x) => String(x).split('+')[1] || '').filter(Boolean).map((x) => x.toLowerCase());
      }
      for (const d of c.forbiddenDrivers || []) {
        const mf = m[d];
        if (!mf) { continue; }
        const mHit = mfrs.filter((x) => mf.mfr.includes(x));
        const pHit = pids.length ? pids.filter((x) => mf.pid.includes(x)) : ['*'];
        if (mHit.length && pHit.length) { clashes.push(`${c.id}: ${d} <- ${mHit[0]}+${pHit[0]}`); }
      }
    }
    assert.deepStrictEqual(clashes, [], `registry contradicts a driver manifest: ${clashes.slice(0, 5).join('; ')}`);
  });

  it('every manifest couple of every LCD temperature/humidity driver passes the wrong-driver guard', () => {
    const m = manifests();
    const ids = Object.keys(m).filter((id) => /lcdtemphumid/.test(id));
    assert.ok(ids.length >= 3, 'LCD drivers present');
    let combos = 0;
    const blocked = [];
    for (const id of ids) {
      const { rawMfr, rawPid } = m[id];
      const pids = rawPid.length ? rawPid : [''];
      for (const mfr of rawMfr) {
        for (const pid of pids) {
          combos += 1;
          // real pid (what getSetting('zb_model_id') now returns through the P3439 alias)
          if (pid && reg.isForbiddenDriver(mfr, pid, id)) { blocked.push(`${id} ${mfr}+${pid}`); }
          // blank pid (what it returned before the alias)
          if (reg.isForbiddenPlacement(mfr, id)) { blocked.push(`${id} ${mfr}+(blank)`); }
        }
      }
    }
    assert.ok(combos > 0);
    assert.deepStrictEqual(blocked, [], `guard would mark these paired LCD sensors unavailable: ${blocked.slice(0, 5).join('; ')}`);
  });

  it('LCD device classes never call setUnavailable / markOffline themselves', () => {
    for (const id of fs.readdirSync(DRIVERS).filter((d) => /^lcdtemphumid/.test(d))) {
      const f = path.join(DRIVERS, id, 'device.js');
      if (!fs.existsSync(f)) { continue; }
      const src = fs.readFileSync(f, 'utf8');
      assert.ok(!/setUnavailable|markOffline|markUnavailable/.test(src), `${id}/device.js`);
    }
  });

  it('the P3439 alias is read-only: no availability, warning or settings writes', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib', 'utils', 'ZbIdentityAlias.js'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!/setUnavailable|setAvailable|setWarning|unsetWarning|setSettings|setStoreValue/.test(src));
    const { patchPrototype } = require('../../lib/utils/ZbIdentityAlias');
    const proto = {
      getSetting(k) { return this._s[k]; },
      getSettings() { return this._s; },
      setUnavailable() { throw new Error('alias must not touch availability'); },
    };
    patchPrototype(proto);
    const d = Object.create(proto);
    d._s = { zb_product_id: 'TS0201', zb_manufacturer_name: 'x' };
    assert.strictEqual(d.getSetting('zb_model_id'), 'TS0201');
    assert.deepStrictEqual(Object.keys(d._s).sort(), ['zb_manufacturer_name', 'zb_product_id']);
    assert.strictEqual(d.getSettings().zb_model_id, 'TS0201');
    assert.strictEqual(d._s.zb_model_id, undefined);
  });

  it('wrong-driver guard is the only model-gated setUnavailable in the sensor bases', () => {
    const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
    const calls = (src) => (src.match(/\.setUnavailable\??\.?\(/g) || []).length;
    // TuyaZigbeeDevice: exactly the wrong-driver guard; UnifiedSensorBase: exactly the phantom
    // (subDeviceId) guard, which does not read the model id at all.
    assert.strictEqual(calls(rd('lib/tuya/TuyaZigbeeDevice.js')), 1);
    assert.strictEqual(calls(rd('lib/devices/UnifiedSensorBase.js')), 1);
    assert.match(rd('lib/devices/UnifiedSensorBase.js'), /subDeviceId !== undefined[\s\S]{0,400}setUnavailable/);
  });
});

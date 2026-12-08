'use strict';
/**
 * P3524 - ZG-205Z/A 5.8GHz/24GHz presence radar (TS0225 + _TZE200_2aaelwxk / _TZE200_crq3r3la, HOBEIAN|CK-BL702-MWS-01(7016)).
 * PROFILE STATUS: UNCONFIRMED (owner rule t1135u: implement the best-evidence profile, flag it, keep safe fallbacks).
 * Sources (agree DP by DP): Z2M zigbee-herdsman-converters src/devices/hobeian.ts ZG-205Z/A (Koenkk + contributors,
 * Zigbee2MQTT #18612 / #19803), ZHA zha-device-handlers zhaquirks/tuya/tuya_motion.py TS0225 quirk (zigpy contributors).
 * Interview signature (Z2M #19803, ZHA #2551, Johan #506/#831): mains router, EP1 0x0402, 0x0000 0x0003 0x0400 0x0500
 * 0xE000 0xE002 0xEE00 0xEF00. The battery ZG-204ZM map stays on _TZE200_2aaelwxk|TS0601.
 */
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const cfgMod = require('../../drivers/presence_sensor_radar/configs.js');
const { getSensorConfig, SENSOR_CONFIGS } = cfgMod;
const Radar = require('../../drivers/presence_sensor_radar/device.js');

function fakeRadar(mfr, pid, cached) {
  const d = Object.create(Radar.prototype);
  const settings = { zb_manufacturer_name: mfr, zb_product_id: pid, zb_model_id: pid };
  d.log = () => {};
  d.error = () => {};
  d.getSetting = (k) => settings[k];
  d.getStoreValue = () => undefined;
  d.getData = () => ({ manufacturerName: mfr, modelId: pid, productId: pid });
  d.hasCapability = () => false;
  d.getCapabilityValue = () => null;
  d._cachedRadarConfig = cached || getSensorConfig(mfr, pid);
  d._getRadarConfig = () => d._cachedRadarConfig;
  return d;
}

const COUPLES = [
  ['_TZE200_2aaelwxk', 'TS0225'], ['_TZE200_crq3r3la', 'TS0225'],
  ['_TZD200_sjq0qok6', 'TS0225'], ['_TZD200_1a9lu9iy', 'TS0225'],
  ['HOBEIAN', 'CK-BL702-MWS-01(7016)'], ['_TZE200_crq3r3la', 'CK-BL702-MWS-01(7016)'],
];

describe('P3524 ZG-205Z/A routing (exact couples from zhc hobeian.ts + ZHA tuya_motion.py)', () => {
  it('routes every zhc fingerprint couple (any case) to HOBEIAN_ZG205ZA', () => {
    for (const [m, p] of COUPLES) {
      assert.strictEqual(getSensorConfig(m, p).configName, 'HOBEIAN_ZG205ZA', `${m}|${p}`);
      assert.strictEqual(getSensorConfig(m.toUpperCase(), p.toLowerCase()).configName, 'HOBEIAN_ZG205ZA', `${m}|${p} case`);
    }
    for (const pid of ['ZG-205Z/A', 'HS205Z/A', 'HS205Z']) {
      assert.strictEqual(getSensorConfig('', pid).configName, 'HOBEIAN_ZG205ZA', pid);
      assert.strictEqual(getSensorConfig('HYSYIOT', pid).configName, 'HOBEIAN_ZG205ZA', `HYSYIOT ${pid}`);
    }
  });

  it('never captures the ZG-204ZM (TS0601) or any other TS0225 / 7016 device', () => {
    assert.strictEqual(getSensorConfig('_TZE200_2aaelwxk', 'TS0601').configName, 'HOBEIAN_ZG204ZM');
    assert.strictEqual(getSensorConfig('_TZE200_2aaelwxk', '').configName, 'HOBEIAN_ZG204ZM', 'blank pid keeps the old route');
    assert.strictEqual(getSensorConfig('HOBEIAN', 'ZG-204ZM').configName, 'HOBEIAN_ZG204ZM');
    assert.notStrictEqual(getSensorConfig('eWeLink', 'CK-BL702-MWS-01(7016)').configName, 'HOBEIAN_ZG205ZA');
    assert.notStrictEqual(getSensorConfig('ZGAF-205L', 'CK-BL702-MWS-01(7016)').configName, 'HOBEIAN_ZG205ZA');
    // Linptech / Moes (IAS + 0xE002), ZG-205ZL, ZG-225Z gas: other TS0225 families
    for (const m of ['_TZ3218_awarhusb', '_TZE200_hl0ss9oa', '_TZE200_y4mdop0b', '_TZE200_p6fuhvez', '_TZE200_aj0oxo1i', '_TZ321C_fkzihax8']) {
      assert.notStrictEqual(getSensorConfig(m, 'TS0225').configName, 'HOBEIAN_ZG205ZA', m);
    }
    assert.strictEqual(getSensorConfig('_TZE200_hl0ss9oa', 'TS0225').configName, 'ZY_M100_STANDARD');
    assert.strictEqual(getSensorConfig('_TZE204_2aaelwxk', 'TS0225').configName, 'HOBEIAN_ZG204ZM', 'no invented _TZE204_ TS0225 couple');
  });

  it('a late modelId upgrades the cached ZG-204ZM route once (mfr resolved first)', () => {
    const d = fakeRadar('_TZE200_2aaelwxk', '', getSensorConfig('_TZE200_2aaelwxk', ''));
    assert.strictEqual(d._cachedRadarConfig.configName, 'HOBEIAN_ZG204ZM');
    const probe = Object.create(Radar.prototype);
    probe.log = () => {};
    probe.error = () => {};
    probe.getStoreValue = () => undefined;
    probe.getData = () => ({});
    probe._armRadarDynCapGuards = () => {};
    probe._healRadarPhantomCaps = async () => {};
    probe._applyRadarCapabilityProfile = async () => {};
    probe._healZg204zkStaleBattery10 = async () => {};
    let pid = '';
    probe.getSetting = (k) => ({ zb_manufacturer_name: '_TZE200_2aaelwxk', zb_product_id: pid, zb_model_id: pid }[k]);
    probe._cachedRadarConfig = getSensorConfig('_TZE200_2aaelwxk', '');
    assert.strictEqual(probe._getRadarConfig().configName, 'HOBEIAN_ZG204ZM');
    pid = 'TS0225';
    assert.strictEqual(probe._getRadarConfig().configName, 'HOBEIAN_ZG205ZA');
  });
});

describe('P3524 ZG-205Z/A DP map follows zhc hobeian.ts + ZHA (unconfirmed profile, dedicated, not the ZG-204ZM map)', () => {
  const c = SENSOR_CONFIGS.HOBEIAN_ZG205ZA;
  it('flags itself unconfirmed and keeps HOBEIAN out of the manufacturer keys', () => {
    assert.strictEqual(c.unconfirmed, true);
    assert.deepStrictEqual(c.sensors, []);
    const src = fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/configs.js'), 'utf8');
    assert.ok(/PROFILE STATUS: UNCONFIRMED/.test(src));
  });

  it('exact DP list: 1,2,4,101,102,104-109,122,123 and nothing from the ZG-204ZM battery map', () => {
    assert.deepStrictEqual(Object.keys(c.dpMap).map(Number).sort((a, b) => a - b), [1, 2, 4, 101, 102, 104, 105, 106, 107, 108, 109, 122, 123]);
    assert.strictEqual(c.dpMap[1].cap, 'alarm_motion');
    assert.strictEqual(c.dpMap[1].type, 'presence_bool');
    assert.strictEqual(c.dpMap[106].cap, 'measure_luminance');
    assert.strictEqual(c.dpMap[106].type, 'lux_direct');
    assert.ok(!c.dpMap[106].divisor, 'DP106 is raw lux (zhc raw, ZHA illuminance_lux)');
    assert.strictEqual(c.dpMap[4].divisor, 100);
    assert.strictEqual(c.dpMap[104].divisor, 100);
    assert.strictEqual(c.dpMap[108].divisor, 100);
    assert.strictEqual(c.dpMap[123].divisor, 100);
    assert.strictEqual(c.dpMap[122].divisor, 100);
    assert.strictEqual(c.dpMap[102].max, 28800);
    assert.strictEqual(c.dpMap[107].type, 'bool');
    assert.ok(!c.dpMap[121] && !c.dpMap[3] && !c.dpMap[9], 'no battery / DP3 / DP9 on a mains router');
    assert.notDeepStrictEqual(c.dpMap, SENSOR_CONFIGS.HOBEIAN_ZG204ZM.dpMap);
    assert.strictEqual(SENSOR_CONFIGS.HOBEIAN_ZG204ZM.dpMap[122].setting, 'motion_detection_mode', 'ZG-204ZM DP122 untouched');
    assert.strictEqual(c.exactDpMap, true);
  });

  it('standard class capabilities: motion + lux, no battery, no relay button, mains router', () => {
    assert.strictEqual(c.mainsPowered, true);
    assert.strictEqual(c.battery, false);
    const d = fakeRadar('_TZE200_2aaelwxk', 'TS0225');
    assert.strictEqual(d.mainsPowered, true);
    const caps = d.sensorCapabilities;
    assert.ok(caps.includes('alarm_motion'));
    assert.ok(caps.includes('measure_luminance'));
    assert.ok(!caps.includes('measure_battery') && !caps.includes('alarm_battery'));
    assert.ok(!caps.includes('button.1'));
    assert.ok(!caps.includes('measure_temperature') && !caps.includes('measure_humidity'));
    const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/driver.compose.json'), 'utf8'));
    assert.strictEqual(compose.class, 'sensor');
  });

  it('exactDpMap: generic HOBEIAN / crq3r3la variation DPs do not leak into the mapping', () => {
    const d = fakeRadar('HOBEIAN', 'CK-BL702-MWS-01(7016)');
    d._dynamicDpMappings = { 3: { capability: 'measure_luminance.distance' }, 121: { capability: 'measure_battery' }, 1: { capability: 'x' } };
    const m = d.dpMappings;
    assert.deepStrictEqual(Object.keys(m).map(Number).sort((a, b) => a - b), Object.keys(c.dpMap).map(Number).sort((a, b) => a - b));
    assert.strictEqual(m[1].cap, 'alarm_motion');
    const z = fakeRadar('HOBEIAN', 'ZG-204ZM');
    z._dynamicDpMappings = { 3: { capability: 'measure_luminance.distance' } };
    assert.ok(z.dpMappings[3], 'ZG-204ZM keeps the merged variation map');
  });
});

describe('P3524 ZG-205Z/A parallel RX layers: EF00 primary, IAS and ZCL lux fallback only', () => {
  const Base = Object.getPrototypeOf(Radar.prototype);
  it('IAS motion is a fallback until the first DP1 frame, then ignored', () => {
    const d = fakeRadar('_TZE200_2aaelwxk', 'TS0225');
    const cfg = d._getRadarConfig();
    assert.strictEqual(typeof Base._radarIasFallbackBlocked, 'function');
    assert.strictEqual(d._radarIasFallbackBlocked(cfg), false, 'no DP1 yet: IAS may drive motion');
    d._dp1SeenAt = Date.now();
    assert.strictEqual(d._radarIasFallbackBlocked(cfg), true, 'DP1 seen: EF00 wins');
    assert.strictEqual(d._radarIasFallbackBlocked({}), false);
    assert.strictEqual(d._radarIasFallbackBlocked(null), false);
    const src = fs.readFileSync(path.join(ROOT, 'lib/devices/UnifiedSensorBase.js'), 'utf8');
    assert.match(src, /radarCfgIas\?\.noIasMotion === true \|\| this\._radarIasFallbackBlocked\(radarCfgIas\)/, 'noIasMotion stays unconditional (P3432b)');
    assert.match(src, /radarCfgZcl\?\.noIasMotion === true \|\| this\._radarIasFallbackBlocked\(radarCfgZcl\)/);
  });

  it('ZCL 0x0400 lux is a fallback until DP106 was seen (Z2M #19803: ZCL reads 100x too high)', () => {
    const d = fakeRadar('_TZE200_2aaelwxk', 'TS0225');
    assert.strictEqual(d._zclLuxSuppressed(), false);
    d._luxDpSeenAt = Date.now();
    assert.strictEqual(d._zclLuxSuppressed(), true);
    const z = fakeRadar('_TZE200_2aaelwxk', 'TS0601');
    z._luxDpSeenAt = Date.now();
    assert.strictEqual(z._zclLuxSuppressed(), false, 'ZG-204ZM unchanged');
  });

  it('_handleDP stamps DP1 / DP106 on this profile only', () => {
    const d = fakeRadar('_TZE200_2aaelwxk', 'TS0225');
    d._p3470FlushPendingOnWake = () => {};
    d._handleStaticDP = () => 'static';
    d._sendTimeSyncIfNeeded = () => {};
    d.updateRadioActivity = () => {};
    d._parseValue = (v) => v;
    d._handleDP(1, true);
    d._handleDP(106, 321);
    assert.ok(d._dp1SeenAt > 0 && d._luxDpSeenAt > 0);
    const z = fakeRadar('_TZE200_2aaelwxk', 'TS0601');
    z._p3470FlushPendingOnWake = () => {};
    z._handleStaticDP = () => 'static';
    z._sendTimeSyncIfNeeded = () => {};
    z.updateRadioActivity = () => {};
    z._parseValue = (v) => v;
    z._handleDP(1, true);
    z._handleDP(106, 321);
    assert.ok(!z._dp1SeenAt && !z._luxDpSeenAt);
  });
});

describe('P3524 ZG-205Z/A TX: shared radar settings alias onto the zhc setting names', () => {
  const c = SENSOR_CONFIGS.HOBEIAN_ZG205ZA;
  it('every alias target is a dpMap setting and every alias source is a declared radar setting', () => {
    // declared = driver.settings.compose.json (shipped page) or driver.compose.json settings (older branches ship a different page)
    const ids = new Set();
    const walk = (a) => { for (const x of (Array.isArray(a) ? a : [])) { if (x.type === 'group') {walk(x.children || []);} else if (x.id) {ids.add(x.id);} } };
    walk(JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/driver.settings.compose.json'), 'utf8')));
    walk(JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/driver.compose.json'), 'utf8')).settings);
    const targets = new Set(Object.values(c.dpMap).map((m) => m.setting).filter(Boolean));
    for (const [src, dst] of Object.entries(c.settingAliases)) {
      assert.ok(ids.has(src), `alias source ${src} is a declared setting`);
      assert.ok(targets.has(dst), `alias target ${dst} is a dpMap setting`);
    }
  });

  it('onSettings writes departure_delay -> DP102, detection_range -> DP4 (x100), nothing on other models', async () => {
    const run = async (mfr, pid, changed, vals) => {
      const d = fakeRadar(mfr, pid);
      const sent = [];
      d._sendRadarDP = async (dp, v, t) => { sent.push([dp, v, t]); return true; };
      d._p3470RememberPending = () => {};
      await d.onSettings({ oldSettings: {}, newSettings: vals, changedKeys: changed });
      return sent;
    };
    const a = await run('_TZE200_2aaelwxk', 'TS0225', ['departure_delay', 'detection_range', 'radar_sensitivity'],
      { departure_delay: 120, detection_range: 5, radar_sensitivity: 6 });
    assert.deepStrictEqual(a.map((x) => x[0]).sort((x, y) => x - y), [2, 4, 102]);
    assert.strictEqual(a.find((x) => x[0] === 102)[1], 120);
    assert.strictEqual(a.find((x) => x[0] === 4)[1], 500);
    assert.strictEqual(a.find((x) => x[0] === 2)[1], 6);
    const b = await run('_TZE200_2aaelwxk', 'TS0601', ['departure_delay'], { departure_delay: 120 });
    assert.ok(!b.some((x) => x[0] === 102), 'ZG-204ZM: alias is not applied');
  });
});

describe('P3524 ZG-205Z/A hosting and fingerprint DB (cartesian product aware)', () => {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  const owners = (mfr, pid) => app.drivers.filter((x) => x.zigbee
    && (x.zigbee.manufacturerName || []).some((m) => m.toLowerCase() === mfr.toLowerCase())
    && (x.zigbee.productId || []).includes(pid)).map((x) => x.id);

  it('the hosted couples sit on presence_sensor_radar only; the other-family TS0225 mfrs are untouched', () => {
    for (const [m, p] of [['_TZE200_2aaelwxk', 'TS0225'], ['_TZE200_crq3r3la', 'TS0225'], ['HOBEIAN', 'CK-BL702-MWS-01(7016)'], ['_TZE200_crq3r3la', 'CK-BL702-MWS-01(7016)']]) {
      assert.deepStrictEqual(owners(m, p), ['presence_sensor_radar'], `${m}|${p}`);
    }
    assert.deepStrictEqual(owners('_TZE200_2aaelwxk', 'TS0601'), ['presence_sensor_radar'], 'ZG-204ZM still hosted');
  });

  it('fingerprint DB declares the three hosted couples as mains tuya_dp (unconfirmed)', () => {
    const { FINGERPRINT_DB } = require('../../lib/DeviceFingerprintDB.js');
    for (const k of ['_TZE200_2aaelwxk|TS0225', '_TZE200_crq3r3la|TS0225', 'HOBEIAN|CK-BL702-MWS-01(7016)']) {
      assert.strictEqual(FINGERPRINT_DB[k].driver, 'presence_sensor_radar', k);
      assert.strictEqual(FINGERPRINT_DB[k].powerSource, 'mains', k);
      assert.ok(/UNCONFIRMED/.test(FINGERPRINT_DB[k].notes), k);
    }
    assert.strictEqual(FINGERPRINT_DB['_TZE200_2aaelwxk|TS0601'].powerSource, 'battery');
  });
});

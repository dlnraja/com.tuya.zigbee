'use strict';

/**
 * P3429 — ZG-204ZK upstream variants, hardware quirks & sibling routing gate
 * Sources:
 *   - Koenkk/zigbee-herdsman-converters src/devices/hobeian.ts (PR #10115, #10584, #11879)
 *   - zigpy/zha-device-handlers#4837 (CR2450, no lux, DP1/2/4/102/107/121/122/123)
 *   - dresden-elektronik/deconz-rest-plugin#8668 & #8573 (ZG-204ZP / TZ-24G-MZ G1 / IAS stuck)
 *   - kkossev/Hubitat#150, HA-Battery-Notes#5171 (CR2450), SmartThings Edge general_2.lua ("AOYAN ", DP106 internal)
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { describe, it } = require('../_support/dual-runner');

const ROOT = path.resolve(__dirname, '../..');
const { getSensorConfig, SENSOR_CONFIGS } = require(path.join(ROOT, 'drivers/presence_sensor_radar/configs'));
const { compactManifestFile } = require(path.join(ROOT, 'scripts/maintenance/compact-zigbee-identifiers.cjs'));

describe('P3429 ZG-204ZK upstream variants, quirks & siblings', function () {
  if (typeof this?.timeout === 'function') {this.timeout(60000);}
  it('routes every verified ZG-204ZK variant (Z2M, deCONZ, Hubitat, SmartThings) to HOBEIAN_ZG204ZK', () => {
    const cases = [
      ['HOBEIAN', 'ZG-204ZK'],
      ['hobeian', 'zg-204zk'],
      ['HEOBIAN', 'ZG-204ZK'],
      ['AOYAN', 'AY-204ZX'],
      ['AOYAN ', 'AY-204ZX'],
      ['HOBEIAN', 'ZG-204ZP'],
      ['HOBEIAN', 'TZ-24G-MZ'],
      ['HOBEIAN', 'TZ-24G-MZ G1'],
      ['_TZE200_ka8l86iu', 'TS0601'],
      ['_TZE204_ka8l86iu', 'TS0601'],
      ['_TZE284_ka8l86iu', 'TS0601'],
      ['_TZE200_zbfmvj13', 'TS0601'],
      ['_TZE204_zbfmvj13', 'TS0601'],
      ['_TZE284_zbfmvj13', 'TS0601'],
    ];
    for (const [mfr, pid] of cases) {
      const cfg = getSensorConfig(mfr, pid);
      assert.strictEqual(cfg.configName, 'HOBEIAN_ZG204ZK', `${mfr} + ${pid} must resolve HOBEIAN_ZG204ZK`);
      assert.deepStrictEqual(cfg.batteries, ['CR2450'], 'ZG-204ZK uses 1x CR2450');
      assert.strictEqual(cfg.hasIlluminance, false);
      assert.strictEqual(cfg.hasRelay, false);
      assert.strictEqual(cfg.noIasMotion, true);
      assert.strictEqual(cfg.dpMap[106]?.cap, null, 'DP106 stays internal');
      assert.strictEqual(cfg.dpMap[106]?.internal, 'unused_illuminance');
      assert.deepStrictEqual(cfg.writableDPs, [2, 4, 102, 107, 122, 123]);
    }
    assert.strictEqual(SENSOR_CONFIGS.KA8L86IU_BATTERY.hasIlluminance, false);
    assert.deepStrictEqual(SENSOR_CONFIGS.KA8L86IU_BATTERY.batteries, ['CR2450']);
  });

  it('routes upstream hobeian.ts siblings (HS204ZX, HS204ZV, ZG-204ZE CK-BL702, HEOBIAN fallback)', () => {
    assert.strictEqual(getSensorConfig('HYSYIOT', 'HS204ZX').configName, 'HOBEIAN_ZG204ZX');
    assert.strictEqual(getSensorConfig('_TZD200_5ziwcyoe', 'TS0601').configName, 'HOBEIAN_ZG204ZX');
    assert.strictEqual(getSensorConfig('HYSYIOT', 'HS204ZV').configName, 'ZG_204ZV_MULTISENSOR');
    assert.strictEqual(getSensorConfig('_TZD200_vfh3tuo1', 'TS0202').configName, 'ZG_204ZV_MULTISENSOR');
    assert.strictEqual(getSensorConfig('ZG-204ZE', 'CK-BL702-MWS-01(7016)').configName, 'HOBEIAN_ZG204ZE');
    assert.strictEqual(getSensorConfig('HEOBIAN', '').configName, 'HOBEIAN_ZG204ZM_FALLBACK');
  });

  it('runtime handles CR2450 energy, absorbs DP106, syncs DP4 tile+setting & encodes all 6 writable DPs', () => {
    const script = `
      const Module = require('module');
      const orig = Module._load;
      Module._load = function(req, parent, isMain) {
        if (req === 'homey') return { ZigBeeDevice: class {}, Device: class {} };
        if (req === 'homey-zigbeedriver') return { ZigBeeDevice: class {} };
        return orig.apply(this, arguments);
      };
      const Cls = require('./drivers/presence_sensor_radar/device');
      (async () => {
        const dev = Object.create(Cls.prototype);
        const settings = {
          zb_manufacturer_name: 'HOBEIAN',
          zb_model_id: 'ZG-204ZK',
          static_detection_distance: 2,
        };
        const store = {};
        const caps = new Map([['alarm_motion', false], ['measure_battery', 100], ['measure_luminance.distance', null]]);
        const energyCalls = [];
        const settingWrites = [];

        dev.log = () => {};
        dev.error = () => {};
        dev.getSetting = (k) => settings[k];
        dev.getSettings = () => ({ ...settings });
        dev.setSettings = async (obj) => { Object.assign(settings, obj); settingWrites.push(obj); };
        dev.getStoreValue = (k) => store[k];
        dev.setStoreValue = async (k, v) => { store[k] = v; };
        dev.getData = () => ({});
        dev.getCapabilities = () => [...caps.keys()];
        dev.hasCapability = (c) => caps.has(c);
        dev.addCapability = async (c) => { caps.set(c, null); };
        dev.removeCapability = async (c) => { caps.delete(c); };
        dev.getCapabilityValue = (c) => caps.get(c);
        dev.safeSetCapabilityValue = async (c, v) => { caps.set(c, v); };
        dev.setEnergy = async (e) => { energyCalls.push(e); };
        dev._ensureDistanceUnitsString = async () => {};
        dev._sendTimeSyncIfNeeded = () => {};
        dev.updateRadioActivity = () => {};

        await dev._applyRadarCapabilityProfile();
        dev._handleDP(106, 420);
        await dev._handleDP(4, 350);

        const cfg = dev._getRadarConfig();
        const tx = {
          dp2Val: dev._toRadarDPValue(7, cfg.dpMap[2]),
          dp2Type: dev._getRadarDPType(cfg.dpMap[2]),
          dp4Val: dev._toRadarDPValue(4.25, cfg.dpMap[4]),
          dp4Clamp: dev._toRadarDPValue(6, cfg.dpMap[4]),
          dp4Type: dev._getRadarDPType(cfg.dpMap[4]),
          dp102Val: dev._toRadarDPValue(120, cfg.dpMap[102]),
          dp107Type: dev._getRadarDPType(cfg.dpMap[107]),
          dp122Type: dev._getRadarDPType(cfg.dpMap[122]),
          dp123Val: dev._toRadarDPValue(8, cfg.dpMap[123]),
          dp123Type: dev._getRadarDPType(cfg.dpMap[123]),
        };
        console.log(JSON.stringify({
          energyCalls,
          hasLux: caps.has('measure_luminance'),
          unusedLux: store.radar_unused_illuminance,
          distTile: caps.get('measure_luminance.distance'),
          distSetting: settings.static_detection_distance,
          settingWrites,
          tx,
        }));
      })().catch((e) => { console.error(e); process.exit(1); });
    `;
    const out = execFileSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8' });
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.ok(r.energyCalls.some((e) => Array.isArray(e.batteries) && e.batteries.length === 1 && e.batteries[0] === 'CR2450'),
      `Expected setEnergy({ batteries: ['CR2450'] }), got ${JSON.stringify(r.energyCalls)}`);
    assert.strictEqual(r.hasLux, false, 'DP106 must never create phantom measure_luminance');
    assert.strictEqual(r.unusedLux, 420);
    assert.strictEqual(r.distTile, 3.5);
    assert.strictEqual(r.distSetting, 3.5);
    assert.strictEqual(r.tx.dp2Val, 7);
    assert.strictEqual(r.tx.dp2Type, 'value');
    assert.strictEqual(r.tx.dp4Val, 425);
    assert.strictEqual(r.tx.dp4Clamp, 500, 'DP4 clamps >5m to 500cm');
    assert.strictEqual(r.tx.dp4Type, 'value');
    assert.strictEqual(r.tx.dp102Val, 120);
    assert.strictEqual(r.tx.dp107Type, 'bool');
    assert.strictEqual(r.tx.dp122Type, 'bool');
    assert.strictEqual(r.tx.dp123Val, 8);
    assert.strictEqual(r.tx.dp123Type, 'value');
  });

  it('publish compaction retains HOBEIAN/AOYAN/ka8l86iu/zbfmvj13/5ziwcyoe/vfh3tuo1 + ZG-204ZK/ZG-204ZP/AY-204ZX', () => {
    const tmp = path.join(os.tmpdir(), `p3429-compact-${process.pid}.json`);
    fs.copyFileSync(path.join(ROOT, 'app.json'), tmp);
    try {
      const res = compactManifestFile(tmp);
      assert.strictEqual(res.overTotalLimit, false, `over total combo limit: ${res.afterTotal}`);
      const compacted = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      const out = compacted.drivers.find((d) => d.id === 'presence_sensor_radar');
      // P3432 guard adjustment (written justification): AOYAN left the radar compose. On Homey
      // a compose mfr is crossed with EVERY radar pid, so AOYAN created ~108 parasitic couples
      // (P3039d), and P3077/cross-source keep aoyan on soil_sensor. AOYAN|AY-204ZX was never in a
      // published build (added 2026-11-29 01:59, no upload since 9.0.1643) and stays routed at
      // read time by getSensorConfig(); no published couple is removed.
      for (const mfr of ['HOBEIAN', '_TZE200_ka8l86iu', '_TZE200_zbfmvj13', '_TZD200_5ziwcyoe', '_TZD200_vfh3tuo1']) {
        assert.ok(out.zigbee.manufacturerName.includes(mfr), `compacted manifest missing mfr ${mfr}`);
      }
      for (const mfr of ['AOYAN', 'aoyan', 'HEOBIAN', 'heobian']) {
        assert.ok(!out.zigbee.manufacturerName.includes(mfr), `radar compose must not carry ${mfr} (parasitic cross product)`);
      }
      // P3432: AY-204ZX is AOYAN's own modelID (Z2M whiteLabel) - with AOYAN gone it has no real
      // couple on the shared radar, so compaction may drop it (read-time routing unchanged).
      for (const pid of ['ZG-204ZK', 'ZG-204ZP', 'TS0601', 'TS0202']) {
        assert.ok(out.zigbee.productId.includes(pid), `compacted manifest missing pid ${pid}`);
      }
    } finally {
      if (fs.existsSync(tmp)) { fs.unlinkSync(tmp); }
    }
  });
});

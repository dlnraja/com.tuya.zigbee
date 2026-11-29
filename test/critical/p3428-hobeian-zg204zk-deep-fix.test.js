'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { describe, it } = require('../_support/dual-runner');

const ROOT = path.resolve(__dirname, '../..');

describe('P3428 HOBEIAN ZG-204ZK (#2281) deep pairing, publish-compact & runtime fix', function () {
  if (typeof this?.timeout === 'function') {this.timeout(60000);}
  it('getSensorConfig resolves HOBEIAN_ZG204ZK with DP4 distance cap, battery DP121, no relay & no lux', () => {
    const { getSensorConfig } = require('../../drivers/presence_sensor_radar/configs');
    for (const [mfr, pid] of [
      ['HOBEIAN', 'ZG-204ZK'],
      ['hobeian', 'zg-204zk'],
      ['Hobeian', 'Zg-204zk'],
      ['HEOBIAN', 'ZG-204ZK'],
      ['AOYAN', 'AY-204ZX'],
      ['_TZE200_ka8l86iu', 'TS0601'],
      ['_TZE200_zbfmvj13', 'TS0601'],
      ['_TZE204_ka8l86iu', 'TS0601'],
      ['_TZE284_zbfmvj13', 'TS0601'],
    ]) {
      const cfg = getSensorConfig(mfr, pid);
      assert.strictEqual(cfg.configName, 'HOBEIAN_ZG204ZK', `${mfr}|${pid} -> ${cfg.configName}`);
      assert.strictEqual(cfg.battery, true);
      assert.strictEqual(cfg.hasRelay, false);
      assert.strictEqual(cfg.hasIlluminance, false);
      assert.strictEqual(cfg.dpMap[4].cap, 'measure_luminance.distance');
      assert.strictEqual(cfg.dpMap[4].divisor, 100);
      assert.strictEqual(cfg.dpMap[121].cap, 'measure_battery');
    }
  });

  it('device.js upgrades _cachedRadarConfig out of *_FALLBACK once modelId ZG-204ZK resolves and produces clean battery caps', () => {
    const out = execFileSync(process.execPath, ['-e', `
      const Module = require('module');
      const orig = Module._load;
      Module._load = function(req, parent, isMain) {
        if (req === 'homey') return { ZigBeeDevice: class {}, Device: class {} };
        if (req === 'homey-zigbeedriver') return { ZigBeeDevice: class {} };
        return orig.apply(this, arguments);
      };
      const Cls = require('./drivers/presence_sensor_radar/device');
      const proto = Cls.prototype;
      let model = '';
      const dev = Object.create(proto);
      dev.log = () => {};
      dev.error = () => {};
      dev.getSetting = (k) => (k === 'zb_manufacturer_name' ? 'HOBEIAN' : k === 'zb_model_id' ? model : '');
      dev.getStoreValue = () => '';
      dev.getData = () => ({ manufacturerName: 'HOBEIAN', productId: model || undefined });
      dev._armRadarDynCapGuards = () => {};
      dev._healRadarPhantomCaps = async () => {};
      dev._applyRadarCapabilityProfile = async () => {};
      const first = dev._getRadarConfig().configName;
      model = 'ZG-204ZK';
      const second = dev._getRadarConfig().configName;
      const caps = dev.sensorCapabilities;
      const luxPhantom = dev._radarStaleCapIsProvenPhantom('measure_luminance');
      console.log(JSON.stringify({ first, second, caps, luxPhantom }));
    `], { cwd: ROOT, encoding: 'utf8' });
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.strictEqual(r.first, 'HOBEIAN_ZG204ZM_FALLBACK');
    assert.strictEqual(r.second, 'HOBEIAN_ZG204ZK', 'must upgrade out of HOBEIAN_ZG204ZM_FALLBACK when ZG-204ZK resolves');
    assert.ok(r.caps.includes('alarm_motion'));
    assert.ok(r.caps.includes('measure_battery'));
    assert.ok(r.caps.includes('measure_luminance.distance'));
    assert.ok(!r.caps.includes('button.1'), 'battery ZG-204ZK must not get phantom button.1');
    assert.ok(!r.caps.includes('measure_luminance'), 'ZG-204ZK has no lux sensor');
    assert.strictEqual(r.luxPhantom, true, 'stale compose measure_luminance must be flagged as phantom on ZG-204ZK');
  });

  it('compactManifestFile retains HOBEIAN/AOYAN/ka8l86iu/zbfmvj13 + ZG-204ZK/AY-204ZX/TS0601 in published app.json', () => {
    const { compactManifestFile } = require('../../scripts/maintenance/compact-zigbee-identifiers.cjs');
    const tmp = path.join(os.tmpdir(), `p3428-compact-${process.pid}.json`);
    fs.copyFileSync(path.join(ROOT, 'app.json'), tmp);
    try {
      const res = compactManifestFile(tmp);
      assert.strictEqual(res.overTotalLimit, false, `over total combo limit: ${res.afterTotal}`);
      const pub = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      const psr = pub.drivers.find((d) => d.id === 'presence_sensor_radar');
      const mfrs = new Set(psr.zigbee.manufacturerName);
      const pids = new Set(psr.zigbee.productId);
      // P3432 guard adjustment: AOYAN dropped from radar compose (P3039d parasitic cross product,
      // aoyan owned by soil_sensor; never published) - see p3429 gate for the full justification.
      for (const m of ['HOBEIAN', 'hobeian', '_TZE200_ka8l86iu', '_TZE200_zbfmvj13']) {
        assert.ok(mfrs.has(m), `published presence_sensor_radar missing manufacturerName ${m}`);
      }
      assert.ok(!mfrs.has('AOYAN') && !mfrs.has('HEOBIAN'), 'AOYAN/HEOBIAN stay read-time aliases only');
      for (const p of ['ZG-204ZK', 'TS0601']) { // P3432: AY-204ZX only pairs with AOYAN (read-time alias)
        assert.ok(pids.has(p), `published presence_sensor_radar missing productId ${p}`);
      }
    } finally {
      try { fs.unlinkSync(tmp); } catch (_e) { /* ignore */ }
    }
  });
});

'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getSensorConfig, transformPresence } = require('../../drivers/presence_sensor_radar/configs');

describe('P3617 _TZE200_juzago6i / TS0601 battery 24GHz PIR + mmWave radar', () => {
  it('resolves _TZE200_juzago6i to dedicated TUYA_PIR_24GHZ_JUZAGO6I battery profile', () => {
    const cfg = getSensorConfig('_TZE200_juzago6i', 'TS0601');
    assert.strictEqual(cfg.configName, 'TUYA_PIR_24GHZ_JUZAGO6I');
    assert.notStrictEqual(cfg.configName, 'TZE284_IADRO9BF');
    assert.strictEqual(cfg.battery, true);
    assert.strictEqual(cfg.zclBattery, true);
    assert.strictEqual(cfg.mainsPowered, false);
    assert.strictEqual(cfg.noBatteryCapability, false);
    assert.strictEqual(cfg.invertPresence, true);
  });

  it('resolves case-insensitively', () => {
    const cfg = getSensorConfig('_tze200_juzago6i', 'ts0601');
    assert.strictEqual(cfg.configName, 'TUYA_PIR_24GHZ_JUZAGO6I');
  });

  it('inverts DP1 presence (trueFalse0: 0=present, 1=clear)', () => {
    const cfg = getSensorConfig('_TZE200_juzago6i', 'TS0601');
    assert.strictEqual(transformPresence(0, cfg.dpMap[1].type, cfg.invertPresence, cfg.configName), true);
    assert.strictEqual(transformPresence(1, cfg.dpMap[1].type, cfg.invertPresence, cfg.configName), false);
    assert.strictEqual(transformPresence(false, cfg.dpMap[1].type, cfg.invertPresence, cfg.configName), true);
    assert.strictEqual(transformPresence(true, cfg.dpMap[1].type, cfg.invertPresence, cfg.configName), false);
  });

  it('maps Z2M PR #11141 DPs (battery, lux, range, fading, sensitivities)', () => {
    const cfg = getSensorConfig('_TZE200_juzago6i', 'TS0601');
    assert.strictEqual(cfg.dpMap[4].cap, 'measure_battery');
    assert.strictEqual(cfg.dpMap[12].cap, 'measure_luminance');
    assert.strictEqual(cfg.dpMap[101].setting, 'detection_range');
    assert.strictEqual(cfg.dpMap[103].setting, 'fading_time');
    assert.strictEqual(cfg.dpMap[104].internal, 'last_time');
    assert.strictEqual(cfg.dpMap[105].setting, 'static_detection_sensitivity');
    assert.strictEqual(cfg.dpMap[106].setting, 'motion_detection_sensitivity');
  });

  it('is survival-pinned in sacred-keep and reported-couples for publish compaction', () => {
    const rootDir = path.join(__dirname, '..', '..');
    const sacred = JSON.parse(fs.readFileSync(path.join(rootDir, 'config', 'architecture', 'publish-sacred-keep-couples.json'), 'utf8'));
    const sacredArr = Array.isArray(sacred.couples) ? sacred.couples : sacred.keep;
    const pin = sacredArr.find((c) => String(c.mfr).toLowerCase() === '_tze200_juzago6i' && c.pid === 'TS0601');
    assert.ok(pin, 'missing sacred keep entry');
    assert.strictEqual(pin.driverId, 'presence_sensor_radar');

    const reported = JSON.parse(fs.readFileSync(path.join(rootDir, 'data', 'leads', 'reported-couples.json'), 'utf8'));
    const reportedArr = Array.isArray(reported) ? reported : reported.couples;
    const rep = reportedArr.find((c) => String(c.mfr).toLowerCase() === '_tze200_juzago6i' && c.pid === 'TS0601');
    assert.ok(rep, 'missing reported-couples entry');
  });
});

'use strict';

/**
 * P3434 regression gate:
 *  - P3434a: git-push-retry.sh exports HOOKS_SKIP_FULL_SUITE=1 under GITHUB_ACTIONS=true
 *            and auto-publish-on-push.yml bounds `Bot commit & push` with timeout-minutes
 *            so publish jobs never hang 35-65 min re-running the full Mocha suite on bot push.
 *  - P3434b: water_valve_smart exposes refresh_status maintenance action (forum #2270 FrankEver),
 *            arms TuyaEF00Manager.initialize for NEO & Zemismart EF00-only valves, declares
 *            4xAA batteries + DP109 + onEndDeviceAnnounce read-only query for NEO (#2268).
 *  - P3434c: dedicated digital LCD temperature & humidity sensor icon (GH#674) on LCD drivers.
 *  - P3434d: _TZE284_hdml1aav + TS0601 (forum #2278/#2279 ZS-301Z) pinned in publish-sacred-keep-couples.json.
 */

const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3434 CI push hang, water valves (#2268/#2270), LCD icon (GH#674) & ZS-301Z sacred pin', () => {
  it('P3434a: git-push-retry.sh skips redundant full Mocha suite under GITHUB_ACTIONS and Bot commit & push is bounded', () => {
    const shPath = path.join(ROOT, '.github', 'scripts', 'git-push-retry.sh');
    if (fs.existsSync(shPath)) {
      const sh = fs.readFileSync(shPath, 'utf8');
      assert.match(sh, /GITHUB_ACTIONS.*=.*"true"[\s\S]*HOOKS_SKIP_FULL_SUITE=1/);
    }
    const wfPath = path.join(ROOT, '.github', 'workflows', 'auto-publish-on-push.yml');
    if (fs.existsSync(wfPath)) {
      const wf = fs.readFileSync(wfPath, 'utf8');
      assert.match(wf, /name:\s*Bot commit & push\r?\n\s+if:\s*always\(\)\r?\n\s+timeout-minutes:\s*\d+/);
    }
  });

  it('P3434b: water_valve_smart exposes refresh_status in compose & app.json and hardens NEO/Zemismart EF00 runtime', () => {
    const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/water_valve_smart/driver.compose.json'), 'utf8'));
    const composeIds = (compose.maintenanceActions || []).map((a) => a.id);
    assert.ok(composeIds.includes('refresh_status'), 'refresh_status missing from water_valve_smart driver.compose.json');

    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const appDrv = (app.drivers || []).find((d) => d.id === 'water_valve_smart');
    const appIds = (appDrv?.maintenanceActions || []).map((a) => a.id);
    assert.ok(appIds.includes('refresh_status'), 'refresh_status missing from water_valve_smart in app.json');

    const src = fs.readFileSync(path.join(ROOT, 'drivers/water_valve_smart/device.js'), 'utf8');
    assert.match(src, /109:\s*\{[^}]*on_with_countdown/);
    assert.match(src, /this\.isFrankeverValve\s*\|\|\s*this\.isNeoSprinkler\s*\|\|\s*this\.isZemismart214c/);
    assert.match(src, /async onEndDeviceAnnounce\(\)[\s\S]*this\.isNeoSprinkler[\s\S]*refreshValveStatus/);
    assert.match(src, /this\.isNeoSprinkler[\s\S]*\['AA',\s*'AA',\s*'AA',\s*'AA'\]/);
  });

  it('P3434c: dedicated monochrome digital LCD SVG icon installed on LCD temp/humidity drivers (GH#674)', () => {
    const targets = [
      'drivers/lcdtemphumidsensor/assets/icon.svg',
      'drivers/lcdtemphumidsensor_2/assets/icon.svg',
      'drivers/climate_sensor_zt08/assets/icon.svg',
      // P3535 (GH#674): remaining LCD temp/humidity drivers get the same icon
      'drivers/lcdtemphumidsensor_3/assets/icon.svg',
      'drivers/sensor_lcdtemphumidsensor_temphumidsensor/assets/icon.svg',
      // P3551 (GH#674): lux variant is the same LCD temp/humidity device + luminance
      'drivers/lcdtemphumidluxsensor/assets/icon.svg',
    ];
    for (const rel of targets) {
      const full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) { continue; }
      const svg = fs.readFileSync(full, 'utf8');
      assert.ok(svg.includes('<svg') && svg.includes('viewBox="0 0 960 960"'), `${rel} must be valid 960x960 SVG`);
      assert.ok(svg.includes('GH#674'), `${rel} must use dedicated LCD icon`);
      assert.ok(!svg.includes('M480 750C535 750'), `${rel} must no longer reuse plain thermometer icon`);
    }
  });

  it('P3434d: _TZE284_hdml1aav + TS0601 (forum #2278/#2279 ZS-301Z) is pinned in publish-sacred-keep-couples.json', () => {
    const p = path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json');
    if (!fs.existsSync(p)) { return; }
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    const hit = (data.couples || []).find(
      (c) => String(c.mfr).toLowerCase() === '_tze284_hdml1aav'
        && String(c.pid).toUpperCase() === 'TS0601'
        && c.driverId === 'soil_sensor'
    );
    assert.ok(hit, '_TZE284_hdml1aav + TS0601 -> soil_sensor must be pinned in publish-sacred-keep-couples.json');
  });
});

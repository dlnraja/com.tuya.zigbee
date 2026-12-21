'use strict';
// WHY(P3660 / forum #2346 @Stian_Bjorno): _TZE284_1wnh8bqp and _TZE204_1wnh8bqp (TS0601)
// were misrouted in button_wireless_2 instead of climate_sensor, and ClimateSensorDevice
// defaulted DP3 to raw divisor:1 instead of the battery_state enum (0/1/2 -> 10/50/100%).
// Sources: Zigbee2MQTT tuya.ts (TS0601_temperature_humidity_sensor_2) + ZHA tuya_sensor.py.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3660 _TZE284_1wnh8bqp / _TZE204_1wnh8bqp routed to climate_sensor with DP3 battery_state enum (forum #2346)', function () {
  this.timeout(120000);

  it('removes 1wnh8bqp from button_wireless_2 and places it on climate_sensor in compose + app.json', () => {
    const bw2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/button_wireless_2/driver.compose.json'), 'utf8'));
    const cs = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/climate_sensor/driver.compose.json'), 'utf8'));
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const appBw2 = app.drivers.find((d) => d.id === 'button_wireless_2');
    const appCs = app.drivers.find((d) => d.id === 'climate_sensor');

    assert.ok(bw2 && cs && appBw2 && appCs, 'drivers must exist in compose and app.json');
    assert.strictEqual(
      bw2.zigbee.manufacturerName.some((m) => m.toLowerCase().includes('1wnh8bqp')),
      false,
      'button_wireless_2 compose must not contain 1wnh8bqp',
    );
    assert.strictEqual(
      appBw2.zigbee.manufacturerName.some((m) => m.toLowerCase().includes('1wnh8bqp')),
      false,
      'button_wireless_2 app.json must not contain 1wnh8bqp',
    );

    for (const mfr of ['_TZE284_1wnh8bqp', '_tze284_1wnh8bqp', '_TZE204_1wnh8bqp', '_tze204_1wnh8bqp']) {
      assert.ok(cs.zigbee.manufacturerName.includes(mfr), 'climate_sensor compose missing ' + mfr);
      assert.ok(appCs.zigbee.manufacturerName.includes(mfr), 'climate_sensor app.json missing ' + mfr);
    }
    assert.ok(cs.zigbee.productId.includes('TS0601'), 'climate_sensor compose missing TS0601');
    assert.ok(appCs.zigbee.productId.includes('TS0601'), 'climate_sensor app.json missing TS0601');
  });

  it('decodes DP3 battery_state enum (0/1/2 -> 10/50/100) in ClimateSensorDevice and EnrichedDPMappings', () => {
    const devSrc = fs.readFileSync(path.join(ROOT, 'drivers/climate_sensor/device.js'), 'utf8');
    assert.ok(
      devSrc.includes("containsCI(mfr, '1wnh8bqp')"),
      'climate_sensor/device.js must include 1wnh8bqp in DP3 battery_state enum branch',
    );
    const enriched = require(path.join(ROOT, 'lib/tuya/EnrichedDPMappings.js'));
    const prof284 = enriched.getDPProfile ? enriched.getDPProfile('_TZE284_1wnh8bqp') : (enriched.MANUFACTURER_DP_PROFILES && enriched.MANUFACTURER_DP_PROFILES._TZE284_1wnh8bqp);
    const prof204 = enriched.getDPProfile ? enriched.getDPProfile('_TZE204_1wnh8bqp') : (enriched.MANUFACTURER_DP_PROFILES && enriched.MANUFACTURER_DP_PROFILES._TZE204_1wnh8bqp);
    assert.ok(prof284 && prof284.type === 'climate', 'EnrichedDPMappings must map _TZE284_1wnh8bqp as climate');
    assert.ok(prof204 && prof204.type === 'climate', 'EnrichedDPMappings must map _TZE204_1wnh8bqp as climate');
    assert.strictEqual(prof284.profile[3].converter, 'batteryState', '_TZE284_1wnh8bqp DP3 must use batteryState converter');
  });

  it('is pinned and survives simulated publish compaction', () => {
    const pinsPath = path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json');
    const repPath = path.join(ROOT, 'data/leads/reported-couples.json');
    const gatePath = path.join(ROOT, 'tools/ci/reported-couples-publish-survival.js');
    if (fs.existsSync(pinsPath)) {
      const pins = JSON.parse(fs.readFileSync(pinsPath, 'utf8')).couples;
      assert.ok(
        pins.some((c) => c.mfr === '_TZE284_1wnh8bqp' && c.pid === 'TS0601' && c.driverId === 'climate_sensor'),
        '_TZE284_1wnh8bqp|TS0601 must be pinned on climate_sensor in publish-sacred-keep-couples.json',
      );
    }
    if (fs.existsSync(repPath)) {
      const reported = JSON.parse(fs.readFileSync(repPath, 'utf8')).couples;
      assert.ok(
        reported.some((c) => c.mfr === '_TZE284_1wnh8bqp' && c.pid === 'TS0601'),
        '_TZE284_1wnh8bqp|TS0601 must be in data/leads/reported-couples.json',
      );
    }
    if (fs.existsSync(gatePath)) {
      const gate = require(gatePath);
      const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
      const r = gate.check({
        root: ROOT,
        manifest,
        reported: [
          { mfr: '_TZE284_1wnh8bqp', pid: 'TS0601', source: 'forum #2346' },
          { mfr: '_TZE204_1wnh8bqp', pid: 'TS0601', source: 'forum #2346' },
        ],
      });
      assert.deepStrictEqual(r.dropped, [], '1wnh8bqp|TS0601 must not be dropped by publish compaction');
      assert.deepStrictEqual(r.suspect, [], '1wnh8bqp|TS0601 must match exact case in published payload');
    }
  });
});

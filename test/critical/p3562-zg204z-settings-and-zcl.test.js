'use strict';

/**
 * P3562 - HOBEIAN ZG-204Z / presence_sensor_radar fixes (forum 140352 #2307):
 * 1. Every type:"label" setting in presence_sensor_radar must have a string "value"
 *    (missing value causes Homey Pro "Invalid_setting_type" on save).
 * 2. _setupRadarClusterBinding includes Homey SDK3 cluster names (occupancySensing, iasZone)
 *    and wires pure-ZCL IAS/occupancy callbacks for ZG-204Z.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3562 presence_sensor_radar settings & ZG-204Z ZCL', () => {
  it('all label settings in presence_sensor_radar have a string value (no Invalid_setting_type)', () => {
    const settings = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/driver.settings.compose.json'), 'utf8')
    );
    const check = (list) => {
      for (const s of list || []) {
        if (s.type === 'group') {
          check(s.children);
          continue;
        }
        if (s.type === 'label') {
          assert.strictEqual(typeof s.value, 'string', `label setting ${s.id} must have a string value`);
        }
      }
    };
    check(settings);

    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const drv = (app.drivers || []).find((d) => d.id === 'presence_sensor_radar');
    assert.ok(drv, 'presence_sensor_radar must exist in app.json');
    check(drv.settings);
  });

  it('presence_sensor_radar binds SDK3 occupancySensing and wires ZG-204Z pure-ZCL IAS/occupancy', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/device.js'), 'utf8');
    assert.ok(src.includes("'occupancySensing'"), 'must bind SDK3 occupancySensing');
    assert.ok(src.includes('onZoneStatusChangeNotification'), 'must wire IAS property callback for ZG-204Z');
  });
});

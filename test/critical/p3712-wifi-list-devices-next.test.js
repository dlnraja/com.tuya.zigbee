'use strict';

/**
 * P3712 (forum #2382): Wi-Fi pairing list_devices screen missing Next / Continue button.
 * Homey SDK 3 list_devices template only renders Next/Continue when navigation.next
 * points to add_devices. Verify every wifi_* driver compose (and app.json where not
 * budget-locked) declares list_devices.navigation.next = "add_devices".
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

const isMocha = typeof global.describe === 'function' && typeof global.it === 'function';
const runner = isMocha
  ? { describe: global.describe, it: global.it }
  : (() => {
    const nt = require('node:test');
    return { describe: nt.describe, it: nt.it };
  })();

runner.describe('P3712 Wi-Fi drivers list_devices navigation.next -> add_devices (forum #2382)', () => {
  runner.it('wifi_fan driver.compose.json wires configure -> list_devices -> add_devices', () => {
    const compose = JSON.parse(fs.readFileSync(
      path.join(ROOT, 'drivers', 'wifi_fan', 'driver.compose.json'), 'utf8'));
    assert.ok(Array.isArray(compose.pair), 'wifi_fan must have pair array');
    const cfg = compose.pair.find((v) => v.id === 'configure');
    const ld = compose.pair.find((v) => v.id === 'list_devices');
    const add = compose.pair.find((v) => v.id === 'add_devices');
    assert.ok(cfg && cfg.navigation && cfg.navigation.next === 'list_devices', 'configure -> list_devices');
    assert.ok(ld && ld.template === 'list_devices', 'list_devices template present');
    assert.strictEqual(ld.navigation && ld.navigation.prev, 'configure', 'list_devices prev -> configure');
    assert.strictEqual(ld.navigation && ld.navigation.next, 'add_devices', 'list_devices next -> add_devices');
    assert.ok(add && add.template === 'add_devices', 'add_devices template present');
  });

  runner.it('every wifi_* driver.compose.json sets list_devices.navigation.next = add_devices', () => {
    const driversDir = path.join(ROOT, 'drivers');
    const wifiDirs = fs.readdirSync(driversDir)
      .filter((d) => d.startsWith('wifi_') && fs.existsSync(path.join(driversDir, d, 'driver.compose.json')))
      .sort();
    assert.ok(wifiDirs.length >= 50, 'expected >= 50 wifi_* drivers, found ' + wifiDirs.length);
    const broken = [];
    for (const d of wifiDirs) {
      const j = JSON.parse(fs.readFileSync(path.join(driversDir, d, 'driver.compose.json'), 'utf8'));
      const ld = Array.isArray(j.pair) && j.pair.find((v) => v.id === 'list_devices' || v.template === 'list_devices');
      const add = Array.isArray(j.pair) && j.pair.find((v) => v.id === 'add_devices' || v.template === 'add_devices');
      if (!ld || !ld.navigation || ld.navigation.next !== 'add_devices' || !add) {
        broken.push(d);
      }
    }
    assert.deepStrictEqual(broken, [], 'wifi_* drivers missing list_devices.navigation.next: ' + broken.join(', '));
  });

  runner.it('app.json wifi_* drivers set list_devices.navigation.next = add_devices on non-locked branches', () => {
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    if (app.id === 'com.dlnraja.tuya.zigbee.stable') { return; }
    const wifiDrvs = (app.drivers || []).filter((d) => d.id && d.id.startsWith('wifi_'));
    assert.ok(wifiDrvs.length >= 50, 'expected >= 50 wifi_* drivers in app.json');
    const broken = [];
    for (const d of wifiDrvs) {
      const ld = Array.isArray(d.pair) && d.pair.find((v) => v.id === 'list_devices' || v.template === 'list_devices');
      if (!ld || !ld.navigation || ld.navigation.next !== 'add_devices') {
        broken.push(d.id);
      }
    }
    assert.deepStrictEqual(broken, [], 'app.json wifi_* drivers missing list_devices.navigation.next: ' + broken.join(', '));
  });
});

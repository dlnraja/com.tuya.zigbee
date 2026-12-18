'use strict';
// WHY(P3637 / forum #2326 Seba): _TZ3000_mmgw5laj / TS0042 is an attested
// 2-gang battery scene switch (single/double/long per button + battery).
// It must pair on button_wireless_2, whose TS0042 productId already exists.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/button_wireless_2/driver.compose.json'), 'utf8'));
const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
const driver = app.drivers.find((d) => d.id === 'button_wireless_2');

describe('P3637 _TZ3000_mmgw5laj TS0042 on button_wireless_2', () => {
  it('compose declares both case forms and TS0042', () => {
    assert.ok(compose.zigbee.manufacturerName.includes('_TZ3000_mmgw5laj'));
    assert.ok(compose.zigbee.manufacturerName.includes('_tz3000_mmgw5laj'));
    assert.ok(compose.zigbee.productId.includes('TS0042'));
    assert.deepStrictEqual(compose.capabilities, ['button.1', 'button.2', 'measure_battery']);
  });
  it('app.json is synchronised', () => {
    assert.ok(driver);
    assert.ok(driver.zigbee.manufacturerName.includes('_TZ3000_mmgw5laj'));
    assert.ok(driver.zigbee.manufacturerName.includes('_tz3000_mmgw5laj'));
    assert.ok(driver.zigbee.productId.includes('TS0042'));
  });
});

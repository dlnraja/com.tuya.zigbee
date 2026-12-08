'use strict';
// P3534: P3531 added the exact-pair driver plug_energy_monitor_ckbl702 for eWeLink|CK-BL702-SWP-01(7020) (GH#681)
// but no couple-sources row, so the autonomous-review couples gate flagged it as invented (bastien run 47780410458).
// The row must cite the zhc woolley.ts URL (zigbeeModel CK-BL702-SWP-01(7020), Woolley BSD29/BSD59) and allow only that driver.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..', '..');
const couples = JSON.parse(fs.readFileSync(path.join(root, 'data', 'ssot', 'couple-sources.json'), 'utf8')).couples;
const key = Object.keys(couples).find((k) => k.toLowerCase() === 'ewelink|ck-bl702-swp-01(7020)');

describe('P3534 couple-sources URL for the P3531 eWeLink CK-BL702 plug', () => {
  it('cites an upstream URL and allows only plug_energy_monitor_ckbl702', () => {
    assert.ok(key, 'missing couple-sources entry');
    const entry = couples[key];
    assert.strictEqual(entry.pid, 'CK-BL702-SWP-01(7020)');
    assert.ok(entry.sources.some((s) => s && /^https:\/\/github\.com\/Koenkk\/zigbee-herdsman-converters\//.test(s.url || '')), 'no zhc URL');
    assert.deepStrictEqual(entry.drivers, ['plug_energy_monitor_ckbl702']);
  });
  it('the exact-pair compose carries the couple', () => {
    const compose = JSON.parse(fs.readFileSync(path.join(root, 'drivers', 'plug_energy_monitor_ckbl702', 'driver.compose.json'), 'utf8'));
    assert.ok((compose.zigbee.manufacturerName || []).map((m) => m.toLowerCase()).includes('ewelink'));
    assert.ok((compose.zigbee.productId || []).includes('CK-BL702-SWP-01(7020)'));
  });
});

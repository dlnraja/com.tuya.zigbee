'use strict';
/** P3441 - WHD02 `_TZ3000_skueekg3` inching (Z2M tuya.ts WHD02 inchingSwitch: 0xE000 cmd 0xFB, 3 bytes). */
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3441 WHD02 inching', () => {
  it('encodes and decodes the Tuya 3-byte inching payload', () => {
    const I = require('../../lib/zigbee/TuyaInching');
    assert.deepStrictEqual([...I.encode(true, 300)], [1, 0x01, 0x2c]);
    assert.deepStrictEqual([...I.encode(false, 0)], [0, 0, 1]);
    assert.deepStrictEqual(I.decode(Buffer.from([1, 0, 5])), { enabled: true, seconds: 5 });
  });

  it('tuyaE000 cluster knows command 0xFB and the driver sends it from settings', async () => {
    const C = require('../../lib/clusters/TuyaE000Cluster');
    assert.strictEqual(C.COMMANDS.cmdFB.id, 0xFB);
    const compose = require(path.join(ROOT, 'drivers/switch_module_whd02/driver.compose.json'));
    assert.ok(JSON.stringify(compose.settings).includes('inching_seconds'));
    const I = require('../../lib/zigbee/TuyaInching');
    const sent = [];
    const dev = { log() {}, zclNode: { endpoints: { 1: { clusters: { tuyaE000: { cmdFB: async (a) => { sent.push([...a.data]); } } } } } } };
    assert.strictEqual(await I.send(dev, true, 10), true);
    assert.deepStrictEqual(sent, [[1, 0, 10]]);
    assert.strictEqual(await I.send({}, true, 10), false);
  });
});

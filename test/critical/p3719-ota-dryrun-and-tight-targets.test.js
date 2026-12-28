'use strict';

/**
 * P3719: self-improve only audits OTA firmware, and OTA targets stay limited
 * to confirmed product IDs (Zigbee2MQTT / ZHA).
 */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));

const EXPECTED = {
  wall_dimmer_tuya: { mfr: '_TZ3210_ngqk6jia', productId: ['TS110E'] },
  smartplug: { mfr: '_TZ3000_dksbtrzs', productId: ['TS011F'] },
  switch_1gang: { mfr: '_TZ3000_x3ewpzyr', productId: ['TS0001'] },
  usb_dongle_triple: { mfr: '_TZ3000_cjrngdr3', productId: ['TS011F'] },
};

function composeFirmware(id) {
  const compose = readJson(`drivers/${id}/driver.compose.json`);
  const separate = `drivers/${id}/driver.firmware.compose.json`;
  const blocks = [];
  if (compose.firmwareUpdates) { blocks.push(compose.firmwareUpdates); }
  if (fs.existsSync(path.join(ROOT, separate))) { blocks.push(readJson(separate)); }
  return { compose, blocks };
}

function check(id, label, driver, blocks) {
  const expected = EXPECTED[id];
  const updates = blocks.reduce((all, block) => all.concat((block && block.updates) || []), []);
  const pairing = (driver.zigbee && driver.zigbee.productId) || [];
  const manufacturers = (driver.zigbee && driver.zigbee.manufacturerName) || [];

  // stable-v5 deliberately removed TS011F pairing from usb_dongle_triple.
  // With no confirmed product left, that driver must not offer this firmware.
  if (id === 'usb_dongle_triple' && !pairing.includes('TS011F')) {
    assert.strictEqual(updates.length, 0, `${id} ${label}: no confirmed OTA target is paired by this driver`);
    return;
  }

  const matching = updates.filter((u) => [].concat((u.device && u.device.manufacturerName) || [])
    .some((m) => String(m).toLowerCase() === expected.mfr.toLowerCase()));
  assert.ok(matching.length >= 1, `${id} ${label}: confirmed firmware update is missing`);
  for (const u of updates) {
    assert.deepStrictEqual(u.device.productId, expected.productId, `${id} ${label}: unexpected OTA productId`);
  }
  for (const u of matching) {
    for (const m of [].concat(u.device.manufacturerName)) {
      assert.ok(manufacturers.includes(m), `${id} ${label}: manufacturer case mismatch ${m}`);
    }
  }
}

describe('P3719 OTA dry-run and tight targets', () => {
  it('self-improve runs the firmware generator in dry-run mode only', () => {
    const wf = read('.github/workflows/self-improve.yml');
    const active = wf.split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join('\n');
    const calls = active.match(/node\s+tools\/ci\/build-firmware-updates\.js[^\n]*/g) || [];
    assert.ok(calls.length >= 1, 'self-improve still audits firmware updates');
    for (const call of calls) {
      assert.match(call, /^node tools\/ci\/build-firmware-updates\.js(?:\s+\|\|\s+true)?\s*$/);
    }
    assert.ok(!/firmware:apply/.test(active), 'self-improve must not run firmware:apply');
    assert.ok(!/build-firmware-updates/.test(active.replace(/node\s+tools\/ci\/build-firmware-updates\.js/g, '')),
      'self-improve must not invoke the firmware generator indirectly');
    assert.ok(!/generate-firmware-compose/.test(active), 'self-improve must not run another firmware writer');
    const gen = read('tools/ci/build-firmware-updates.js');
    assert.ok(gen.includes("const APPLY = process.argv.includes('--apply');"), 'generator is dry-run unless --apply is passed');
  });

  const app = readJson('app.json');
  for (const id of Object.keys(EXPECTED)) {
    it(`${id} declares only confirmed OTA product IDs in compose and app.json`, () => {
      const { compose, blocks } = composeFirmware(id);
      const compiled = app.drivers.find((d) => d.id === id);
      assert.ok(compiled, `${id} exists in app.json`);
      check(id, 'compose', compose, blocks);
      check(id, 'app.json', compiled, compiled.firmwareUpdates ? [compiled.firmwareUpdates] : []);
      const sourceUpdates = blocks.reduce((all, block) => all.concat((block && block.updates) || []), []);
      const compiledUpdates = (compiled.firmwareUpdates && compiled.firmwareUpdates.updates) || [];
      assert.deepStrictEqual(compiledUpdates, sourceUpdates, `${id}: app.json mirrors compose firmwareUpdates`);
    });
  }
});

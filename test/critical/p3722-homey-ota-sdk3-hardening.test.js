'use strict';

// P3722: Homey OS >=13.2 / homey-lib@3.2.0 / homey@4.10.0 Zigbee OTA hardening
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const HDU = require('../../lib/ota/HomeyDeviceUpdates');
const OTAUpdateManager = require('../../lib/ota/OTAUpdateManager');

describe('P3722 Homey OTA SDK3 hardening', () => {
  it('removes orphan plug_smart firmware binary', () => {
    assert.strictEqual(
      fs.existsSync(path.join(ROOT, 'drivers/plug_smart/assets/firmware/1715138033-tk_common_link_lp_OTA_1.0.13.bin')),
      false,
      'plug_smart orphan binary must not exist'
    );
  });

  it('firmware-updates-gate passes with 0 errors and 100% SSOT coverage', () => {
    const out = execFileSync(process.execPath, [path.join(ROOT, 'tools/ci/firmware-updates-gate.js'), '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    const report = JSON.parse(out);
    assert.strictEqual(report.errors, 0, `gate errors: ${JSON.stringify(report.errorDetails)}`);
    assert.strictEqual(report.coverage.coveragePct, 100, `missing expected: ${JSON.stringify(report.coverage.expectedMissing)}`);
    assert.ok(!report.warningDetails.some((w) => /orphan/i.test(w)), 'no orphan firmware warnings');
  });

  it('expanded OEM OTA targets have exact case, TS0601/TS0002, and 4-language metadata', () => {
    const trv = readJson('drivers/thermostatic_radiator_valve/driver.firmware.compose.json');
    const trvMfrs = trv.updates[0].device.manufacturerName;
    for (const m of ['_TZE200_ckud7u2l', '_TZE200_cwnjrr72', '_TZE200_ywdxldoj']) {
      assert.ok(trvMfrs.includes(m), `TRV missing ${m}`);
    }
    for (const lang of ['en', 'fr', 'nl', 'de']) {
      assert.ok(trv.wakeInstruction[lang], `TRV wakeInstruction missing ${lang}`);
      assert.ok(trv.updates[0].changelog[lang], `TRV changelog missing ${lang}`);
    }

    const drv = readJson('drivers/device_radiator_valve/driver.firmware.compose.json');
    assert.deepStrictEqual(drv.updates[0].device.manufacturerName, ['_TZE200_cpmgn2cf']);
    assert.deepStrictEqual(drv.updates[0].device.productId, ['TS0601']);
    for (const lang of ['en', 'fr', 'nl', 'de']) {
      assert.ok(drv.wakeInstruction[lang], `device_radiator_valve wakeInstruction missing ${lang}`);
      assert.ok(drv.updates[0].changelog[lang], `device_radiator_valve changelog missing ${lang}`);
    }

    const sw2 = readJson('drivers/switch_2gang/driver.firmware.compose.json');
    assert.strictEqual(sw2.updates.length, 2);
    assert.deepStrictEqual(sw2.updates[0].device, { manufacturerName: ['_TZ3000_aaifmpuq'], productId: ['TS0002'] });
    assert.strictEqual(sw2.updates[0].files[0].fileVersion, 74);
    assert.deepStrictEqual(sw2.updates[1].device, { manufacturerName: ['_TZ3000_hopb2kjm'], productId: ['TS0002'] });
    assert.strictEqual(sw2.updates[1].files[0].fileVersion, 130);
    for (const u of sw2.updates) {
      for (const lang of ['en', 'fr', 'nl', 'de']) {
        assert.ok(u.changelog[lang], `switch_2gang changelog missing ${lang}`);
      }
    }
  });

  it('HomeyDeviceUpdates.getWakeInstruction resolves localized wake tips and appends to userGuidance', () => {
    const dev = {
      getDriver: () => ({
        manifest: {
          firmwareUpdates: {
            wakeInstruction: { en: 'Press menu', fr: 'Appuyez sur menu' },
          },
        },
      }),
    };
    assert.strictEqual(HDU.getWakeInstruction(dev, 'fr'), 'Appuyez sur menu');
    assert.strictEqual(HDU.getWakeInstruction(dev, 'nl'), 'Press menu');
    assert.strictEqual(HDU.getWakeInstruction({}, 'en'), null);

    const g = HDU.userGuidance({ available: true, newVersion: 87, wakeInstruction: 'Press menu' });
    assert.match(g, /Wake tip: Press menu/);
  });

  it('OTAUpdateManager enforces hardware bounds, supports getDriver().manifest, and scans non-EP1 OTA clusters', async () => {
    const homey = { log() {}, error() {}, notifications: { createNotification: async () => {} } };
    const mgr = new OTAUpdateManager(homey);

    const fw = {
      wakeInstruction: { en: 'Press the menu button.' },
      updates: [{
        device: { manufacturerName: ['_TZE200_cpmgn2cf'], productId: ['TS0601'] },
        files: [{
          fileVersion: 87, imageType: 5634, manufacturerCode: 4098,
          minHardwareVersion: 2, maxHardwareVersion: 5, name: 'trv.bin',
        }],
      }],
    };
    const mkDev = (hw, epId = 2) => ({
      getDriver: () => ({ manifest: { firmwareUpdates: fw } }),
      getData: () => ({ id: 'trv1', protocol: 'zigbee' }),
      getName: () => 'TRV',
      getSetting: (k) => ({ zb_manufacturer_name: '_TZE200_cpmgn2cf', zb_model_id: 'TS0601' }[k]),
      zclNode: {
        manufacturerId: 4098,
        endpoints: {
          1: { clusters: {} },
          [epId]: { clusters: { otaUpdate: { imageType: 5634, currentFileVersion: 60, hardwareVersion: hw } } },
        },
      },
    });

    // Scans endpoint 2 when endpoint 1 has no otaUpdate cluster
    const info = mgr.getDeviceOTAInfo(mkDev(3, 2));
    assert.strictEqual(info.imageType, 5634);
    assert.strictEqual(info.hardwareVersion, 3);

    // Hardware version bounds enforced
    assert.deepStrictEqual(mgr.findBundledNativeUpdate(mkDev(3, 2)), { fileVersion: 87, name: 'trv.bin' });
    assert.strictEqual(mgr.findBundledNativeUpdate(mkDev(1, 2)), null);
    assert.strictEqual(mgr.findBundledNativeUpdate(mkDev(6, 2)), null);

    // performUpdate includes wake tip without flashing directly
    mgr.repository.findImage = async () => null;
    const res = await mgr.performUpdate(mkDev(3, 2));
    assert.strictEqual(res.code, 'OTA_USE_HOMEY_DEVICE_UPDATES');
    assert.strictEqual(res.nativeVersion, 87);
    assert.match(res.message, /Wake tip: Press the menu button\./);
  });
});

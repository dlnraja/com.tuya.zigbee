'use strict';

/**
 * P2359 — Homey Device Updates fusion: SSOT coverage, wakeInstruction, helper.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;

const ROOT = path.join(__dirname, '..', '..');
const HDU = require('../../lib/ota/HomeyDeviceUpdates');

describe('P2359 Homey Device Updates fusion', function () {
  // WHY: verify-homey-device-updates.js spawns the full SSOT walk (~7 s on CI runners) which exceeds mocha's
  // default 5 s in `npm test`; node:test has no such limit. spawnSync blocks, so the budget must be explicit.
  // WHY(P3727): bastien-home Autonomous review 52407156469 (a55eed225b) hit the 60 s budget twice (28/12 22:40 + 23:25)
  // while the same walk takes ~5-7 s locally: shared CI runners can stall the nested spawns (verify re-runs the
  // gate + build-firmware-updates dry). Give the suite a wider budget and bound each spawn explicitly so a real hang
  // fails with a readable message instead of an opaque mocha timeout.
  this.timeout?.(240000);

  it('SSOT exists with expected drivers and sources', () => {
    const ssot = HDU.loadSsot();
    assert.ok(ssot.requirements?.homeyFirmwareMin);
    assert.ok(Array.isArray(ssot.coveredDriversExpected) && ssot.coveredDriversExpected.length >= 8);
    assert.ok(ssot.sources?.primary?.url);
    // WHY(P2435c 7d47f7b412): contact_sensor (and soil) OTA refs were dropped (firmware missing);
    // the wake list now only covers drivers that really ship OTA — TRVs.
    const wakeFor = ssot.safety?.wakeInstructionRequiredFor || [];
    assert.ok(wakeFor.includes('radiator_valve') || wakeFor.includes('thermostatic_radiator_valve'));
  });

  it('semver gate matches Homey ≥13.2', () => {
    assert.strictEqual(HDU.semverGte('13.2.0', '13.2.0'), true);
    assert.strictEqual(HDU.semverGte('13.2.1', '13.2.0'), true);
    assert.strictEqual(HDU.semverGte('13.1.9', '13.2.0'), false);
  });

  it('userGuidance prefers Device Updates paths', () => {
    const msg = HDU.userGuidance({ available: true, newVersion: 99 });
    assert.match(msg, /Device Updates/i);
    assert.match(msg, /13\.2/);
  });

  it('sleepy OTA drivers ship wakeInstruction', () => {
    const wakeFor = HDU.loadSsot().safety?.wakeInstructionRequiredFor || [];
    assert.ok(wakeFor.length >= 1);
    for (const id of wakeFor) {
      const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', id, 'driver.compose.json'), 'utf8'));
      const fwPath = path.join(ROOT, 'drivers', id, 'driver.firmware.compose.json');
      const fw = fs.existsSync(fwPath) ? JSON.parse(fs.readFileSync(fwPath, 'utf8')) : {};
      const wake = fw.wakeInstruction || compose.firmwareUpdates?.wakeInstruction;
      assert.ok(wake?.en, `${id} wakeInstruction.en`);
      assert.match(wake.en, /Device Updates/i);
    }
  });

  const SPAWN_TIMEOUT_MS = 110000; // two spawns, both bounded below the 240 s suite budget

  it('spawn budget stays below the suite timeout (P3727)', () => {
    assert.ok(SPAWN_TIMEOUT_MS * 2 < 240000);
  });

  it('firmware gate + verify exit 0', () => {
    const opts = { encoding: 'utf8', timeout: SPAWN_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 };
    const gate = spawnSync(process.execPath, [path.join(ROOT, 'tools/ci/firmware-updates-gate.js'), '--coverage'], opts);
    assert.strictEqual(gate.error, undefined, `firmware-updates-gate spawn error: ${gate.error && gate.error.message}`);
    assert.strictEqual(gate.status, 0, gate.stdout + gate.stderr);
    const verify = spawnSync(process.execPath, [path.join(ROOT, 'tools/ci/verify-homey-device-updates.js')], opts);
    assert.strictEqual(verify.error, undefined, `verify-homey-device-updates spawn error: ${verify.error && verify.error.message}`);
    assert.strictEqual(verify.status, 0, verify.stdout + verify.stderr);
  });
});

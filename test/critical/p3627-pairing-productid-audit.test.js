'use strict';
/**
 * P3627 - pairing productId audit locks.
 * Fixture proves the audit catches the ZG-204ZL class of hole:
 * fingerprint pid declared, commercial modelId form missing.
 * Lot declarations added 2026-12-17 must never regress.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const A = require('../../scripts/autonomy/pairing-productid-audit');
const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

const ZHC_FIXTURE = `
    {
        zigbeeModel: ["ZG-204ZL", "HS204ZL"],
        fingerprint: tuya.fingerprint("TS0601", ["_TZD200_gfng0whq"]),
        model: "ZG-204ZL",
        vendor: "HOBEIAN",
        description: "Luminance motion sensor",
        whiteLabel: [
            tuya.whitelabel("HYSYIOT", "HS204ZL", "Luminance motion sensor", ["_TZD200_gfng0whq"]),
        ],
    },
`;

test('P3627 audit flags missing modelId forms, passes when complete', () => {
  const evidence = A.parseZhcPairingForms([{ name: 'hobeian.ts', text: ZHC_FIXTURE }]);
  const incomplete = [{ id: 'presence_sensor_radar', class: 'sensor', mfrs: ['_TZD200_gfng0whq'], pids: ['TS0601'] }];
  const gaps = A.pairingGaps(incomplete, evidence);
  assert.equal(gaps.length, 1);
  assert.deepEqual(gaps[0].missing.map((x) => x.pid).sort(), ['HS204ZL', 'ZG-204ZL']);
  const complete = [{ id: 'presence_sensor_radar', class: 'sensor', mfrs: ['_TZD200_gfng0whq'], pids: ['TS0601', 'ZG-204ZL', 'HS204ZL'] }];
  assert.deepEqual(A.pairingGaps(complete, evidence), []);
});

const LOT = {
  presence_sensor_radar: ['HS204ZX', 'hs204zx', 'HS204ZV', 'hs204zv'],
  contact_sensor_zigbee: ['ZG-102ZL', 'zg-102zl'],
  button_emergency_sos: ['ZG-101Z', 'zg-101z'],
  smart_knob: ['ZG-101ZL', 'zg-101zl'],
  smart_remote_1_button: ['ZG-101ZL', 'zg-101zl'],
  rain_sensor: ['HS118Z', 'hs118z', 'AY-223Z', 'ay-223z'],
  soil_sensor: ['HS303Z', 'hs303z'],
  lcdtemphumidsensor_3: ['ZG-227Z', 'zg-227z', 'ZG-227ZL', 'zg-227zl', 'AY201Z', 'ay201z'],
  temphumidsensor2: ['ZG-227Z', 'zg-227z', 'ZG-227ZL', 'zg-227zl', 'AY201Z', 'ay201z'],
  temphumidsensor3: ['ZG-227Z', 'zg-227z', 'ZG-227ZL', 'zg-227zl', 'AY201Z', 'ay201z'],
  climate_sensor: ['AY201Z', 'ay201z'],
};

test('P3627 lot productId forms declared in compose and app.json', () => {
  const app = readJson('app.json');
  for (const [drv, pids] of Object.entries(LOT)) {
    const compose = readJson(`drivers/${drv}/driver.compose.json`);
    const appDrv = app.drivers.find((d) => d.id === drv);
    assert.ok(appDrv, `${drv} in app.json`);
    for (const pid of pids) {
      assert.ok(compose.zigbee.productId.includes(pid), `${drv} compose ${pid}`);
      assert.ok(appDrv.zigbee.productId.includes(pid), `${drv} app.json ${pid}`);
    }
  }
});

test('P3627 pairing gaps ledger is a ratchet baseline', () => {
  const ledger = readJson('data/leads/pairing-pid-gaps.json');
  assert.equal(ledger.version, 2); // P3631 hardened method, see p3631 test
  assert.ok(Number.isInteger(ledger.gapCouples) && ledger.gapCouples >= 0);
  assert.ok(Array.isArray(ledger.topDrivers));
  assert.match(ledger.why, /pairing/i);
});

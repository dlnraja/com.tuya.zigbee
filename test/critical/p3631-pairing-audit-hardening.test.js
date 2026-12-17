'use strict';
/**
 * P3631 - pairing productId audit hardening locks.
 * Contre quoi: the P3627 character-window parser bled zigbeeModel /
 * whiteLabel evidence across neighbouring zhc definitions (real case:
 * TS0224 definition right before the TS0041 definition carrying
 * _TZ3000_fa9mlvja, tuya.ts), cross-multiplied multi-mfr zigbeeModel
 * forms over every fingerprint mfr, and proposed class-incoherent
 * couples (plug pid into climate_sensor) because the mfr happened to
 * be declared there too. The P3627 clean lot must stay 100% valid
 * (locked in p3627 test); here the method itself is locked.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const A = require('../../scripts/autonomy/pairing-productid-audit');
const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

const driver = (id, cls, caps, mfrs, pids) => ({
  id, class: cls, capabilities: caps, mfrs, pids,
});

test('P3631 definition blocks: no bleed from the neighbouring definition', () => {
  const fixture = `
    {
        zigbeeModel: ["TS0224"],
        model: "TS0224",
        vendor: "Tuya",
        description: "Temperature and humidity sensor",
        fingerprint: tuya.fingerprint("TS0601", ["_TZE200_aaaa1111"]),
    },
    {
        fingerprint: tuya.fingerprint("TS0041", ["_TZ3000_fa9mlvja"]),
        model: "TS0041",
        vendor: "Tuya",
        description: "1 button wireless switch",
        whiteLabel: [
            tuya.whitelabel("Moes", "ZB-1B", "1 button wireless switch", ["_TZ3000_fa9mlvja"]),
            {vendor: "NoMfr", description: "1 button wireless switch", model: "GHOST-1"},
        ],
    },
  `;
  const evidence = A.parseZhcPairingForms([{ name: 'tuya.ts', text: fixture }]);
  const btn = evidence.get('_tz3000_fa9mlvja');
  assert.ok(btn && btn.length >= 1);
  const forms = btn.flatMap((e) => [e.pid, ...e.zigbeeModels.map((z) => z.pid)]);
  assert.ok(!forms.includes('TS0224'), 'neighbour zigbeeModel must not bleed');
  assert.ok(!forms.includes('GHOST-1'), 'whiteLabel without explicit mfr is not evidence');
  assert.ok(forms.includes('ZB-1B'), 'explicit whiteLabel mfr attaches');
  const gaps = A.pairingGaps(
    [driver('button_wireless_1', 'button', ['button.1'], ['_TZ3000_fa9mlvja'], ['TS0041'])],
    evidence,
  );
  assert.deepEqual(gaps[0].missing.map((m) => m.pid), ['ZB-1B']);
  assert.equal(gaps[0].missing[0].status, 'proposed');
});

test('P3631 multi-mfr zigbeeModel: suffix correlation only, else parked', () => {
  const fixture = `
    {
        zigbeeModel: ["ivfvd7h", "4yfvweb\\u0000", "zzzz999"],
        fingerprint: tuya.fingerprint("TS0601", ["_TZE200_zivfvd7h", "_TZE200_04yfvweb", "_TZE200_other123"]),
        model: "GS361A-H04",
        vendor: "Siterwell",
        description: "Radiator valve with thermostat",
    },
  `;
  const evidence = A.parseZhcPairingForms([{ name: 'siterwell.ts', text: fixture }]);
  const gaps = A.pairingGaps(
    [driver('device_radiator_valve', 'thermostat', ['target_temperature'],
      ['_TZE200_zivfvd7h', '_TZE200_04yfvweb', '_TZE200_other123'], ['TS0601'])],
    evidence,
  );
  const byMfr = Object.fromEntries(gaps.map((g) => [g.mfr, g.missing]));
  assert.equal(byMfr._tze200_zivfvd7h.find((m) => m.pid === 'ivfvd7h').status, 'proposed');
  assert.equal(byMfr._tze200_04yfvweb.find((m) => m.pid.startsWith('4yfvweb')).status, 'proposed');
  for (const m of byMfr._tze200_other123) {
    assert.equal(m.status, 'parked', `${m.pid} must not cross-multiply`);
    assert.ok(m.reasons.includes('zigbee-model-ambiguous-multi-mfr'));
  }
});

test('P3631 hard rule: pid only for a driver where the mfr pre-exists', () => {
  const fixture = `
    {
        zigbeeModel: ["ZG-204ZL", "HS204ZL"],
        fingerprint: tuya.fingerprint("TS0601", ["_TZD200_gfng0whq"]),
        model: "ZG-204ZL",
        vendor: "HOBEIAN",
        description: "Luminance motion sensor",
    },
  `;
  const evidence = A.parseZhcPairingForms([{ name: 'hobeian.ts', text: fixture }]);
  const wrongDriver = [driver('climate_sensor', 'sensor',
    ['measure_temperature', 'measure_humidity'], ['_TZ3000_someone1'], ['TS0201'])];
  assert.deepEqual(A.pairingGaps(wrongDriver, evidence), []);
  const rightDriver = [driver('presence_sensor_radar', 'sensor',
    ['alarm_motion', 'measure_luminance'], ['_TZD200_gfng0whq'], ['TS0601'])];
  const gaps = A.pairingGaps(rightDriver, evidence);
  assert.deepEqual(gaps[0].missing.map((m) => m.pid).sort(), ['HS204ZL', 'ZG-204ZL']);
  assert.ok(gaps[0].missing.every((m) => m.status === 'proposed'));
});

test('P3631 class control: incoherent parked, coherent proposed, gang checked', () => {
  const fixture = `
    { fingerprint: tuya.fingerprint("TS011F", ["_TZ3000_plugplug"]), model: "ZMO-606-20A",
      vendor: "Zemismart", description: "Smart plug with power monitoring" },
    { fingerprint: tuya.fingerprint("TS0601", ["_TZE200_trvtrv12"]), model: "ME167",
      vendor: "AVATTO", description: "Thermostatic radiator valve",
      whiteLabel: [tuya.whitelabel("AVATTO", "ME167", "Thermostatic radiator valve", ["_TZE200_trvtrv12"])] },
    { fingerprint: tuya.fingerprint("TS0002", ["_TZ3000_ganggang"]), model: "SW2",
      vendor: "Moes", description: "2 gang wall switch",
      whiteLabel: [tuya.whitelabel("Moes", "SW2-ZB", "2 gang wall switch", ["_TZ3000_ganggang"])] },
    { fingerprint: tuya.fingerprint("TS0601", ["_TZE2841000000_synth123"]), model: "SYN1",
      vendor: "Tuya", description: "Temperature and humidity sensor",
      whiteLabel: [tuya.whitelabel("Tuya", "SYN1", "Temperature and humidity sensor", ["_TZE2841000000_synth123"])] },
  `;
  const evidence = A.parseZhcPairingForms([{ name: 'tuya.ts', text: fixture }]);
  const drivers = [
    driver('climate_sensor', 'sensor', ['measure_temperature', 'measure_humidity'],
      ['_TZ3000_plugplug', '_TZE200_trvtrv12', '_TZE2841000000_synth123'], ['TS0201']),
    driver('device_radiator_valve', 'thermostat', ['target_temperature'], ['_TZE200_trvtrv12'], ['TS0601']),
    driver('switch_1gang', 'socket', ['onoff'], ['_TZ3000_ganggang'], ['TS0001']),
    driver('switch_2gang', 'socket', ['onoff', 'onoff.gang2'], ['_TZ3000_ganggang'], ['TS0002']),
  ];
  const gaps = A.pairingGaps(drivers, evidence);
  const find = (drv, pid) => gaps.filter((g) => g.driver === drv)
    .flatMap((g) => g.missing).find((m) => m.pid === pid);
  assert.equal(find('climate_sensor', 'TS011F').status, 'parked');
  assert.ok(find('climate_sensor', 'TS011F').reasons.some((r) => r.startsWith('class-incoherent')));
  assert.equal(find('climate_sensor', 'ME167').status, 'parked');
  assert.equal(find('device_radiator_valve', 'ME167').status, 'proposed');
  assert.equal(find('switch_1gang', 'SW2-ZB').status, 'parked');
  assert.ok(find('switch_1gang', 'SW2-ZB').reasons.some((r) => r.startsWith('gang-mismatch')));
  assert.equal(find('switch_2gang', 'SW2-ZB').status, 'proposed');
  assert.equal(find('climate_sensor', 'SYN1').status, 'parked');
  assert.ok(find('climate_sensor', 'SYN1').reasons.includes('malformed-mfr'));
});

test('P3631 dual-home and parasite risk are review-required, lot is capped', () => {
  const fixture = `
    { fingerprint: tuya.fingerprint("TS0501B", ["_TZB210_rkgngb5o"]), model: "TS0501B",
      vendor: "Tuya", description: "Dimmable LED bulb" },
  `;
  const evidence = A.parseZhcPairingForms([{ name: 'tuya.ts', text: fixture }]);
  const bigMfrs = ['_TZB210_rkgngb5o', ...Array.from({ length: 500 }, (_, i) => `_TZ3000_big${i}`)];
  const drivers = [
    driver('led_controller_dimmable', 'light', ['dim'], ['_TZB210_rkgngb5o'], ['TS0501B']),
    driver('bulb_tunable_white', 'light', ['dim'], bigMfrs, ['TS0502B']),
  ];
  const gaps = A.pairingGaps(drivers, evidence);
  const dual = gaps.find((g) => g.driver === 'bulb_tunable_white').missing[0];
  assert.equal(dual.status, 'proposed');
  assert.equal(dual.reviewRequired, true);
  assert.ok(dual.reasons.some((r) => r.startsWith('dual-home:led_controller_dimmable')));
  assert.ok(dual.reasons.some((r) => r.startsWith('parasite-risk:')));
  const { lot, overflow } = A.proposeCompletions(gaps, 0);
  assert.equal(lot.length, 0);
  assert.equal(overflow.length, 1);
  assert.ok(overflow[0].reasons.some((r) => r.startsWith('lot-cap:')));
});

test('P3631 ledger v2 records the hardened method and survivor counts', () => {
  const ledger = readJson('data/leads/pairing-pid-gaps.json');
  assert.equal(ledger.version, 2);
  assert.match(ledger.method, /definition-block/i);
  assert.ok(Number.isInteger(ledger.gapCouples) && ledger.gapCouples >= 0);
  assert.ok(Number.isInteger(ledger.proposedPidCouples));
  assert.ok(Number.isInteger(ledger.parkedPidCouples));
  assert.ok(ledger.previousLedger && ledger.previousLedger.gapCouples === 553);
  assert.ok(Array.isArray(ledger.topDrivers));
  assert.match(ledger.why, /pairing/i);
});

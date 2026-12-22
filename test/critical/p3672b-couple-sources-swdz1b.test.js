'use strict';
/** P3672b - Couple-sources SSOT ledger entry and long-prefix ID_RE support for Nova Digital SWDZ-1-B (_TZE28C1000000_1co7rppm|TS0601). */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { ID_RE, parseZ2M } = require('../../tools/ci/ssot-couple-enrich');

const ROOT = path.join(__dirname, '..', '..');
const ZHC_URL = 'https://github.com/Koenkk/zigbee-herdsman-converters/blob/fd62d6d770f4319ac5b266b01b2b89844831d0ee/src/devices/tuya.ts#L8687';

describe('P3672b SWDZ-1-B couple-sources SSOT entry and long-prefix ID_RE', () => {
  it('records _tze28c1000000_1co7rppm|TS0601 as verified with pinned zhc URL on switch_dimmer_1gang', () => {
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ssot/couple-sources.json'), 'utf8'));
    const entry = doc.couples['_tze28c1000000_1co7rppm|TS0601'];
    assert.ok(entry, 'missing couple-sources entry');
    assert.strictEqual(entry.mfr, '_TZE28C1000000_1co7rppm');
    assert.strictEqual(entry.pid, 'TS0601');
    assert.strictEqual(entry.status, 'verified');
    assert.deepStrictEqual(entry.drivers, ['switch_dimmer_1gang']);
    assert.ok(entry.sources.some((s) => s.source === 'z2m' && s.url === ZHC_URL && s.patch === 'P3672b'));
    assert.ok(entry.sources.some((s) => s.source === 'z2m-docs' && s.url === 'https://www.zigbee2mqtt.io/devices/SWDZ-1-B.html'));
  });

  it('ID_RE and parseZ2M accept newer Tuya long-prefix ids like _TZE28C1000000_1co7rppm and reject junk', () => {
    assert.strictEqual(ID_RE.test('_TZE28C1000000_1co7rppm'), true);
    assert.strictEqual(ID_RE.test('_TZE2841000000_qf5mzewi'), true);
    assert.strictEqual(ID_RE.test('evil();'), false);
    const sample = 'fingerprint: tuya.fingerprint("TS0601", ["_TZE28C1000000_1co7rppm"]), model: "SWDZ-1-B", vendor: "Nova Digital",';
    const parsed = parseZ2M(sample);
    assert.strictEqual(parsed.size, 1);
    assert.strictEqual(parsed.get('_tze28c1000000_1co7rppm|TS0601').model, 'SWDZ-1-B');
  });
});

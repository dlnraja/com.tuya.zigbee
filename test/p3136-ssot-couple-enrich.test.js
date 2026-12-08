'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { parseZ2M } = require('../tools/ci/ssot-couple-enrich');

describe('P3136 SSOT couple-sources ledger', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'ssot', 'couple-sources.json'), 'utf8'));
  it('has meta counts and exact-couple keys only', () => {
    assert.ok(doc._meta.counts.total > 0);
    // WHY: Tuya also ships zero-padded mfr ids (_TZE2841000000_*, _TZE28C1000000_*),
    // which are real exact couples (P3451). The previous {2,5} chip group stopped
    // before the 1000000 pad, so those keys were rejected even though they are valid.
    const COUPLE_KEY = /^_t[a-z0-9]{2,5}(?:1000000)?_[a-z0-9]{4,16}\|[A-Za-z0-9_. +/\-]{2,40}$/;
    // WHY(P3542): a few real exact couples are not Tuya-made (zhc woolley.ts eWeLink plug, zhc hobeian.ts
    // HOBEIAN radar: vendor name + zigbeeModel). They are listed one by one here, never by pattern, and
    // each must be verified with an http(s) source URL. Every other key still has to match the Tuya form.
    const NON_TUYA_EXACT = new Set(['ewelink|CK-BL702-SWP-01(7020)', 'hobeian|CK-BL702-MWS-01(7016)']);
    for (const k of Object.keys(doc.couples)) {
      if (NON_TUYA_EXACT.has(k)) {
        const c = doc.couples[k];
        assert.strictEqual(c.status, 'verified', k);
        assert.ok((c.sources || []).some((s) => /^https?:\/\//.test(String(s.url || ''))), k + ' needs an http(s) source URL');
        assert.ok(Array.isArray(c.drivers) && c.drivers.length === 1, k + ' must name exactly one driver');
        continue;
      }
      assert.match(k, COUPLE_KEY);
    }
    // Strengthening: the four P3451 padded keys must stay in the ledger and match.
    for (const k of [
      '_tze2841000000_s4ihi63r|TS0601',
      '_tze28c1000000_fwondbzy|TS0601',
      '_tze2841000000_zm8zpwas|TS0601',
      '_tze2841000000_hodyryli|TS0601',
    ]) {
      assert.match(k, COUPLE_KEY);
      assert.ok(doc.couples[k], k);
    }
  });
  it('verified entries always carry an external source', () => {
    for (const c of Object.values(doc.couples)) {
      if (c.status !== 'verified') continue;
      assert.ok(c.sources.some((s) => s.source === 'z2m' || s.source === 'zha' || s.external), c.mfr + '|' + c.pid);
    }
  });
  it('flags _TZ3000_dfgbtub0|TS0044 as unverified and TS0042 as verified (Z2M whitelabel)', () => {
    assert.strictEqual(doc.couples['_tz3000_dfgbtub0|TS0044'].status, 'unverified');
    assert.strictEqual(doc.couples['_tz3000_dfgbtub0|TS0042'].status, 'verified');
  });
  it('keeps no house/user data', () => {
    const raw = JSON.stringify(doc);
    assert.ok(!/@|ieee|0x[0-9a-f]{16}/i.test(raw));
  });
  it('parser extracts whitelabel couples with the enclosing model id, ignores junk', () => {
    const src = '\n    {\n        zigbeeModel: ["TS0042"],\n        whiteLabel: [tuya.whitelabel("V", "M", "d", ["_TZ3000_abcd1234", "evil();"])],\n    },\n';
    const m = parseZ2M(src);
    assert.ok(m.has('_tz3000_abcd1234|TS0042'));
    assert.strictEqual(m.size, 1);
  });
});

describe('P3136b ZHA #1746 facts (TS0042 remotes)', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'ssot', 'couple-sources.json'), 'utf8'));
  it('both #1746 couples carry the curated source and stay on button_wireless_2', () => {
    for (const k of ['_tz3000_dfgbtub0|TS0042', '_tz3000_5e235jpa|TS0042']) {
      assert.ok(doc.couples[k].sources.some((s) => s.source === 'curated'), k);
      assert.ok(doc.couples[k].drivers.includes('button_wireless_2'), k);
    }
  });
  it('0xFD press_type map matches the ZHA quirk (0 single, 1 double, 2 long)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'buttons', 'ButtonEventRouter.js'), 'utf8');
    assert.match(src, /FD_PRESS = \{ 0: 'single', 1: 'double', 2: 'long' \}/);
  });
  it('TS0042 profile never configures battery reporting (ZHA PR #2288)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'drivers', 'button_wireless_2', 'device.js'), 'utf8');
    assert.match(src, /skipBatteryReporting: true/);
  });
});

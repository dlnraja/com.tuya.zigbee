'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const root = path.join(__dirname, '..', '..');
const couples = JSON.parse(fs.readFileSync(path.join(root, 'data/ssot/couple-sources.json'), 'utf8')).couples;
const KEYS = ['_tze200_2aaelwxk|ts0225', '_tze200_crq3r3la|ts0225', 'hobeian|ck-bl702-mws-01(7016)'];
describe('P3524 couple-sources URL for ZG-205Z/A exact couples', () => {
  for (const want of KEYS) {
    it(`${want} has a URL and lives on presence_sensor_radar`, () => {
      const key = Object.keys(couples).find((k) => k.toLowerCase() === want);
      assert.ok(key, 'missing entry');
      const e = couples[key];
      const urls = (e.sources || []).map((s) => (s && s.url) || '').filter((u) => /^https?:\/\//i.test(u));
      assert.ok(urls.length > 0, 'no source URL');
      assert.ok(e.drivers.includes('presence_sensor_radar'));
    });
  }
  it('does not retarget the ZG-204ZM TS0601 couple', () => {
    const key = Object.keys(couples).find((k) => k.toLowerCase() === '_tze200_2aaelwxk|ts0601');
    if (!key) return;
    const urlsBeforeNeeded = (couples[key].sources || []);
    assert.ok(couples[key].drivers.includes('presence_sensor_radar'));
    // TS0601 is the other model; we must not have rewritten it into a TS0225-only note
    assert.notStrictEqual(couples[key].pid, 'TS0225');
  });
});

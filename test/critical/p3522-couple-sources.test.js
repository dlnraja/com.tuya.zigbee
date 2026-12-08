'use strict';
// P3522: every moved NEO/Nous NAS-WV03B/B2 gallon couple must have a couple-sources
// entry with a URL, drivers including water_valve_smart (not climate_sensor).
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const root = path.join(__dirname, '..', '..');
const couples = JSON.parse(fs.readFileSync(path.join(root, 'data/ssot/couple-sources.json'), 'utf8')).couples;
const IDS = ['_tze204_a9ojznj8','_tze284_a9ojznj8','_tze204_rzrrjkz2','_tze284_rzrrjkz2',
  '_tze204_uab532m0','_tze284_uab532m0','_tze204_nnhwcvbk','_tze284_nnhwcvbk'];
describe('P3522 couple-sources URL after climate_sensor -> water_valve_smart', () => {
  for (const id of IDS) {
    it(`${id}|TS0601 has a URL and lives on water_valve_smart`, () => {
      const key = Object.keys(couples).find((k) => k.toLowerCase() === `${id}|ts0601`);
      assert.ok(key, 'missing entry');
      const e = couples[key];
      const urls = (e.sources || []).map((s) => (s && s.url) || '').filter((u) => /^https?:\/\//i.test(u));
      assert.ok(urls.length > 0, 'no source URL');
      assert.ok(e.drivers.includes('water_valve_smart'));
      assert.ok(!e.drivers.includes('climate_sensor'));
    });
  }
});

'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const root = path.join(__dirname, '..', '..');
const couples = JSON.parse(fs.readFileSync(path.join(root, 'data/ssot/couple-sources.json'), 'utf8')).couples;
const MOVES = {
  device_radiator_valve: ['_tze200_4aijvczq','_tze200_r5ksy7qo','_tze200_ybsqljjg'],
  smart_breaker: ['_tze200_wbhaespm','_tze204_wbhaespm','_tze284_wbhaespm'],
  power_meter: ['_tze200_iwn0gpzz','_tze204_iwn0gpzz','_tze284_iwn0gpzz'],
};
describe('P3523 couple-sources URL after climate_sensor moves', () => {
  for (const [drv, ids] of Object.entries(MOVES)) {
    for (const id of ids) {
      it(`${id}|TS0601 has a URL and lives on ${drv}`, () => {
        const key = Object.keys(couples).find((k) => k.toLowerCase() === `${id}|ts0601`);
        assert.ok(key, 'missing entry');
        const e = couples[key];
        const urls = (e.sources || []).map((s) => (s && s.url) || '').filter((u) => /^https?:\/\//i.test(u));
        assert.ok(urls.length > 0, 'no source URL');
        assert.ok(e.drivers.includes(drv));
        assert.ok(!e.drivers.includes('climate_sensor'));
      });
    }
  }
});

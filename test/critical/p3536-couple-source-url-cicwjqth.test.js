'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const sources = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ssot/couple-sources.json'), 'utf8')).couples;
describe('couple-sources entry for _TZ3000_cicwjqth + TS011F', () => {
  const entry = sources['_tz3000_cicwjqth|TS011F'];
  it('exists and has an http(s) source URL', () => {
    assert.ok(entry, 'entry missing');
    const urls = (entry.sources || []).map((s) => (s && (s.url || s.ref || s.href)) || '').filter((u) => /^https?:\/\//i.test(u));
    assert.ok(urls.length > 0, 'no source URL');
  });
  it('allows plug_energy_monitor, not usb_dongle_triple', () => {
    assert.ok(entry.drivers.includes('plug_energy_monitor'));
    assert.ok(!entry.drivers.includes('usb_dongle_triple'));
  });
});

'use strict';
// P3536: Autonomous review (semantic review) on stable-v5 @accd921a2e (P3530) failed with
// "invented _tz3000_cicwjqth|ts011f on plug_energy_monitor: couple-sources entry with a URL is required".
// The SSOT entry existed (z2m GreenSun HSC-ZW-EU, TS011F_plug_1 whitelabel) but had no URL and still
// pinned the old driver usb_dongle_triple. The entry must carry a source URL and allow plug_energy_monitor.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const sources = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ssot/couple-sources.json'), 'utf8')).couples;
const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/plug_energy_monitor/driver.compose.json'), 'utf8')).zigbee;

describe('P3536 couple-sources entry for _TZ3000_cicwjqth + TS011F', () => {
  const entry = sources['_tz3000_cicwjqth|TS011F'];

  it('exists and has an http(s) source URL', () => {
    assert.ok(entry, 'entry missing');
    const urls = (entry.sources || []).map((s) => (s && (s.url || s.ref || s.href)) || '').filter((u) => /^https?:\/\//i.test(u));
    assert.ok(urls.length > 0, 'no source URL');
  });

  it('allows plug_energy_monitor, where the couple now lives', () => {
    assert.ok(entry.drivers.includes('plug_energy_monitor'));
    assert.ok(!entry.drivers.includes('usb_dongle_triple'));
    const mfrs = [].concat(compose.manufacturerName || []).map((m) => m.toLowerCase());
    const pids = [].concat(compose.productId || []).map((p) => p.toUpperCase());
    assert.ok(mfrs.includes('_tz3000_cicwjqth') && pids.includes('TS011F'));
  });
});

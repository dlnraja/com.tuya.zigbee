'use strict';
/**
 * P3510 - Apple Home (HomeKit) + Siri compatibility guard.
 *
 * Apple Home sees a Homey device through Homey's Matter Bridge app (or the community HomeKitty app).
 * Both pick the device class and read EXACT standard capability ids; custom capabilities,
 * sub-capabilities (onoff.gang2) and non-standard values are invisible or break the mapping.
 * tools/ci/homekit-matter-compat-report.js scans every driver manifest; this test only blocks
 * REGRESSIONS: a driver may keep its current exception (data/homekit-matter-compat-allowlist.json),
 * but a new driver / a new category that is not in the allowlist fails here.
 * Fix by using a standard class + standard capabilities (additive: never rename or remove a
 * capability, never write null into a standard capability), or review and extend the allowlist.
 */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const R = require('../../tools/ci/homekit-matter-compat-report');
const allow = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'homekit-matter-compat-allowlist.json'), 'utf8')).drivers;
const SYS = new Set(Object.keys(require('homey-lib').getCapabilities()));
const CLS = new Set(Object.keys(require('homey-lib').getDeviceClasses()));
const audit = (compose, id = 'x_test') => R.auditDriver(id, compose, SYS, CLS);
const cats = (r) => [...new Set(r.findings.map((f) => f.cat))];

describe('P3510 Apple Home / Siri compatibility', () => {
  it('no driver regresses beyond the allowlist (class, core capability, range, multi-gang, battery)', () => {
    const rows = R.run({ root: ROOT });
    assert.ok(rows.length > 100, 'drivers scanned');
    const bad = [];
    for (const r of rows) {
      const allowed = new Set(allow[r.driver] || []);
      for (const c of cats(r).filter((x) => R.GUARDED.includes(x))) {
        if (!allowed.has(c)) { bad.push(`${r.driver} [${r.class}] ${c}: ${r.findings.filter((f) => f.cat === c).map((f) => f.msg).join('; ')}`); }
      }
    }
    assert.deepStrictEqual(bad, [], `new Apple Home/Siri compatibility regressions (use a standard class + standard capabilities, or review the allowlist):\n${bad.join('\n')}`);
  });

  it('every class is a valid Homey class (invalid class breaks validation and the bridge)', () => {
    const bad = R.run({ root: ROOT }).filter((r) => r.findings.some((f) => /invalid class/.test(f.msg))).map((r) => r.driver);
    assert.deepStrictEqual(bad, []);
  });

  it('allowlist only names guarded categories and existing categories', () => {
    for (const [d, c] of Object.entries(allow)) {
      assert.ok(Array.isArray(c) && c.every((x) => R.GUARDED.includes(x)), `${d}: ${c}`);
    }
  });

  it('detector: a curtain on class "other" or "socket" is flagged', () => {
    assert.ok(cats(audit({ class: 'other', capabilities: ['windowcoverings_set'] }, 'curtain_x')).includes('CLASS_OTHER'));
    assert.ok(cats(audit({ class: 'socket', capabilities: ['onoff', 'windowcoverings_set'] }, 'curtain_x')).includes('CLASS_WRONG'));
    assert.deepStrictEqual(cats(audit({ class: 'curtain', capabilities: ['windowcoverings_set', 'windowcoverings_state'] }, 'curtain_x')), []);
  });

  it('detector: lock, light and sensor families need their standard class', () => {
    assert.ok(cats(audit({ class: 'sensor', capabilities: ['locked', 'alarm_contact'] }, 'door_x')).includes('CLASS_WRONG'));
    assert.ok(cats(audit({ class: 'socket', capabilities: ['onoff', 'dim', 'light_hue', 'light_saturation'] }, 'x')).includes('CLASS_WRONG'));
    assert.ok(cats(audit({ class: 'socket', capabilities: ['alarm_water', 'measure_temperature'] }, 'leak_x')).includes('CLASS_WRONG'));
    assert.deepStrictEqual(cats(audit({ class: 'lock', capabilities: ['locked', 'alarm_contact'] }, 'door_x')).filter((c) => c !== 'CLASS_HIDES'), []);
  });

  it('detector: non-standard ranges and enum values are flagged', () => {
    const rng = (caps, opts, cls = 'light') => cats(audit({ class: cls, capabilities: caps, capabilitiesOptions: opts }, 'bulb_x'));
    assert.ok(rng(['onoff', 'dim'], { dim: { min: 0, max: 100 } }).includes('RANGE'));
    assert.ok(rng(['measure_battery'], { measure_battery: { min: 0, max: 1 } }, 'sensor').includes('RANGE'));
    assert.ok(rng(['windowcoverings_state'], { windowcoverings_state: { values: [{ id: 'up' }, { id: 'stop' }] } }, 'curtain').includes('RANGE'));
    assert.ok(rng(['target_temperature', 'thermostat_mode'], { thermostat_mode: { values: [{ id: 'comfort' }, { id: 'eco' }] } }, 'thermostat').includes('RANGE'));
    assert.ok(!rng(['onoff', 'dim'], { dim: { min: 0, max: 1, step: 0.01 } }).includes('RANGE'));
    assert.ok(!rng(['windowcoverings_state'], { windowcoverings_state: { values: [{ id: 'up' }, { id: 'idle' }, { id: 'down' }] } }, 'curtain').includes('RANGE'));
  });

  it('detector: multi-gang without base onoff, custom core cap, battery mismatch', () => {
    assert.ok(cats(audit({ class: 'socket', capabilities: ['onoff.gang1', 'onoff.gang2'] }, 'switch_x')).includes('MULTIGANG'));
    assert.ok(!cats(audit({ class: 'socket', capabilities: ['onoff', 'onoff.gang1', 'onoff.gang2'] }, 'switch_x')).includes('MULTIGANG'));
    assert.ok(cats(audit({ class: 'socket', capabilities: ['onoff_1', 'onoff_2'] }, 'switch_x')).includes('CUSTOM_CORE'));
    assert.ok(cats(audit({ class: 'sensor', capabilities: ['alarm_contact'], energy: { batteries: ['CR2032'] } }, 'door_x')).includes('BATTERY'));
    assert.ok(!cats(audit({ class: 'sensor', capabilities: ['alarm_contact', 'measure_battery'], energy: { batteries: ['CR2032'] } }, 'door_x')).includes('BATTERY'));
  });

  it('hybrid_light_windowcoverings flow cards write 0..1 into windowcoverings_set (not 0..100)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers', 'hybrid_light_windowcoverings', 'driver.js'), 'utf8');
    assert.ok(!/windowcoverings_set',\s*100\b/.test(src));
    assert.ok(/windowcoverings_set',\s*1\)/.test(src));
    assert.ok(/Number\(args\.position\)\s*\/\s*100/.test(src));
  });
});

'use strict';

/**
 * P3431 — Official Homey SDK v3 Energy, Batteries, Alarms & Alerts SSOT + Fleet Gate
 * Verifies SSOT/rule docs and enforces Athom SDK3 Energy & Alarm invariants across every driver.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { describe, it } = require('../_support/dual-runner');

const ROOT = path.resolve(__dirname, '../..');

function checkDriverBatteries(d, capSet, energy, validBatteries) {
  const errs = [];
  if (capSet.has('measure_battery') && capSet.has('alarm_battery')) {
    errs.push(`${d.id}: combines measure_battery and alarm_battery`);
  }
  const needsBatteries = (capSet.has('measure_battery') || capSet.has('alarm_battery'))
    && !energy.homeBattery && !energy.electricCar;
  if (needsBatteries && (!Array.isArray(energy.batteries) || !energy.batteries.length)) {
    errs.push(`${d.id}: battery capability without energy.batteries`);
  }
  for (const b of energy.batteries || []) {
    if (!validBatteries.has(b)) { errs.push(`${d.id}: invalid Athom battery type ${b}`); }
  }
  return errs;
}

function checkDriverApproximation(d, baseCaps, energy, powerCaps) {
  if (!energy.approximation) { return []; }
  const errs = [];
  const keys = Object.keys(energy.approximation);
  const isOnOff = keys.length === 2 && keys.includes('usageOn') && keys.includes('usageOff');
  const isConst = keys.length === 1 && keys.includes('usageConstant');
  if (!isOnOff && !isConst) {
    errs.push(`${d.id}: invalid energy.approximation oneOf shape ${JSON.stringify(energy.approximation)}`);
  }
  if ([...baseCaps].some((c) => powerCaps.has(c))) {
    errs.push(`${d.id}: energy.approximation combined with measure_power/meter_power`);
  }
  return errs;
}

function checkDriverEnergy(d, validBatteries, powerCaps) {
  const caps = d.capabilities || [];
  const capSet = new Set(caps);
  const baseCaps = new Set(caps.map((c) => String(c).split('.')[0]));
  const energy = d.energy || {};
  return [
    ...checkDriverBatteries(d, capSet, energy, validBatteries),
    ...checkDriverApproximation(d, baseCaps, energy, powerCaps),
  ];
}

describe('P3431 Homey SDK3 Energy, Alarms & Alerts SSOT + fleet compliance', () => {
  it('ships complete SSOT JSON and rule docs synced with Athom homey-lib v2.52.0', () => {
    const ssot = JSON.parse(fs.readFileSync(
      path.join(ROOT, 'config/architecture/homey-sdk3-energy-alarms-ssot.json'), 'utf8'
    ));
    assert.strictEqual(ssot.energy.validBatteryTypes.length, 19);
    assert.strictEqual(ssot.energy.validSchemaKeys.length, 11);
    assert.strictEqual(ssot.alarmsAndAlerts.systemAlarmCapabilities.length, 43);
    assert.deepStrictEqual(
      ssot.alarmsAndAlerts.zoneActivityCapabilities,
      ['alarm_motion', 'alarm_contact', 'alarm_vibration', 'alarm_occupancy', 'alarm_presence']
    );
    assert.strictEqual(ssot.zigbeeSdk3Rules.iasZoneAutoEnrollmentMinHomeyVersion, '13.1.2');
    assert.ok(fs.existsSync(path.join(ROOT, 'docs/rules/HOMEY_SDK3_ENERGY_ALARMS.md')));
    assert.ok(fs.existsSync(path.join(ROOT, '.agents/rules/homey-sdk3-energy-alarms.md')));

    const energySsot = JSON.parse(fs.readFileSync(
      path.join(ROOT, 'config/architecture/energy-compensation-ssot.json'), 'utf8'
    ));
    assert.strictEqual(energySsot.officialHomeySdk3Ref, 'config/architecture/homey-sdk3-energy-alarms-ssot.json');

    const capUx = JSON.parse(fs.readFileSync(
      path.join(ROOT, 'config/architecture/homey-capability-ux-ssot.json'), 'utf8'
    ));
    assert.strictEqual(capUx.alarmAndAlertRules.ssotRef, 'config/architecture/homey-sdk3-energy-alarms-ssot.json');

    const constPath = path.join(ROOT, '.specify/memory/constitution.md');
    if (fs.existsSync(constPath)) {
      const c = fs.readFileSync(constPath, 'utf8');
      assert.ok(c.includes('R25.'), 'constitution must declare R25');
    }
  });

  it('enforces Homey SDK3 Energy & Battery rules across all drivers in app.json', () => {
    const ssot = JSON.parse(fs.readFileSync(
      path.join(ROOT, 'config/architecture/homey-sdk3-energy-alarms-ssot.json'), 'utf8'
    ));
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const validBatteries = new Set(ssot.energy.validBatteryTypes);
    const powerCaps = new Set(['measure_power', 'meter_power']);
    const violations = app.drivers.flatMap((d) => checkDriverEnergy(d, validBatteries, powerCaps));
    assert.deepStrictEqual(violations, [], `Homey SDK3 Energy violations:\n${violations.join('\n')}`);
  });

  it('enforces Homey SDK3 Alarm/Capability rules & EstimatedEnergyCaps approximated flag', () => {
    const ssot = JSON.parse(fs.readFileSync(
      path.join(ROOT, 'config/architecture/homey-sdk3-energy-alarms-ssot.json'), 'utf8'
    ));
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const systemAlarms = new Set(ssot.alarmsAndAlerts.systemAlarmCapabilities);
    const customCaps = app.capabilities || {};
    const shadowAllowlist = new Set(ssot.alarmsAndAlerts.customCapabilityRules.legacyShadowRatchetAllowlist);
    const violations = [];

    for (const capId of Object.keys(customCaps)) {
      if (systemAlarms.has(capId) && !shadowAllowlist.has(capId)) {
        violations.push(`custom capability shadows system alarm: ${capId}`);
      }
    }
    for (const d of app.drivers) {
      for (const c of d.capabilities || []) {
        const base = String(c).split('.')[0];
        if (base.startsWith('alarm_') && !systemAlarms.has(base) && !customCaps[base]) {
          violations.push(`${d.id}: undeclared alarm capability ${c}`);
        }
      }
    }
    assert.deepStrictEqual(violations, [], `Homey SDK3 Alarm violations:\n${violations.join('\n')}`);

    const estSrc = fs.readFileSync(path.join(ROOT, 'lib/energy/EstimatedEnergyCaps.js'), 'utf8');
    assert.ok(estSrc.includes('approximated: true'), 'EstimatedEnergyCaps must mark dynamic measure_power approximated: true');
  });
});

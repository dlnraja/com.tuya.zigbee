'use strict';
// P3612 (#559 Lalla80111): Verify UnifiedPlugBase._setupZCLReporting scales minChange
// proportionally for direct-unit plugs (_TZ3210_w0qqde0g -> div 1 instead of 10)
// and logs real configureReporting failures cleanly instead of unconditionally logging [OK].
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { CONFIGS: REPORTING } = require(path.join(ROOT, 'lib', 'constants', 'REPORTING_CONFIGS'));
const { containsCI } = require(path.join(ROOT, 'lib', 'utils', 'CaseInsensitiveMatcher'));
const SRC = fs.readFileSync(path.join(ROOT, 'lib', 'devices', 'UnifiedPlugBase.js'), 'utf8');

function extractMethodBody(methodSignature, endMarker) {
  const start = SRC.indexOf(methodSignature);
  assert.ok(start >= 0, `${methodSignature} not found in UnifiedPlugBase.js`);
  const bodyStart = SRC.indexOf('{', start) + 1;
  const endPos = SRC.indexOf(endMarker, bodyStart);
  assert.ok(endPos > bodyStart, `End marker ${endMarker} not found after ${methodSignature}`);
  return SRC.slice(bodyStart, endPos);
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const setupZclReportingFn = new AsyncFunction(
  'zclNode',
  'REPORTING',
  extractMethodBody('async _setupZCLReporting(zclNode)', '  // v5.8.49: Read initial plug state')
    .replace(/\}\s*$/, '')
);

// Evaluate zclEnergyDivisors from source so divisor logic stays coupled to UnifiedPlugBase.js
const divGetterBody = extractMethodBody('get zclEnergyDivisors()', '  /**\n   * v5.5.130');
const divGetterFn = new Function('containsCI', divGetterBody.replace(/\}\s*$/, ''));

function createMockPlug(settings = {}, { elecErr = null, onOffErr = null, meterErr = null } = {}) {
  const logs = [];
  const calls = { onOff: null, elec: null, meter: null };
  const dev = {
    logs,
    calls,
    getSetting: (k) => settings[k],
    getManufacturerName: () => settings.zb_manufacturer_name || '',
    log: (...a) => logs.push(a.join(' ')),
    _p3294Warn: (where, e) => logs.push(`[WARN] P3294 ${where}: ${e && e.message ? e.message : e}`),
    get zclEnergyDivisors() {
      return divGetterFn.call(this, containsCI);
    },
    setupReporting: (zclNode) => setupZclReportingFn.call(dev, zclNode, REPORTING),
  };

  const zclNode = {
    endpoints: {
      1: {
        clusters: {
          onOff: {
            configureReporting: async (cfg) => {
              if (onOffErr) { throw onOffErr; }
              calls.onOff = cfg;
            },
          },
          haElectricalMeasurement: {
            bind: async () => {},
            configureReporting: async (cfg) => {
              if (elecErr) { throw elecErr; }
              calls.elec = cfg;
            },
          },
          seMetering: {
            bind: async () => {},
            configureReporting: async (cfg) => {
              if (meterErr) { throw meterErr; }
              calls.meter = cfg;
            },
          },
        },
      },
    },
  };

  return { dev, zclNode };
}

describe('P3612 (#559) UnifiedPlugBase._setupZCLReporting minChange scaling & error reporting', () => {
  it('scales default minChange to 1 W and 1 V for direct-unit plug (_TZ3210_w0qqde0g)', async () => {
    const { dev, zclNode } = createMockPlug({ zb_manufacturer_name: '_TZ3210_w0qqde0g' });
    const res = await dev.setupReporting(zclNode);
    assert.strictEqual(dev.calls.elec.activePower.minChange, 1);
    assert.strictEqual(dev.calls.elec.rmsVoltage.minChange, 1);
    assert.strictEqual(dev.calls.elec.rmsCurrent.minChange, 50);
    assert.deepStrictEqual(res, {
      configured: ['onOff', 'electricalMeasurement', 'metering'],
      failed: [],
    });
    const all = dev.logs.join('\n');
    assert.ok(all.includes('[PLUG] [OK] ZCL reporting configured'), all);
  });

  it('keeps default deciWatt/deciVolt minChange (10) for standard plug (_TZ3000_g5xawfcq)', async () => {
    const { dev, zclNode } = createMockPlug({ zb_manufacturer_name: '_TZ3000_g5xawfcq' });
    const res = await dev.setupReporting(zclNode);
    assert.strictEqual(dev.calls.elec.activePower.minChange, 10);
    assert.strictEqual(dev.calls.elec.rmsVoltage.minChange, 10);
    assert.strictEqual(dev.calls.elec.rmsCurrent.minChange, 50);
    assert.strictEqual(res.failed.length, 0);
  });

  it('honors report_change_power setting scaled by zclEnergyDivisors without requiring hasSetting()', async () => {
    const direct = createMockPlug({ zb_manufacturer_name: '_TZ3210_w0qqde0g', report_change_power: 5 });
    await direct.dev.setupReporting(direct.zclNode);
    assert.strictEqual(direct.dev.calls.elec.activePower.minChange, 5);

    const std = createMockPlug({ zb_manufacturer_name: '_TZ3000_g5xawfcq', report_change_power: 5 });
    await std.dev.setupReporting(std.zclNode);
    assert.strictEqual(std.dev.calls.elec.activePower.minChange, 50);
  });

  it('logs WARN partial and omits [OK] when electricalMeasurement configureReporting rejects', async () => {
    const { dev, zclNode } = createMockPlug(
      { zb_manufacturer_name: '_TZ3210_w0qqde0g' },
      { elecErr: new Error('UNSUPPORTED_ATTRIBUTE') }
    );
    const res = await dev.setupReporting(zclNode);
    assert.deepStrictEqual(res, {
      configured: ['onOff', 'metering'],
      failed: ['electricalMeasurement'],
    });
    const all = dev.logs.join('\n');
    assert.ok(all.includes('[PLUG] [WARN] ZCL reporting electricalMeasurement failed: UNSUPPORTED_ATTRIBUTE'), all);
    assert.ok(all.includes('[PLUG] [WARN] ZCL reporting partial: ok=[onOff, metering] failed=[electricalMeasurement]'), all);
    assert.ok(!all.includes('[PLUG] [OK] ZCL reporting configured'), all);
  });

  it('logs WARN failed for all clusters when every configureReporting rejects', async () => {
    const err = new Error('timeout');
    const { dev, zclNode } = createMockPlug(
      { zb_manufacturer_name: '_TZ3210_w0qqde0g' },
      { onOffErr: err, elecErr: err, meterErr: err }
    );
    const res = await dev.setupReporting(zclNode);
    assert.deepStrictEqual(res, {
      configured: [],
      failed: ['onOff', 'electricalMeasurement', 'metering'],
    });
    const all = dev.logs.join('\n');
    assert.ok(all.includes('[PLUG] [WARN] ZCL reporting failed for all clusters: [onOff, electricalMeasurement, metering]'), all);
    assert.ok(!all.includes('[PLUG] [OK] ZCL reporting configured'), all);
  });
});
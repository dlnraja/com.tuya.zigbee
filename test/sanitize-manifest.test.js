'use strict';

// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('./_support/dual-runner');
const assert = require('assert');
const {
  stripDeviceTitleFormatted,
  stripGeneratedButtonOptions,
} = require('../scripts/maintenance/sanitize-manifest.cjs');

describe('Manifest sanitizer', function() {
  it('strips Flow titleFormatted entries that reference the device token', function() {
    const manifest = {
      flow: {
        triggers: [
          {
            id: 'button_pressed',
            titleFormatted: { en: 'Button pressed [[device]]' },
          },
          {
            id: 'safe_trigger',
            titleFormatted: { en: 'DP [[dp]] changed' },
          },
        ],
        conditions: [
          {
            id: 'virtual_presence_confidence_above',
            titleFormatted: {
              en: 'Confidence !{{is above|is not above}} [[device]] [[threshold]]',
            },
          },
        ],
        actions: [
          {
            id: 'tuya_dp_send',
            titleFormatted: { en: 'Send DP [[device]] [[dp]] [[value]]' },
          },
        ],
      },
    };

    assert.strictEqual(stripDeviceTitleFormatted(manifest), 3);
    assert.strictEqual(manifest.flow.triggers[0].titleFormatted, undefined);
    assert.deepStrictEqual(manifest.flow.triggers[1].titleFormatted, { en: 'DP [[dp]] changed' });
    assert.strictEqual(manifest.flow.conditions[0].titleFormatted, undefined);
    assert.strictEqual(manifest.flow.actions[0].titleFormatted, undefined);
  });

  it('keeps device-view button flags (P2626)', function() {
    const manifest = {
      drivers: [{
        id: 'button_wireless_3',
        capabilitiesOptions: {
          'button.1': { getable: false, setable: false, maintenanceAction: false, title: { en: 'Button 1' } },
        },
      }],
    };
    assert.strictEqual(stripGeneratedButtonOptions(manifest), 0);
    assert.deepStrictEqual(manifest.drivers[0].capabilitiesOptions['button.1'], {
      getable: false,
      setable: false,
      maintenanceAction: false,
      title: { en: 'Button 1' },
    });
  });
});

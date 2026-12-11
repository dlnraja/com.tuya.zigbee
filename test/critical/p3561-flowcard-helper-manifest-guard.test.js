'use strict';

/**
 * P3561 - FlowCardHelper manifest guard + scene_switch_4 dedup
 * Prevents FLOW-GUARD Invalid Flow Card ID spam and duplicate run-listener warnings at boot.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { registerButtonFlowCards } = require('../../lib/FlowCardHelper');

describe('P3561 FlowCardHelper manifest guard', () => {
  it('skips undeclared trigger IDs when homey.manifest.flow.triggers is present', () => {
    const requested = [];
    const registered = [];
    const mockDriver = {
      log: () => {},
      homey: {
        manifest: {
          flow: {
            triggers: [
              { id: 'p3561_mock_button_1gang_button_1_pressed' },
              { id: 'p3561_mock_battery_low' },
            ],
          },
        },
        flow: {
          getDeviceTriggerCard: (id) => {
            requested.push(id);
            return {
              registerRunListener: () => {
                registered.push(id);
              },
            };
          },
        },
      },
    };
    registerButtonFlowCards(mockDriver, 'p3561_mock', 1);
    assert.deepStrictEqual(requested, [
      'p3561_mock_button_1gang_button_1_pressed',
      'p3561_mock_battery_low',
    ]);
    assert.deepStrictEqual(registered, requested);
  });

  it('scene_switch_4/driver.js does not double-register flow cards', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/scene_switch_4/driver.js'), 'utf8');
    assert.strictEqual(/this\._registerFlowCards\(\);/.test(src), false);
    assert.ok(src.includes("registerButtonFlowCards(this, 'scene_switch_4', 4)"));
  });
});

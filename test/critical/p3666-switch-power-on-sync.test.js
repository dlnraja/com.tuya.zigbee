'use strict';

// P3666: power_on_behavior capability <-> setting sync ('previous' <-> 'memory')
// and Flow action routing through triggerCapabilityListener (Homey SDK3).
// Dual-runner: Mocha + node --test. Zero IEEE, Latin-1 only.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

function hasNodeTest() { return typeof global.describe !== 'function'; }
function readRel(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n'); }

function runSuite(describeFn, itFn) {
  describeFn('P3666 power_on_behavior capability/setting/flow sync', function () {
    itFn('UnifiedSwitchBase maps previous <-> memory when syncing settings', function () {
      const src = readRel('lib/devices/UnifiedSwitchBase.js');
      assert.ok(src.includes("const capVal = value === 'memory' ? 'previous' : value;"), 'missing memory->previous normalization');
      assert.ok(src.includes("const settingVal = capVal === 'previous' ? 'memory' : capVal;"), 'missing previous->memory mapping');
      assert.ok(src.includes("this._p3575ApplyPowerOn(capVal, 'capability')"), 'missing normalized apply call');
      assert.ok(src.includes('this.setSettings({ power_on_behavior: settingVal })'), 'missing mapped setSettings call');
    });

    itFn('switch_1/2/3/4gang Flow actions route through triggerCapabilityListener', function () {
      for (const rel of [
        'drivers/switch_1gang/driver.js',
        'drivers/switch_2gang/driver.js',
        'drivers/switch_3gang/driver.js',
        'drivers/switch_4gang/driver.js',
      ]) {
        const src = readRel(rel);
        assert.ok(src.includes('P3666: route through capability listener'), rel + ' missing P3666 marker');
        assert.ok(src.includes("triggerCapabilityListener('power_on_behavior'"), rel + ' does not call triggerCapabilityListener');
      }
    });

    itFn('switch_3gang modern Flow action maps args.mode memory -> capability previous', function () {
      const src = readRel('drivers/switch_3gang/driver.js');
      if (src.includes('args.mode')) {
        assert.ok(src.includes("const capBehavior = behavior === 'memory' ? 'previous' : behavior;"), 'switch_3gang must map memory->previous');
        assert.ok(src.includes("triggerCapabilityListener('power_on_behavior', capBehavior)"), 'switch_3gang must pass capBehavior');
      }
    });

    itFn('switch_1gang runtime flow listener triggers hardware listener and updates capability', async function () {
      const src = readRel('drivers/switch_1gang/driver.js');
      const start = src.indexOf("getActionCard('switch_1gang_set_power_on_behavior')");
      assert.ok(start > 0, 'missing switch_1gang_set_power_on_behavior registration');
      const block = src.slice(start, start + 1100);
      const m = block.match(/registerRunListener\((async \(args\) => \{[\s\S]*?return true;\s*\})\)/);
      assert.ok(m, 'could not extract run listener body');
      const calls = [];
      const fakeCtx = { log: function () {} };
      const fn = new Function('return function () { return ' + m[1] + '; }')().call(fakeCtx);
      const fakeDevice = {
        triggerCapabilityListener: async function (cap, val) { calls.push(['trigger', cap, val]); },
        safeSetCapabilityValue: async function (cap, val) { calls.push(['set', cap, val]); },
      };
      const ok = await fn({ device: fakeDevice, behavior: 'previous' });
      assert.strictEqual(ok, true);
      assert.deepStrictEqual(calls, [['trigger', 'power_on_behavior', 'previous'], ['set', 'power_on_behavior', 'previous']]);
    });
  });
}

if (hasNodeTest()) {
  const nt = require('node:test');
  runSuite(nt.describe, nt.it);
} else {
  runSuite(global.describe, global.it);
}

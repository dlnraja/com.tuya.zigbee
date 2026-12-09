'use strict';

// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('./_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { resolve: resolvePressType, resolveAction } = require('../lib/utils/TuyaPressTypeMap');

const ROOT = path.join(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

describe('button flow runtime routing guards', function() {
  it('normalizes physical button vocabulary before dispatching flows', function() {
    const source = read('lib/devices/ButtonDevice.js');

    assert.match(source, /_normalizeButtonPressType\s*\(/);
    assert.match(source, /on:\s*'single'/);
    assert.match(source, /off:\s*'single'/);
    assert.match(source, /toggle:\s*'single'/);
    assert.match(source, /command_off:\s*'double'/);
    assert.match(source, /command_toggle:\s*'long'/);
    assert.match(source, /commandoff:\s*'double'/);
    assert.match(source, /commandtoggle:\s*'long'/);
    assert.match(source, /hold:\s*'long'/);
    assert.match(source, /triple:\s*'multi'/);
    assert.match(source, /release:\s*'release'/);
    assert.match(source, /const normalized = this\._normalizeButtonPressType\(pressType, count\)/);
  });

  it('decodes external button action vocabularies without losing the 0-indexed Tuya map', function() {
    assert.strictEqual(resolvePressType(0), 'single');
    assert.strictEqual(resolvePressType(1), 'double');
    assert.strictEqual(resolvePressType(2), 'long');
    assert.strictEqual(resolvePressType('button_4_double'), 'double');
    assert.strictEqual(resolvePressType('commandToggle'), 'long');
    assert.strictEqual(resolvePressType('brightness_stop'), 'release');
    assert.deepStrictEqual(resolveAction('4_triple'), { button: 4, pressType: 'multi' });
  });

  it('routes virtual, multi, triple, and release cards through safe fallbacks', function() {
    const source = read('lib/devices/ButtonDevice.js');

    assert.match(source, /(_tryCard|tryOnce)\('virtual_button_pressed'/);
    assert.match(source, /_button_\$\{gangCount\}gang_button_multi_press/);
    // WHY(P2461 f961963bbe): app-level cards go through the tryOnce de-dupe wrapper.
    assert.match(source, /(_tryCard|tryOnce)\('button_triple_clicked'/);
    assert.match(source, /(_tryCard|tryOnce)\('button_release'/);
  });

  it('keeps SmartGestureEngine on the Homey timer and ButtonDevice router', function() {
    const source = read('lib/zigbee/SmartGestureEngine.js');

    assert.doesNotMatch(source, /this\.homey\.setTimeout/);
    assert.match(source, /this\.device\.homey\.setTimeout/);
    assert.match(source, /this\.device\.homey\.clearTimeout/);
    assert.match(source, /this\.device\.triggerButtonPress/);
    assert.match(source, /this\._triggerFlow\(type, 1\)/);
    assert.match(source, /single:\s*'button_pressed'/);
    assert.match(source, /release:\s*'button_release'/);
  });

  it('keeps multi-endpoint button command capture broad across SDK event styles', function() {
    const source = read('lib/zigbee/MultiEndpointCommandListener.js');
    const base = read('lib/devices/BaseUnifiedDevice.js');

    assert.match(source, /CLUSTER_ALIASES/);
    assert.match(source, /genOnOff/);
    assert.match(source, /commandOn/);
    assert.match(source, /recallScene/);
    assert.match(source, /stepWithOnOff/);
    assert.match(source, /attr\.presentValue/);
    assert.match(source, /_emitCommand/);
    assert.match(source, /this\.cleanup\(\{ silent: true \}\)/);
    assert.match(source, /epId === 'getDeviceEndpoint'/);
    assert.match(source, /typeof cluster\?\.removeListener === 'function'/);
    assert.match(source, /normalizeOnOffCommand\(name\)/);
    const endpointCap = read('lib/utils/endpointCapability.js');
    assert.match(endpointCap, /Never use includes\('on'\)/);
    assert.match(endpointCap, /timedoff.*return 'on'/s);
    assert.match(endpointCap, /commandoff.*return 'off'/s);
    assert.match(base, /multistateInput/);
    assert.match(base, /resolvePressType\(sceneId, 'CMD-scene'\)/);
    assert.match(base, /resolvePressType\(value, 'CMD-multistate'\)/);
    assert.match(base, /try \{\s+const flowTrigger = this\.homey\?\.flow\?\.getDeviceTriggerCard/);
    assert.match(base, /rawLower\.includes\('on'\)[\s\S]*rawLower\.includes\('off'\)/);
  });

  it('keeps wall-switch button filters away from missing super trigger handlers', function() {
    const expectedGangCounts = {
      wall_switch_2gang_1way: 2,
      wall_switch_3gang_1way: 3,
      wall_switch_4gang_1way: 4,
    };

    for (const [driverId, gangCount] of Object.entries(expectedGangCounts)) {
      const source = read(`drivers/${driverId}/device.js`);

      assert.doesNotMatch(source, /super\.triggerButtonPress/);
      assert.match(source, new RegExp(`get gangCount\\(\\) \\{ return ${gangCount}; \\}`));
      assert.match(source, /if \(subDeviceId\) \{ return \['onoff'\]; \}/);
      // WHY(P2455 68de05268b): wired 2/3-gang relays dropped button.N tiles — the getter may return
      // super.switchCapabilities as-is or an explicit onoff.gangN list; 4-gang still spreads super.
      assert.match(source, /\.\.\.super\.switchCapabilities|return super\.switchCapabilities;|return \['onoff', 'onoff\.gang2'\];/);
      const hasButtonTiles = /Array\.from\(\{ length: this\.gangCount \}/.test(source);
      if (hasButtonTiles) {
        assert.match(source, /button\.\$\{index \+ 1\}/);
        assert.match(source, /this\._registerButtonCapabilityListeners\(\)/);
      } else {
        // P2455: no button.N tiles on wired relays — and no button tiles leak into the getter
        assert.doesNotMatch(source, /button\.\$\{index \+ 1\}/);
      }

      const driverSource = read('drivers/' + driverId + '/driver.js');
      assert.match(driverSource, /BaseZigBeeDriver/);
      assert.match(driverSource, /extends BaseZigBeeDriver/);
      if (/Primary onoff \+ onoff\.gang2 \(P2455\)/.test(source)) {
        // P2455 (68de05268b): primary is a wired 2-relay (onoff.gang2); only legacy sub-devices route presses.
        assert.match(source, /if \(!this\._isSubDevice\) \{\s*return; \/\/ primary: ignore button-tile path/);
        assert.match(source, /if \(this\._gangNumber !== undefined && button !== this\._gangNumber\)/);
        assert.match(source, /_triggerPhysicalFlow\(button, type, \{ \.\.\.tokens, _internalTrigger: true \}\)/);
        continue;
      }
      assert.match(source, /this\._isSubDevice = Boolean\(subDeviceId\)/);
      // v10.3.0 (B10): gang filter now also applies to the primary device
      // when sibling sub-devices are paired (was: sub-devices only).
      assert.match(source, /if \(this\._gangNumber !== undefined && button !== this\._gangNumber/);
      assert.match(source, /this\._isSubDevice \|\| this\._hasPairedSubDevices\(\)/);
      assert.match(source, /const targetGang = this\._isSubDevice \? this\._gangNumber : gang/);
      assert.match(source, /_triggerPhysicalFlow\(button, type, \{ \.\.\.tokens, _internalTrigger: true \}\)/);
    }
  });

  it('registers button.N virtual listeners for mixed switch/button devices', function() {
    const source = read('lib/mixins/VirtualButtonMixin.js');

    assert.match(source, /const hasDedicatedButtonCapabilityRouter = typeof this\._registerButtonCapabilityListeners === 'function'/);
    assert.doesNotMatch(source, /const hasButtonDevice = typeof this\.triggerButtonPress === 'function'/);
    assert.match(source, /this\.registerCapabilityListener\(cap, async \(\) =>/);
    assert.match(source, /await this\.triggerButtonPress\(i, 'single', 1, \{ source: 'virtual' \}\)/);
    assert.match(source, /await this\._triggerPhysicalFlow\?\.\(i, 'single', \{ source: 'virtual', _internalTrigger: true \}\)/);
  });

  it('UnifiedSwitchBase button.N UI applies virtual/physical dedup gate', function() {
    const source = read('lib/devices/UnifiedSwitchBase.js');
    assert.match(source, /lastPhysical = this\._virtualPhysicalDedup\.lastPhysicalPress\[gang\]/);
    assert.match(source, /Skipping virtual press \(physical/);
    assert.match(source, /this\._virtualPhysicalDedup\.lastVirtualPress\[gang\] = now/);
  });

  it('routes mixed switch button UI and flow actions through real gang commands', async function() {
    const switchBase = read('lib/devices/UnifiedSwitchBase.js');
    const flowHelper = read('lib/drivers/FlowGangControl.js');
    const baseDriver = read('lib/drivers/BaseZigBeeDriver.js');
    const drivers = [
      'drivers/switch_2gang/driver.js',
      'drivers/switch_3gang/driver.js',
      'drivers/switch_4gang/driver.js',
      'drivers/wall_switch_2gang_1way/driver.js',
      'drivers/wall_switch_3gang_1way/driver.js',
      'drivers/wall_switch_4gang_1way/driver.js',
    ];

    assert.match(switchBase, /_registerButtonCapabilityListeners\(\)/);
    assert.match(switchBase, /this\.registerCapabilityListener\(capability, async \(\) =>/);
    assert.match(switchBase, /this\._triggerPhysicalFlow\(gang, 'single', \{ source: 'virtual', _internalTrigger: true \}\)/);
    assert.match(switchBase, /await setGangOnOff\(this, gang, 'toggle'\)/);
    assert.match(switchBase, /throw cascadeErr/);
    assert.match(switchBase, /writeCapabilityWithFallbacks/);
    assert.match(flowHelper, /device\._setGangOnOff\(gang, nextValue\)/);
    assert.match(flowHelper, /isMissingCapabilityListenerError/);
    assert.match(baseDriver, /'wall_switch_2gang'/);
    assert.match(baseDriver, /'wall_switch_3gang'/);
    assert.match(baseDriver, /'wall_switch_4gang'/);

    for (const driver of drivers) {
      const source = read(driver);
      assert.match(source, /FlowGangControl/);
      assert.doesNotMatch(source, /\['setCapabilityValue'\]\(cap/);
    }

    const { setGangOnOff, setAllGangsOnOff } = require('../lib/drivers/FlowGangControl');
    const commands = [];
    const values = { onoff: false, 'onoff.gang2': true };
    const fakeDevice = {
      hasCapability: cap => Object.prototype.hasOwnProperty.call(values, cap),
      getCapabilityValue: cap => values[cap],
      _setGangOnOff: async (gang, value) => {
        commands.push([gang, value]);
      },
      setCapabilityValue: async (cap, value) => {
        values[cap] = value;
      },
    };

    await setGangOnOff(fakeDevice, 2, 'toggle');
    assert.deepStrictEqual(commands, [[2, false]]);
    assert.strictEqual(values['onoff.gang2'], false);

    const fallbackValues = { onoff: false };
    const missingListenerDevice = {
      hasCapability: cap => Object.prototype.hasOwnProperty.call(fallbackValues, cap),
      getCapabilityValue: cap => fallbackValues[cap],
      triggerCapabilityListener: async () => { throw new Error('Missing Capability Listener: onoff'); },
      setCapabilityValue: async (cap, value) => { fallbackValues[cap] = value; },
    };
    await setGangOnOff(missingListenerDevice, 1, true);
    assert.strictEqual(fallbackValues.onoff, true);

    const offlineDevice = {
      triggerCapabilityListener: async () => { throw new Error('Zigbee timeout'); },
    };
    await assert.rejects(() => setGangOnOff(offlineDevice, 1, true), /Zigbee timeout/);

    await setAllGangsOnOff(fakeDevice, 2, true);
    assert.deepStrictEqual(commands.slice(-2), [[1, true], [2, true]]);
    assert.strictEqual(values.onoff, true);
    assert.strictEqual(values['onoff.gang2'], true);
  });
});

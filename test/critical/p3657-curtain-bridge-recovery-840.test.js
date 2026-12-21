'use strict';

// P3657 (GH #840): Curtain motor Bridge restart recovery + health probe cancel + wakeup EP fallback.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const { describe, it } = (function pickRunner() {
  if (typeof global.describe === 'function' && typeof global.it === 'function') {
    return { describe: global.describe, it: global.it };
  }
  return require('node:test');
})();

describe('P3657: curtain_motor Bridge restart recovery (#840)', () => {
  const cmSrc = fs.readFileSync(path.join(ROOT, 'drivers/curtain_motor/device.js'), 'utf8');
  const baseSrc = fs.readFileSync(path.join(ROOT, 'lib/devices/UnifiedCoverBase.js'), 'utf8');

  it('defines onEndDeviceAnnounce and onUninit on curtain_motor/device.js', () => {
    assert.ok(cmSrc.includes('async onEndDeviceAnnounce()'), 'curtain_motor missing onEndDeviceAnnounce');
    assert.ok(cmSrc.includes('async onUninit()'), 'curtain_motor missing onUninit');
    assert.ok(cmSrc.includes('this._healthInterval = null'), 'curtain_motor onDeleted/onUninit should null _healthInterval');
  });

  it('cancels health probe on every comm success in UnifiedCoverBase', () => {
    assert.ok(baseSrc.includes('_noteCoverCommSuccess()'), 'UnifiedCoverBase missing _noteCoverCommSuccess');
    const idx = baseSrc.indexOf('_noteCoverCommSuccess()');
    const snippet = baseSrc.slice(idx, idx + 400);
    assert.ok(snippet.includes('_cancelHealthProbe'), '_noteCoverCommSuccess must always call _cancelHealthProbe');
  });

  it('falls back to first endpoint exposing clusters.basic in _wakeUpDevice', () => {
    const idx = baseSrc.indexOf('async _wakeUpDevice');
    assert.ok(idx !== -1, 'UnifiedCoverBase missing async _wakeUpDevice');
    const snippet = baseSrc.slice(idx, idx + 1200);
    assert.ok(snippet.includes('clusters?.basic') || snippet.includes('clusters.basic'), '_wakeUpDevice should look up clusters.basic fallback');
  });
});

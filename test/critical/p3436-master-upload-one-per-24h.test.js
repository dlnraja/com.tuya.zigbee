'use strict';
// P3436: owner rule 2026-11-29 - at most ONE successful master Athom upload per 24 h, whatever started it
// (push, publish-self-heal, manual dispatch, an IDE). The shared policy keeps its 6 / 24 h default (P3091,
// byte-identical on the three branches); the master gate steps override it through the documented env knobs.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const P = require(path.join(ROOT, '.github/scripts/athom-publish-policy.js'));
const MASTER = 'com.dlnraja.tuya.zigbee';
const NOW = Date.parse('2026-11-29T19:30:00+01:00');
const ENV = { ATHOM_MAX_SUCCESS_PER_24H: '1', ATHOM_RELEASE_HELD_EXTRA_PER_24H: '0' };
const b = (id, state, hoursAgo) => ({ id, state, created: new Date(NOW - (hoursAgo * 3600000)).toISOString() });

function gateStepEnv(file, marker) {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8');
  const i = wf.indexOf(marker);
  assert.ok(i >= 0, `${file}: ${marker} not found`);
  return wf.slice(Math.max(0, i - 1500), i + 800);
}

describe('P3436 master upload: one per 24 h, any origin', () => {
  it('auto-publish-on-push gate step sets the 1 / 24 h override and no release_held extra', () => {
    const blk = gateStepEnv('auto-publish-on-push.yml', 'athom-publish-policy.js gate com.dlnraja.tuya.zigbee');
    assert.match(blk, /ATHOM_MAX_SUCCESS_PER_24H:\s*'1'/);
    assert.match(blk, /ATHOM_RELEASE_HELD_EXTRA_PER_24H:\s*'0'/);
  });
  it('auto-fix-and-publish master gate step sets the same override', () => {
    const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/auto-fix-and-publish.yml'), 'utf8');
    const m = wf.match(/- name: P3036 publish gate\n\s+id: gate\n\s+uses: \.\/\.github\/actions\/athom-publish-gate\n([\s\S]*?)app_id: com\.dlnraja\.tuya\.zigbee/);
    assert.ok(m, 'master gate step not found');
    assert.match(m[1], /ATHOM_MAX_SUCCESS_PER_24H:\s*'1'/);
    assert.match(m[1], /ATHOM_RELEASE_HELD_EXTRA_PER_24H:\s*'0'/);
  });
  it('one upload in the last 24 h (any origin) holds push and manual runs; deferred to the next slot', () => {
    for (const eventName of ['push', 'workflow_dispatch']) {
      const d = P.slotDecision({ appId: MASTER, builds: [b(3727, 'test', 2.5)], eventName, now: NOW, env: ENV });
      assert.strictEqual(d.go, false, eventName);
      assert.strictEqual(d.deferred, true);
      assert.match(d.reason, /1 successful upload\(s\) in 24 h >= 1/);
    }
    // an upload known only from the outcomes ledger counts too
    const fromLedger = P.slotDecision({ appId: MASTER, builds: [], outcomes: [{ app: MASTER, build: 3725, state: 'test', at: new Date(NOW - (20 * 3600000)).toISOString() }], eventName: 'push', now: NOW, env: ENV });
    assert.strictEqual(fromLedger.go, false);
  });
  it('release_held does not add a second slot and the slot frees after 24 h', () => {
    const held = P.slotDecision({ appId: MASTER, builds: [b(3727, 'test', 3)], eventName: 'workflow_dispatch', now: NOW, env: { ...ENV, PUBLISH_HOLD_RELEASE: 'x' } });
    assert.strictEqual(held.go, false);
    const free = P.slotDecision({ appId: MASTER, builds: [b(3727, 'test', 24.2)], eventName: 'push', now: NOW, env: ENV });
    assert.strictEqual(free.go, true);
  });
});

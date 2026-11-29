'use strict';
// P3437 (user t1068u, 2026-11-29): revert the P3436 master 1 / 24 h workflow override.
// Justification: explicit owner decision 29/11/2026 to restore the shared P3091 quota
// (6 successful master uploads / 24 h, 30 min spacing, 1 release_held extra). The
// useful P3436 counting stays: successful uploads from the Athom build list AND the
// outcomes ledger, whatever started them (push, publish-self-heal, manual dispatch, an IDE).
// The shared policy file stays byte-identical on the three branches; master gate steps
// no longer override ATHOM_MAX_SUCCESS_PER_24H / ATHOM_RELEASE_HELD_EXTRA_PER_24H.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const P = require(path.join(ROOT, '.github/scripts/athom-publish-policy.js'));
const MASTER = 'com.dlnraja.tuya.zigbee';
const NOW = Date.parse('2026-11-29T19:30:00+01:00');
const b = (id, state, hoursAgo) => ({ id, state, created: new Date(NOW - (hoursAgo * 3600000)).toISOString() });

function gateStepEnv(file, marker) {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8');
  const i = wf.indexOf(marker);
  assert.ok(i >= 0, `${file}: ${marker} not found`);
  return wf.slice(Math.max(0, i - 1500), i + 800);
}

describe('P3437 master upload: restore 6 / 24 h workflow quota (t1068u 29/11/2026)', () => {
  it('shared policy default for master is 6 / 24 h, 30 min spacing, 1 release_held extra', () => {
    const p = P.appPolicy(MASTER, {});
    assert.strictEqual(p.maxSuccessPer24h, 6);
    assert.strictEqual(p.minIntervalMin, 30);
    assert.strictEqual(p.releaseHeldExtraPer24h, 1);
  });
  it('auto-publish-on-push gate step does not override the 6 / 24 h quota', () => {
    const blk = gateStepEnv('auto-publish-on-push.yml', 'athom-publish-policy.js gate com.dlnraja.tuya.zigbee');
    assert.doesNotMatch(blk, /ATHOM_MAX_SUCCESS_PER_24H:\s*'1'/);
    assert.doesNotMatch(blk, /ATHOM_RELEASE_HELD_EXTRA_PER_24H:\s*'0'/);
  });
  it('auto-fix-and-publish master gate step does not override the 6 / 24 h quota', () => {
    const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/auto-fix-and-publish.yml'), 'utf8');
    const m = wf.match(/- name: P3036 publish gate\n\s+id: gate\n\s+uses: \.\/\.github\/actions\/athom-publish-gate\n([\s\S]*?)app_id: com\.dlnraja\.tuya\.zigbee/);
    assert.ok(m, 'master gate step not found');
    assert.doesNotMatch(m[1], /ATHOM_MAX_SUCCESS_PER_24H:\s*'1'/);
    assert.doesNotMatch(m[1], /ATHOM_RELEASE_HELD_EXTRA_PER_24H:\s*'0'/);
  });
  it('one upload in the last 24 h (any origin, including the outcomes ledger) still leaves the slot free', () => {
    for (const eventName of ['push', 'workflow_dispatch']) {
      const d = P.slotDecision({ appId: MASTER, builds: [b(3727, 'test', 2.5)], eventName, now: NOW, env: {} });
      assert.strictEqual(d.go, true, eventName);
      assert.match(d.reason, /1\/6 ok in 24 h/);
    }
    const fromLedger = P.slotDecision({
      appId: MASTER,
      builds: [],
      outcomes: [{ app: MASTER, build: 3725, state: 'test', at: new Date(NOW - (20 * 3600000)).toISOString() }],
      eventName: 'push',
      now: NOW,
      env: {},
    });
    assert.strictEqual(fromLedger.go, true);
    assert.match(fromLedger.reason, /1\/6 ok in 24 h/);
  });
  it('six successful uploads in 24 h hold the next one; a seventh is allowed with release_held; the slot frees after 24 h', () => {
    const six = [0.5, 1, 2, 3, 4, 5].map((h, i) => b(3700 + i, 'test', h));
    const heldCap = P.slotDecision({ appId: MASTER, builds: six, eventName: 'push', now: NOW, env: {} });
    assert.strictEqual(heldCap.go, false);
    assert.strictEqual(heldCap.deferred, true);
    assert.match(heldCap.reason, /6 successful upload\(s\) in 24 h >= 6/);
    const extra = P.slotDecision({ appId: MASTER, builds: six, eventName: 'workflow_dispatch', now: NOW, env: { PUBLISH_HOLD_RELEASE: 'x' } });
    assert.strictEqual(extra.go, true, 'release_held still adds one extra slot under the restored quota');
    const free = P.slotDecision({ appId: MASTER, builds: [b(3727, 'test', 24.2)], eventName: 'push', now: NOW, env: {} });
    assert.strictEqual(free.go, true);
  });
});

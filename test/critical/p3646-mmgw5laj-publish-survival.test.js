'use strict';
// WHY(P3646 / forum #2338 @Seba, Homey Pro mini): P3637 added _TZ3000_mmgw5laj / TS0042
// to source drivers/button_wireless_2/driver.compose.json + app.json (index 340/342),
// but without a sacred-keep pin, scripts/prepare-publish.js compaction dropped it from
// the Athom-published v9.0.1722/v9.0.1723 builds (same root cause as P3511 GH#686).
// Sources: sprut/Hub#3158 interview (EP1 [0,1,6,57344], EP2 [1,6]) + Z2M TS0042.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const gate = require(path.join(ROOT, 'tools/ci/reported-couples-publish-survival.js'));

describe('P3646 _TZ3000_mmgw5laj TS0042 survives publish compaction (forum #2338)', function () {
  this.timeout(120000);

  it('is pinned in publish-sacred-keep-couples.json and reported-couples.json', () => {
    const pins = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json'), 'utf8'),
    ).couples;
    const reported = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'data/leads/reported-couples.json'), 'utf8'),
    ).couples;
    assert.ok(
      pins.some((c) => c.mfr === '_TZ3000_mmgw5laj' && c.pid === 'TS0042' && c.driverId === 'button_wireless_2'),
      '_TZ3000_mmgw5laj|TS0042 must be pinned on button_wireless_2 in publish-sacred-keep-couples.json',
    );
    assert.ok(
      reported.some((c) => c.mfr === '_TZ3000_mmgw5laj' && c.pid === 'TS0042'),
      '_TZ3000_mmgw5laj|TS0042 must be in data/leads/reported-couples.json',
    );
  });

  it('survives simulated publish compaction via reported-couples-publish-survival gate', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const r = gate.check({
      root: ROOT,
      manifest,
      reported: [{ mfr: '_TZ3000_mmgw5laj', pid: 'TS0042', source: 'forum #2338' }],
    });
    assert.deepStrictEqual(r.dropped, [], '_TZ3000_mmgw5laj|TS0042 must not be dropped by publish compaction');
    assert.deepStrictEqual(r.suspect, [], '_TZ3000_mmgw5laj|TS0042 must match exact case in published payload');
  });
});

'use strict';
// P3584: every Athom-confirmed Test build lands in the outcomes ledger (9.0.1678-1697 were missing).
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rec = require('../../.github/scripts/record-publish-outcome');

const ROOT = path.join(__dirname, '..', '..');
const status = [
  JSON.stringify({ id: 3775, version: '9.0.1698', state: 'test', at: '2026-12-13T19:00:00Z' }),
  JSON.stringify({ id: 3774, version: '9.0.1697', state: 'superseded' }),
  'build-status error: noise',
].join('\n');

function tmpRoot(ledger) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3584-'));
  fs.mkdirSync(path.join(dir, 'docs', 'knowledge'), { recursive: true });
  fs.writeFileSync(path.join(dir, rec.LEDGER), ledger);
  return dir;
}

describe('P3584 publish outcome ledger', () => {
  it('appends one row for the confirmed Test build, idempotent on app_id + version', () => {
    const dir = tmpRoot('{"app":"master","app_id":"com.dlnraja.tuya.zigbee","version":"9.0.1697","build":3774}');
    const env = { GITHUB_RUN_ID: '1', GITHUB_SHA: 'abcdef0123456789' };
    const r1 = rec.record({ root: dir, branch: 'master', appId: 'com.dlnraja.tuya.zigbee', version: '9.0.1698', statusText: status, env, now: 'x' });
    assert.strictEqual(r1.appended, true);
    assert.deepStrictEqual([r1.row.app, r1.row.build, r1.row.state, r1.row.run, r1.row.source_sha], ['master', 3775, 'test', '1', 'abcdef0123']);
    const r2 = rec.record({ root: dir, branch: 'master', appId: 'com.dlnraja.tuya.zigbee', version: '9.0.1698', statusText: status, env, now: 'x' });
    assert.strictEqual(r2.appended, false);
    const lines = fs.readFileSync(path.join(dir, rec.LEDGER), 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 2);
    lines.forEach((l) => JSON.parse(l));
  });
  it('never records a version Athom has not confirmed in Test', () => {
    const dir = tmpRoot('');
    const r = rec.record({ root: dir, branch: 'stable-v5', appId: 'x', version: '9.0.1697', statusText: status, env: {}, now: 'x' });
    assert.strictEqual(r.appended, false);
  });
  it('version-writeback.sh feeds the recorder and commits the ledger', () => {
    const sh = fs.readFileSync(path.join(ROOT, '.github', 'scripts', 'version-writeback.sh'), 'utf8');
    assert.ok(/record-publish-outcome\.js/.test(sh));
    assert.ok(/athom-publish-outcomes\.jsonl/.test(sh));
  });
  it('master ledger has every 9.0.1678-1697 row exactly once (1687 had no Athom build)', () => {
    const rows = fs.readFileSync(path.join(ROOT, rec.LEDGER), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
      .filter((r) => r.app_id === 'com.dlnraja.tuya.zigbee');
    for (let n = 1678; n <= 1697; n++) {
      const hits = rows.filter((r) => r.version === '9.0.' + n);
      assert.strictEqual(hits.length, 1, '9.0.' + n);
      if (n === 1687) { assert.strictEqual(hits[0].build, null); } else { assert.strictEqual(hits[0].state, 'test'); }
    }
  });
});

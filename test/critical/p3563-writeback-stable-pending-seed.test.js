'use strict';
/**
 * P3563: the Test write-back (version-writeback.sh) must keep the stable P3057-3 contract: after writing V it
 * seeds a pending entry for V+1 (and replaces a pending seed sitting on V). Without it Node 22 went red after
 * every stable write-back (5.12.614, 5.12.616) and the P3036 gate skipped the stable publish of P3561/P3562.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const sh = fs.readFileSync(path.join(ROOT, '.github', 'scripts', 'version-writeback.sh'), 'utf8');
const sb = require(path.join(ROOT, '.github', 'scripts', 'stable-version-bump.js'));

function writebackScript() {
  const m = sh.match(/V="\$V" node -e '([\s\S]*?)'\n/);
  assert.ok(m, 'write-back node snippet not found');
  return m[1];
}

function run(appId, changelog, V) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'p3563-'));
  fs.mkdirSync(path.join(d, '.github', 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(d, 'scripts', 'automation'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, '.github', 'scripts', 'stable-version-bump.js'), path.join(d, '.github', 'scripts', 'stable-version-bump.js'));
  fs.copyFileSync(path.join(ROOT, 'scripts', 'automation', 'changelog-entry.js'), path.join(d, 'scripts', 'automation', 'changelog-entry.js'));
  fs.writeFileSync(path.join(d, 'app.json'), JSON.stringify({ id: appId, version: '5.12.616' }, null, 2) + '\n');
  fs.writeFileSync(path.join(d, '.homeychangelog.json'), JSON.stringify(changelog, null, 2) + '\n');
  const r = spawnSync(process.execPath, ['-e', writebackScript()], { cwd: d, encoding: 'utf8', env: { ...process.env, V } });
  assert.equal(r.status, 0, r.stderr);
  return { app: JSON.parse(fs.readFileSync(path.join(d, 'app.json'), 'utf8')), cl: JSON.parse(fs.readFileSync(path.join(d, '.homeychangelog.json'), 'utf8')) };
}

test('stable write-back seeds the next patch with the pending seed', () => {
  const { app, cl } = run('com.dlnraja.tuya.zigbee.stable', { '5.12.616': { en: 'Fixed: x.', fr: 'Corrige : x.' } }, '5.12.617');
  assert.equal(app.version, '5.12.617');
  assert.ok(String(cl['5.12.617'].en || '').trim(), 'written version has an entry');
  assert.ok(!sb.isPendingSeed(cl['5.12.617']), 'written version is not the pending seed');
  assert.deepEqual(cl['5.12.618'], sb.PENDING_SEED);
  assert.ok(Object.keys(cl).indexOf('5.12.618') < Object.keys(cl).indexOf('5.12.617'), 'newest first');
});

test('a pending seed on the written version is replaced by a real note', () => {
  const { cl } = run('com.dlnraja.tuya.zigbee.stable', { '5.12.617': { ...sb.PENDING_SEED }, '5.12.616': { en: 'Fixed: x.', fr: 'Corrige : x.' } }, '5.12.617');
  assert.ok(!sb.isPendingSeed(cl['5.12.617']), 'pending seed must not be published as the real note');
  assert.deepEqual(cl['5.12.618'], sb.PENDING_SEED);
});

test('non-stable apps get no pending seed (master / bastien keep their own rules)', () => {
  const { cl } = run('com.dlnraja.tuya.zigbee', { '5.12.616': { en: 'Fixed: x.', fr: 'Corrige : x.' } }, '5.12.617');
  assert.equal(cl['5.12.618'], undefined);
});

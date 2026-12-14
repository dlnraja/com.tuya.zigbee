'use strict';

/**
 * P3597: master Auto-Publish run 49161669275 (commit 6742016406) failed in the Publish step on the P3356
 * upload-archive ceiling: 32811008 tar bytes against a maximum of 32700000 (3422 of 3830 files). The lossless shrink
 * (scripts/maintenance/lossless-shrink-payload.cjs) had 66 never-referenced lib/ JS files (528586 payload bytes,
 * about 580 KB of tar) ready to drop, but it is fail-safe: ONE unreviewed dynamic require site
 * (lib/utils/PostRestartPressDedup.js, require(abs) with abs = path.join(__dirname, 'PressActionDedup.js')) disabled
 * the whole JS pruning ("dropped 0"). The site is now reviewed; this test pins:
 *  1. the review is still valid (the site resolves to exactly one literal sibling that stays shipped);
 *  2. no unreviewed dynamic require site exists in the shipped code (a new one would silently switch the pruning off);
 *  3. the estimated archive stays under ceiling minus a 300 KB margin (measured baseline minus what the pruning drops);
 *  4. the ceiling itself is never raised.
 * The staged tree is a conservative superset of the shipped payload (lib, driver code/views, settings, config, data
 * JSON): extra files can only add name mentions, which keep more files, never fewer.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after } = require('../_support/dual-runner');
const S = require('../../scripts/maintenance/lossless-shrink-payload.cjs');
const A = require('../../scripts/ci/upload-archive-ceiling.cjs');

const ROOT = path.join(__dirname, '..', '..');
// Measured with p3597/measure-archive.sh (build -> prepare-publish -> npm ci --omit=dev -> prune + shrink -> tar measure)
// on origin/master 764c858147 (shrink blocked): 3421 files, 32782336 tar bytes. CI run 49161669275 measured 32811008.
const BASELINE_TAR_BYTES = 32811008;
const MARGIN_BYTES = 300000;
const SITE = 'lib/utils/PostRestartPressDedup.js|abs';

function stage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3597-'));
  const keep = /\.(c|m)?js$|\.json$|\.html?$|\.txt$|\.md$/i;
  const copy = (rel, filter) => {
    const src = path.join(ROOT, rel);
    if (!fs.existsSync(src)) return;
    if (fs.statSync(src).isFile()) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.copyFileSync(src, path.join(dir, rel)); return; }
    fs.cpSync(src, path.join(dir, rel), {
      recursive: true,
      filter: (s) => {
        const b = path.basename(s);
        if (b === 'node_modules' || b === 'assets' || b === '.git') return false;
        return fs.statSync(s).isDirectory() || filter(s);
      },
    });
  };
  for (const f of ['app.js', 'api.js', 'app.json']) copy(f);
  copy('lib', (s) => keep.test(s));
  copy('drivers', (s) => keep.test(s));
  copy('settings', (s) => keep.test(s));
  copy('config', (s) => /\.json$/i.test(s));
  copy('data', (s) => /\.json$/i.test(s) && fs.statSync(s).size < 8 * 1048576);
  return dir;
}

const tarOf = (file) => A.headerBytes(file) + Math.ceil(fs.statSync(file).size / 512) * 512;

describe('P3597 upload archive headroom (P3356 ceiling) - lossless pruning stays enabled', () => {
  let dir, scan;
  // staging + whole-tree scan takes 10-30 s on a loaded runner: mocha's default 20 s hook timeout is not a verdict here
  // (precedent p2252: this.timeout through the dual runner, a no-op under node --test)
  before(function () { if (this && typeof this.timeout === 'function') { this.timeout(180000); } dir = stage(); scan = S.scanUnreferenced(dir); });
  after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { /* tmp */ } });

  it('the PostRestartPressDedup dynamic require site is reviewed and still resolves to one literal sibling', () => {
    assert.ok(S.REVIEWED_DYNAMIC.has(SITE), SITE);
    const src = fs.readFileSync(path.join(ROOT, 'lib/utils/PostRestartPressDedup.js'), 'utf8');
    assert.ok(/const abs = path\.join\(__dirname, 'PressActionDedup\.js'\);/.test(src), 'abs must stay a literal sibling path');
    assert.ok(/require\(abs\)/.test(src));
    assert.strictEqual((src.match(/require\(abs\)/g) || []).length, 1);
    assert.ok(fs.existsSync(path.join(ROOT, 'lib/utils/PressActionDedup.js')), 'the sibling must ship');
  });

  it('the ZclFrameTrace debug-lib site is reviewed and only resolves the bare "debug" package (node_modules, never pruned)', () => {
    const site = "lib/diagnostics/ZclFrameTrace.js|require.resolve('debug', { paths: [base] }";
    assert.ok(S.REVIEWED_DYNAMIC.has(site), site);
    const src = fs.readFileSync(path.join(ROOT, 'lib/diagnostics/ZclFrameTrace.js'), 'utf8');
    assert.strictEqual((src.match(/require\(require\.resolve\('debug', \{ paths: \[base\] \}\)\)/g) || []).length, 1, 'one literal debug site');
    assert.ok(/const base = path\.dirname\(require\.resolve\('zigbee-clusters'\)\);/.test(src), 'base stays the zigbee-clusters package dir');
    assert.ok(!scan.drop.some((f) => /ZclFrameTrace\.js$/.test(f)), 'ZclFrameTrace itself ships');
  });

  it('no unreviewed dynamic require site is left (one of them disables ALL unreferenced-JS pruning)', () => {
    assert.deepStrictEqual(scan.unreviewed, []);
  });

  it('the pruning has real headroom to give: dozens of unreferenced lib files, and the dynamic target is never among them', () => {
    const dropped = scan.drop.map(scan.rel);
    assert.ok(dropped.length >= 50, 'only ' + dropped.length + ' droppable lib files');
    for (const keep of ['lib/utils/PressActionDedup.js', 'lib/utils/PostRestartPressDedup.js', 'lib/tuya/TuyaTimeSyncFormats.js', 'lib/devices/ButtonDevice.js']) {
      assert.ok(!dropped.includes(keep), keep + ' must stay');
    }
    assert.ok(!dropped.some((f) => /^lib\/clusters\//.test(f)), 'lib/clusters is never pruned');
  });

  it('estimated archive <= ceiling minus 300 KB once the (reviewed) pruning is applied', () => {
    const pol = A.policy();
    const saved = scan.unreviewed.length ? 0 : scan.drop.reduce((n, f) => n + tarOf(f), 0);
    const estimate = BASELINE_TAR_BYTES - saved;
    assert.ok(estimate <= pol.maxTarBytes - MARGIN_BYTES, 'estimate ' + estimate + ' B vs ceiling ' + pol.maxTarBytes + ' minus ' + MARGIN_BYTES + ' (saved ' + saved + ' B)');
  });

  it('the ceiling is never raised (P3356 history rule) and the app-only ceiling stays too', () => {
    const pol = A.policy();
    assert.ok(pol.maxTarBytes <= 32700000, 'maxTarBytes raised to ' + pol.maxTarBytes);
    assert.ok(pol.maxFiles <= 3830);
    assert.ok(pol.appOnly.maxTarBytes <= 31400000);
    assert.ok(pol.appOnly.maxFiles <= 3390);
  });
});

describe('P3597 scanner semantics on the reviewed dynamic require pattern', () => {
  it('a require(abs) of a literal sibling keeps that sibling and still lets an orphan go', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'p3597f-'));
    const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), s); };
    put('app.json', '{"id":"x"}');
    put('app.js', "require('./lib/utils/PostRestartPressDedup'); module.exports = 1;");
    put('lib/utils/PostRestartPressDedup.js', "function f(){ const path = require('path'); const abs = path.join(__dirname, 'PressActionDedup.js'); return require(abs); }\nmodule.exports = { f };");
    put('lib/utils/PressActionDedup.js', 'module.exports = {};');
    put('lib/utils/OrphanNeverUsedHelper.js', 'module.exports = {};');
    const s = S.scanUnreferenced(d);
    fs.rmSync(d, { recursive: true, force: true });
    assert.deepStrictEqual(s.unreviewed, [], 'review must cover the require(abs) site');
    assert.deepStrictEqual(s.drop.map(s.rel), ['lib/utils/OrphanNeverUsedHelper.js']);
  });
});

'use strict';
// P3717: the doc-coverage workflow fails on refs/heads/master when any area has missing items,
// and stays report-only on every other branch.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'kb', 'doc-coverage.js');

function fixture(documented) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p3717-'));
  const w = (p, s) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), s); };
  w('lib/Known.js', '');
  w('docs/knowledge/KB/INDEX.md', '- [A](A.md)');
  w('docs/knowledge/KB/A.md', documented ? 'Known' : 'nothing');
  return root;
}
const run = (root, args) => spawnSync(process.execPath, [SCRIPT, `--root=${root}`, ...args], { encoding: 'utf8' });

test('P3717 --strict exits 1 when an area has missing items and 0 when complete', () => {
  const gap = run(fixture(false), ['--strict', '--stdout']);
  assert.strictEqual(gap.status, 1);
  const full = run(fixture(true), ['--strict', '--stdout']);
  assert.strictEqual(full.status, 0);
  const report = run(fixture(false), ['--stdout']);
  assert.strictEqual(report.status, 0);
});

test('P3717 doc-coverage workflow runs the strict gate on master only', () => {
  const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'doc-coverage.yml'), 'utf8');
  const m = yml.match(/- name: Doc coverage gate \(master only, P3717\)\n\s+if: ([^\n]+)\n\s+run: ([^\n]+)/);
  assert.ok(m, 'master gate step missing');
  assert.strictEqual(m[1].trim(), "github.ref == 'refs/heads/master'");
  assert.match(m[2], /doc-coverage\.js --strict/);
  assert.doesNotMatch(m[2], /\|\| true/);
  // the report step keeps swallowing failures for the other branches
  assert.match(yml, /node scripts\/kb\/doc-coverage\.js --check \|\| true/);
});

test('P3717 master tree has no undocumented item in any area', () => {
  const { inventory } = require(SCRIPT);
  const inv = inventory();
  for (const [area, r] of Object.entries(inv)) {
    assert.strictEqual(r.missing.length, 0, `${area}: ${r.missing.slice(0, 5).join(', ')}`);
  }
});

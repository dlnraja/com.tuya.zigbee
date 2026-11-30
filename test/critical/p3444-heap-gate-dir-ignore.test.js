'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;

const GATE = path.join(__dirname, '..', '..', 'tools', 'ci', 'homey-heap-json-gate.js');

function run(ignoreLine) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p3444-'));
  fs.mkdirSync(path.join(root, 'tools', 'ci'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data', 'leads'), { recursive: true });
  fs.copyFileSync(GATE, path.join(root, 'tools', 'ci', 'homey-heap-json-gate.js'));
  fs.writeFileSync(path.join(root, 'data', 'leads', 'big.json'), `"${'x'.repeat(2.1 * 1024 * 1024)}"`);
  fs.writeFileSync(path.join(root, '.homeyignore'), `${ignoreLine}\n`);
  const r = spawnSync(process.execPath, [path.join(root, 'tools', 'ci', 'homey-heap-json-gate.js')], { encoding: 'utf8' });
  fs.rmSync(root, { recursive: true, force: true });
  return r.status;
}

describe('P3444 heap JSON gate honours .homeyignore directory patterns', () => {
  it('trailing-slash directory pattern ignores a big data json', () => {
    assert.strictEqual(run('data/leads/'), 0);
  });
  it('plain directory pattern still ignores', () => {
    assert.strictEqual(run('data/leads'), 0);
  });
  it('a big data json that is not ignored still fails', () => {
    assert.strictEqual(run('data/other/'), 1);
  });
});

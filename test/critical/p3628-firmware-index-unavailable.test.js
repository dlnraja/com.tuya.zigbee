'use strict';

/**
 * P3628 — build-firmware-updates.js must tolerate an unavailable primary OTA index
 * (R9: network/SSL failures fetching external indexes must not redden CI).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'tools', 'ci', 'build-firmware-updates.js');

describe('P3628 build-firmware-updates unavailable primary index', function () {
  this.timeout?.(15000);

  it('exits 0 with empty dry-run report when primary OTA index fails to fetch', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3628-'));
    const preload = path.join(tmpDir, 'mock-https-fail.js');
    fs.writeFileSync(
      preload,
      [
        "'use strict';",
        "const { EventEmitter } = require('events');",
        "const https = require('https');",
        'https.get = function () {',
        '  const req = new EventEmitter();',
        '  req.setTimeout = function () { return req; };',
        '  req.destroy = function () { return req; };',
        "  process.nextTick(() => req.emit('error', new Error('ECONNRESET')));",
        '  return req;',
        '};',
        '',
      ].join('\n'),
    );

    try {
      const r = spawnSync(process.execPath, ['-r', preload, SCRIPT], {
        cwd: ROOT,
        encoding: 'utf8',
      });
      assert.strictEqual(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stderr, /primary index unavailable, skipping:\s*ECONNRESET/);
      assert.match(r.stdout, /mode=DRY-RUN \| drivers: 0 \| skipped: 0/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

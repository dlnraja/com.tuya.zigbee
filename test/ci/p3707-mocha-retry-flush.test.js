'use strict';
/* eslint-env mocha */
// P3707: mocha-flaky-retry.js must not truncate >64KB stdout when exiting non-zero on CI pipes.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const RETRY = path.join(ROOT, 'tools', 'ci', 'mocha-flaky-retry.js');

describe('P3707 mocha-flaky-retry stdout flush', () => {
  it('uses process.exitCode instead of process.exit so large stdout drains before exit', () => {
    const src = fs.readFileSync(RETRY, 'utf8');
    assert.ok(!/process\.exit\(main\(/.test(src), 'must not call process.exit(main(...))');
    assert.match(src, /process\.exitCode\s*=\s*main\(/);
  });

  it('delivers >256KB of stdout intact on a non-zero exit code', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3707-'));
    try {
      const fx = path.join(dir, 'big.test.js');
      fs.writeFileSync(fx, [
        "'use strict';",
        "const assert = require('assert');",
        "describe('p3707 fixture', () => {",
        "  it('prints large output then fails 1', () => {",
        "    process.stdout.write('X'.repeat(262144) + '\\n');",
        "    assert.strictEqual(1, 2);",
        "  });",
        "  it('fails 2', () => { assert.strictEqual('a', 'b'); });",
        "});",
      ].join('\n'));
      const r = spawnSync(process.execPath, [RETRY, '--timeout=10000', fx], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 22,
      });
      assert.strictEqual(r.status, 2);
      assert.ok((r.stdout || '').includes('2 failing'), 'expected full failure summary in stdout');
      assert.ok((r.stdout || '').includes('fails 2'), 'expected last failing test title in stdout');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

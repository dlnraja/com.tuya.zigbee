'use strict';
/**
 * P3695 - Guard against hardcoded 'npm.cmd' in tools/ci/project-resilience-orchestrator.js,
 * which caused flows, timers_destroyed, and ci_fleetwood domains to fail on Linux CI with
 * exitCode 127 (/bin/sh: 1: npm.cmd: not found).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const _nodeTest = typeof globalThis.describe === 'function' && typeof globalThis.it === 'function'
  ? null
  : require('node:test');
const describe = _nodeTest ? _nodeTest.describe : globalThis.describe;
const it = _nodeTest ? _nodeTest.it : globalThis.it;

const TARGET = path.join(__dirname, '..', '..', 'tools', 'ci', 'project-resilience-orchestrator.js');

describe('P3695 project-resilience-orchestrator cross-platform npm binary', () => {
  it('never hardcodes npm.cmd in spawnSync', () => {
    const src = fs.readFileSync(TARGET, 'utf8');
    assert.ok(!/spawnSync\s*\(\s*['"]npm\.cmd['"]/.test(src), 'must not hardcode npm.cmd in spawnSync');
    assert.ok(/process\.platform\s*===\s*['"]win32['"]\s*\?\s*['"]npm\.cmd['"]\s*:\s*['"]npm['"]/.test(src), 'must select npm.cmd on win32 and npm elsewhere');
  });
});

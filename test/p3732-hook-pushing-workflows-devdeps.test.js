'use strict';

// P3732: workflows that push through git (create-pull-request) run the repo pre-push
// hook (core.hooksPath=.githooks, set by the npm "prepare" script), which runs
// rules-gates core. Those gates require devDependencies such as 'ignore'
// (p3320-latin1-source.cjs). A --production install makes the push fail with
// "Cannot find module 'ignore'" (AI Monthly Audit run 53105231989, 2027-01-01).

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const WF = path.join(__dirname, '..', '.github', 'workflows', 'ai-monthly-audit.yml');

describe('P3732 ai-monthly-audit installs devDependencies for the pre-push hook', () => {
  const src = fs.readFileSync(WF, 'utf8');

  it('uses create-pull-request (pushes through the git hook)', () => {
    assert.ok(/peter-evans\/create-pull-request/.test(src));
  });

  it('does not install with --production or --omit=dev', () => {
    const installs = src.split(/\r?\n/).filter((l) => /npm (ci|install)\b/.test(l));
    assert.ok(installs.length > 0, 'expected an npm install step');
    for (const l of installs) {
      const cmd = l.split('#')[0];
      assert.ok(!/--production|--omit=dev/.test(cmd), 'dev deps omitted: ' + l.trim());
    }
  });
});

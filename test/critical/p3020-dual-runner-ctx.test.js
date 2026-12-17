'use strict';
// P3020: mocha-style `this.skip()` / `this.timeout()` keep working under node --test via the dual runner.
// P3633: mocha suites get a 60 s default timeout (pr-gate --timeout 10000 flaked heavy synchronous
// suites under CI load); explicit this.timeout() / { timeout } options still win on both runners.
const dualRunner = require('../_support/dual-runner');
const { describe, it, before } = dualRunner;
const assert = require('assert');

describe('P3020 dual runner context', function suite() {
  this.timeout(1000);
  let ready = false;
  before(() => { ready = true; });
  it('runs hooks before tests', () => { assert.ok(ready); });
  it('explicit this.timeout(1000) overrides the P3633 suite default under mocha', function t() {
    if (dualRunner.runner === 'mocha') { assert.strictEqual(this.timeout(), 1000); }
  });
  it('this.skip() stops the test without failing it', function t() {
    this.skip();
    throw new Error('must not run after skip');
  });
  it('done-callback style is honoured', (done) => { setImmediate(() => done()); });
  it('async style is honoured', async () => { await new Promise((r) => setImmediate(r)); assert.ok(true); });

  it('node:test skip option is honoured (does not fail the suite)', { skip: 'p3020 dual-runner skip-option probe' }, () => {
    throw new Error('must not run when skip is set');
  });
  it('node:test skip:false still runs', { skip: false }, () => { assert.ok(true); });
});

describe('P3633 dual runner timeout defaults', function suite() {
  it('suite without explicit timeout gets the 60 s default under mocha', function t() {
    assert.strictEqual(dualRunner.DEFAULT_SUITE_TIMEOUT_MS, 60000);
    if (dualRunner.runner === 'mocha') { assert.strictEqual(this.timeout(), 60000); }
  });
  it('explicit it { timeout } option is forwarded, not dropped', { timeout: 12345 }, function t() {
    if (dualRunner.runner === 'mocha') { assert.strictEqual(this.timeout(), 12345); }
  });
});

describe('P3633 dual runner describe options', { timeout: 23456 }, function suite() {
  it('explicit describe { timeout } option is forwarded, not dropped', function t() {
    if (dualRunner.runner === 'mocha') { assert.strictEqual(this.timeout(), 23456); }
  });
});

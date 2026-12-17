'use strict';
/**
 * P3020: one test file, two runners.
 *
 * The critical suite is executed both by `node --test` (local gates, per-file CI steps) and by
 * `mocha` (pr-gate). Files written in mocha style (describe/it/before... as globals) crashed under
 * `node --test` with "describe is not defined", which is why ~30 files per branch showed up as
 * failing although every assertion passes under mocha.
 *
 * Under mocha the real globals are used, wrapped only for the timeout/options handling below.
 * Under node:test the same names are mapped onto node:test, and the mocha `this` context is
 * emulated for the two calls the suite uses: `this.timeout(ms)` (a no-op there, node:test has no
 * per-test default timeout to raise) and `this.skip()` (marks the test skipped and stops it,
 * like mocha does).
 *
 * P3633: pr-gate runs `mocha test/critical/*.test.js --timeout 10000`. Heavy synchronous suites
 * (app.json / drivers scans, execFileSync gates, sourceToPayload) intermittently exceed 10 s
 * under CI load although they pass in <1 s locally — the P3023/P3070/P3085 timeout family,
 * previously patched suite by suite with `this.timeout(60000)`. Every dual-runner suite now gets
 * that 60 s as its mocha default; an explicit `this.timeout(ms)` inside the suite still wins
 * (it runs after the default), as does an explicit `{ timeout }` option on describe/it, which
 * both runners now forward instead of dropping. node:test keeps its unbounded default: the
 * option is forwarded when given, never imposed.
 */

const SKIP = Symbol('p3020-skip');
const DEFAULT_SUITE_TIMEOUT_MS = 60000;

function mochaGlobals() {
  const g = globalThis;
  if (typeof g.describe === 'function' && typeof g.it === 'function') {
    // Do not wrapFn mocha tests: wrapFn(..., t) has length 1 and mocha waits for done().
    const it = function testLike(name, opts, fn) {
      if (typeof opts === 'function') { return g.it(name, opts); }
      if (opts && typeof opts === 'object' && opts.skip) { return g.it.skip(name, fn); }
      const test = g.it(name, fn);
      if (opts && typeof opts === 'object' && Number.isFinite(opts.timeout) && test && typeof test.timeout === 'function') {
        test.timeout(opts.timeout);
      }
      return test;
    };
    it.skip = (...a) => g.it.skip(...a);
    it.only = (...a) => g.it.only(...a);
    const wrapDescribe = (real) => function describeLike(name, opts, fn) {
      let options = opts;
      let body = fn;
      if (typeof opts === 'function') { options = null; body = opts; }
      if (typeof body !== 'function') { return real(name, body); }
      if (options && options.skip) { return g.describe.skip(name, body); }
      const timeout = options && Number.isFinite(options.timeout) ? options.timeout : DEFAULT_SUITE_TIMEOUT_MS;
      return real(name, function suite() {
        this.timeout(timeout);
        return body.call(this);
      });
    };
    const describe = wrapDescribe(g.describe);
    describe.skip = (name, opts, fn) => g.describe.skip(name, typeof opts === 'function' ? opts : fn);
    describe.only = wrapDescribe(g.describe.only);
    return {
      describe, it, before: g.before, after: g.after,
      beforeEach: g.beforeEach, afterEach: g.afterEach, runner: 'mocha',
    };
  }
  return null;
}

function makeCtx(t) {
  return {
    timeout() { return this; },
    slow() { return this; },
    retries() { return this; },
    skip(reason) {
      if (t && typeof t.skip === 'function') { t.skip(reason); }
      throw SKIP;
    },
  };
}

function wrapFn(fn) {
  if (typeof fn !== 'function') { return fn; }
  // Mocha's done-callback style: fn(done). node:test passes (t, done) when fn.length >= 2.
  if (fn.length >= 1) {
    return function wrappedDone(t, done) {
      const ctx = makeCtx(t);
      let finished = false;
      const cb = (err) => { if (!finished) { finished = true; done(err); } };
      try {
        const r = fn.call(ctx, cb);
        if (r && typeof r.then === 'function') {
          r.then(() => cb(), (e) => cb(e === SKIP ? undefined : e));
        }
      } catch (e) {
        cb(e === SKIP ? undefined : e);
      }
    };
  }
  return async function wrapped(t) {
    const ctx = makeCtx(t);
    try {
      return await fn.call(ctx);
    } catch (e) {
      if (e === SKIP) { return undefined; }
      throw e;
    }
  };
}

function wrapTestApi(api) {
  const out = function testLike(name, opts, fn) {
    if (typeof opts === 'function') { return api(name, wrapFn(opts)); }
    // node:test it(name, { skip }, fn) must also work under mocha (P3016/P3017/P3023 full suite).
    const run = wrapFn(fn);
    if (opts && typeof opts === 'object' && opts.skip) { return api.skip(name, run); }
    if (opts && typeof opts === 'object') { return api(name, opts, run); }
    return api(name, run);
  };
  out.skip = (name, opts, fn) => api.skip(name, wrapFn(typeof opts === 'function' ? opts : fn));
  out.only = (name, opts, fn) => (typeof opts === 'function'
    ? api.only(name, wrapFn(opts))
    : api.only(name, opts, wrapFn(fn)));
  return out;
}

function nodeTestGlobals() {
  const nt = require('node:test');
  const wrapDescribe = (real) => function describeLike(name, opts, fn) {
    let options = opts;
    let body = fn;
    if (typeof opts === 'function') { options = null; body = opts; }
    if (typeof body !== 'function') { return real(name, body); }
    const suite = function suiteFn() { return body.call(makeCtx(null)); };
    return options && typeof options === 'object' ? real(name, options, suite) : real(name, suite);
  };
  const describe = wrapDescribe(nt.describe);
  describe.skip = wrapDescribe(nt.describe.skip);
  describe.only = wrapDescribe(nt.describe.only);
  const hook = (h) => (fn) => h(wrapFn(fn));
  return {
    describe,
    it: wrapTestApi(nt.it),
    before: hook(nt.before),
    after: hook(nt.after),
    beforeEach: hook(nt.beforeEach),
    afterEach: hook(nt.afterEach),
    runner: 'node:test',
  };
}

module.exports = mochaGlobals() || nodeTestGlobals();
module.exports.SKIP = SKIP;
module.exports.DEFAULT_SUITE_TIMEOUT_MS = DEFAULT_SUITE_TIMEOUT_MS;

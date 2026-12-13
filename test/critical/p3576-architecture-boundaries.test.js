'use strict';
const { describe, it } = require('../_support/dual-runner'); // P3020: same file under node --test and mocha
// P3576 - architecture guardrails for lib/ (see docs/architecture/ARCHITECTURE.md).
//  1. require() cycle ratchet: every static relative require() edge inside lib/ (top-level AND lazy,
//     comments stripped) is graphed; strongly connected components may only contain files from the
//     frozen baseline below, and the baseline may only shrink. A new cycle fails this test.
//  2. P3576 broke the HomeyButtonUiCharter <-> ensureGangUiCapabilities cycle by extracting
//     lib/utils/ButtonTilePulse.js; the old export must stay the very same function (back-compat).
//  3. Layer boundaries: lib/ never requires test/ or app.js; only lib/hosted/** may require the
//     top-level drivers/ tree; lib/ -> tools/ is limited to the frozen list below.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const LIB = path.join(ROOT, 'lib');

// Files that sit in a require() cycle on 2026-12-13 (all edges lazy, no load-time cycle).
// Shrink this list when a cycle is broken (Wave 2 plan in docs/architecture/ARCHITECTURE.md).
const CYCLE_BASELINE = new Set([
  'lib/battery/BatteryChemistryCurves.js',
  'lib/battery/MultiProtocolBatteryPercent.js',
  'lib/battery/UnifiedBatteryHandler.js',
  'lib/battery/zcl-percent.js',
  'lib/clusters/RawClusterFallback.js',
  'lib/flow/CapabilityChangedFlowEmitter.js',
  'lib/flow/FlowCardHeuristics.js',
  'lib/io/HomeyCompensationLayer.js',
  'lib/io/NonNativeComplementary.js',
  'lib/io/ProtocolFallbackChain.js',
  'lib/protocol/IntelligentProtocolDetect.js',
  'lib/protocol/MoesZemismartActionMerge.js',
  'lib/utils/endpointCapability.js',
  'lib/zigbee/CapabilityCommandRouter.js',
  'lib/zigbee/Ef00OnlyInterview.js',
  'lib/zigbee/FallbackChains.js',
  'lib/zigbee/UnsupportedRegistry.js',
  'lib/zigbee/ZclUnsupportedGuard.js',
]);

// lib/ files allowed to reach into tools/ (CI / scraper-only paths). Do not grow.
const LIB_TO_TOOLS_ALLOWED = new Set([
  'lib/autonomous/AutonomousVerificationEngine.js',
  'lib/enrichment/PhaseRunner.js',
  'lib/scraper/FreeScrapeStack.js',
]);

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') {walk(p, out);} } else if (e.name.endsWith('.js')) {out.push(p);}
  }
  return out;
}
function resolveTarget(from, spec) {
  const b = path.resolve(path.dirname(from), spec);
  for (const c of [b, `${b  }.js`, path.join(b, 'index.js')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {return c;}
  }
  return null;
}

let cached = null;
function graph() {
  if (cached) {return cached;}
  const files = walk(LIB);
  const edges = new Map();
  const outside = [];
  for (const f of files) {
    const src = stripComments(fs.readFileSync(f, 'utf8'));
    const set = new Set();
    for (const m of src.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      const t = resolveTarget(f, m[1]);
      if (!t) {continue;}
      const r = rel(t);
      if (r.startsWith('lib/')) { if (t.endsWith('.js')) {set.add(r);} } else {outside.push([rel(f), r]);}
    }
    edges.set(rel(f), set);
  }
  cached = { edges, outside };
  return cached;
}
// Tarjan SCC, iterative (no recursion depth issue on 1000+ files).
function cycles(edges) {
  let index = 0;
  const idx = new Map(); const low = new Map(); const on = new Set(); const stack = []; const res = [];
  for (const root of edges.keys()) {
    if (idx.has(root)) {continue;}
    const work = [[root, [...edges.get(root) || []], 0]];
    idx.set(root, index); low.set(root, index); index++; stack.push(root); on.add(root);
    while (work.length) {
      const top = work[work.length - 1];
      const [v, succ] = top;
      if (top[2] < succ.length) {
        const w = succ[top[2]++];
        if (!edges.has(w)) {continue;}
        if (!idx.has(w)) {
          idx.set(w, index); low.set(w, index); index++; stack.push(w); on.add(w);
          work.push([w, [...edges.get(w)], 0]);
        } else if (on.has(w)) {low.set(v, Math.min(low.get(v), idx.get(w)));}
      } else {
        work.pop();
        if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p), low.get(v))); }
        if (low.get(v) === idx.get(v)) {
          const c = []; let w;
          do { w = stack.pop(); on.delete(w); c.push(w); } while (w !== v);
          if (c.length > 1 || (edges.get(v) || new Set()).has(v)) {res.push(c.sort());}
        }
      }
    }
  }
  return res;
}

describe('P3576 architecture guardrails (lib/ require graph)', () => {
  it('no new require() cycle in lib/ (ratchet against the 2026-12-13 baseline)', () => {
    const found = cycles(graph().edges);
    const offenders = found.filter((c) => c.some((f) => !CYCLE_BASELINE.has(f)));
    assert.deepStrictEqual(offenders, [], `new require() cycle(s): ${  JSON.stringify(offenders)}`);
  });

  it('baseline stays honest: every baseline file still exists (shrink the list when fixed)', () => {
    for (const f of CYCLE_BASELINE) {assert.ok(fs.existsSync(path.join(ROOT, f)), `stale baseline entry ${  f}`);}
    assert.ok(CYCLE_BASELINE.size <= 18, 'CYCLE_BASELINE may only shrink');
  });

  it('P3576: HomeyButtonUiCharter no longer requires ensureGangUiCapabilities', () => {
    const { edges } = graph();
    assert.strictEqual(edges.get('lib/utils/HomeyButtonUiCharter.js').has('lib/utils/ensureGangUiCapabilities.js'), false);
    assert.ok(edges.get('lib/utils/HomeyButtonUiCharter.js').has('lib/utils/ButtonTilePulse.js'));
    assert.deepStrictEqual([...edges.get('lib/utils/ButtonTilePulse.js')], ['lib/utils/safe-timers.js']);
  });

  it('P3576: pulseButtonCapability keeps its old export (same function object)', () => {
    const legacy = require('../../lib/utils/ensureGangUiCapabilities');
    const leaf = require('../../lib/utils/ButtonTilePulse');
    assert.strictEqual(typeof leaf.pulseButtonCapability, 'function');
    assert.strictEqual(legacy.pulseButtonCapability, leaf.pulseButtonCapability);
    assert.strictEqual(leaf.pulseButtonCapability(null, 1), false);
    assert.strictEqual(leaf.pulseButtonCapability({ hasCapability: () => false }, 2), false);
  });

  it('layer boundaries: lib/ never requires test/ or app.js; drivers/ only from lib/hosted/', () => {
    const bad = graph().outside.filter(([from, to]) => to.startsWith('test/')
      || to === 'app.js'
      || (to.startsWith('drivers/') && !from.startsWith('lib/hosted/')));
    assert.deepStrictEqual(bad, []);
  });

  it('layer boundaries: lib/ -> tools/ limited to the frozen CI-only list', () => {
    const froms = [...new Set(graph().outside.filter(([, to]) => to.startsWith('tools/')).map(([f]) => f))];
    const extra = froms.filter((f) => !LIB_TO_TOOLS_ALLOWED.has(f));
    assert.deepStrictEqual(extra, []);
  });
});

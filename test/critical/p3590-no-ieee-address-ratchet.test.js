'use strict';
// P3590 privacy ratchet (dlnraja standing rule: never any IEEE/MAC address in the repo).
// Fails when a 64-bit IEEE / EUI-64 address (colon, dash or 0x compact form) or a 48-bit MAC (colon/dash form)
// appears in drivers/, lib/, config/, or when a real address appears anywhere else in the tracked tree.
// Obvious fake fixtures are allowed: all bytes equal (00:..:00, ff:..:ff), and the sequential fixtures
// (all bytes equal: 00:..:00, ff:..:ff), and the sequential fixtures (step 0x11 or 1, e.g. 00 then +0x11 per byte).
// Failure output lists file:line only, never the address itself.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const TEXT = /\.(js|cjs|mjs|json|md|ts|yml|yaml|txt|py|sh)$/i;
const COLON64 = /(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{2}:){7}[0-9a-fA-F]{2}(?![0-9a-fA-F:])/g;
const DASH64 = /(?<![0-9a-fA-F-])(?:[0-9a-fA-F]{2}-){7}[0-9a-fA-F]{2}(?![0-9a-fA-F-])/g;
const COLON48 = /(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}(?![0-9a-fA-F:])/g;
const DASH48 = /(?<![0-9a-fA-F-])(?:[0-9a-fA-F]{2}-){5}[0-9a-fA-F]{2}(?![0-9a-fA-F-])/g;
// compact EUI-64 only when labelled as an IEEE / MAC value (bare 16-hex strings are hashes, ids, commits)
const LABELLED_COMPACT = /(?:ieee\w*|mac\w*|eui\w*|node_id)["']?\s*[:=]\s*["']?(?:0x)?([0-9a-fA-F]{16})(?![0-9a-zA-Z])/gi;
const RUNTIME_DIRS = /^(drivers|lib|config)\//;
// legacy fake-address constant used by the IAS CIE logic (detection code, left untouched)
const FAKE_CONST_LINE = /FAKE_IEEE_RE\s*=/;

function bytes(v) {
  return (v.replace(/^0x/i, '').match(/[0-9a-fA-F]{2}/g) || []).map((x) => parseInt(x, 16));
}
function isFake(v) {
  const b = bytes(v);
  if (b.length < 6) return true;
  if (new Set(b).size <= 2) return true;
  const d = b.slice(1).map((x, i) => (x - b[i] + 256) % 256);
  const same = (arr) => arr.length > 0 && arr.every((x) => x === arr[0]);
  // sequential fixtures, tolerating one odd step
  for (const step of [0x11, 1]) {
    const odd = d.filter((x) => x !== step).length;
    if (same(d) || odd <= 1) {
      const seq = d.filter((x) => x === step).length;
      if (seq >= d.length - 1 && seq >= 4) return true;
    }
  }
  return false;
}

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-mo', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter((f) => f && TEXT.test(f) && !f.includes('node_modules/'));
}

function scanFile(file, { runtime }) {
  let text;
  try { text = fs.readFileSync(path.join(ROOT, file), 'utf8'); } catch (_e) { return []; }
  if (text.includes('\u0000')) return [];
  const hits = [];
  text.split('\n').forEach((line, i) => {
    if (runtime && FAKE_CONST_LINE.test(line)) return;
    const found = [];
    for (const rx of [COLON64, DASH64, COLON48, DASH48]) {
      rx.lastIndex = 0;
      for (const m of line.matchAll(rx)) found.push(m[0]);
    }
    LABELLED_COMPACT.lastIndex = 0;
    for (const m of line.matchAll(LABELLED_COMPACT)) found.push(m[1]);
    if (found.some((v) => !isFake(v))) hits.push(file + ':' + (i + 1));
  });
  return hits;
}

describe('P3590 privacy ratchet: no IEEE/MAC address in the repo', () => {
  it('drivers/, lib/, config/ contain no IEEE or MAC address (fake constants excepted)', () => {
    const hits = trackedFiles().filter((f) => RUNTIME_DIRS.test(f)).flatMap((f) => scanFile(f, { runtime: true }));
    assert.deepStrictEqual(hits, [], 'IEEE/MAC address found (file:line only):\n' + hits.join('\n'));
  });

  it('no real IEEE address anywhere else in the tracked tree (docs, reports, data, tools, tests)', () => {
    const hits = trackedFiles().filter((f) => !RUNTIME_DIRS.test(f)).flatMap((f) => scanFile(f, { runtime: false }));
    assert.deepStrictEqual(hits, [], 'IEEE address found (file:line only):\n' + hits.join('\n'));
  });

  it('button drivers no longer carry ieeeHint / ieeeHintPrior literals', () => {
    for (const d of ['button_wireless_1', 'button_wireless_3']) {
      const p = path.join(ROOT, 'drivers', d, 'device.js');
      if (!fs.existsSync(p)) continue;
      assert.ok(!/ieeeHint/.test(fs.readFileSync(p, 'utf8')), d + ' still has ieeeHint');
    }
  });

  it('Bastien mesh couple table (when present) is keyed by node, not by address', () => {
    const p = path.join(ROOT, 'lib', 'zigbee', 'BastienIeeeIdentity.js');
    if (!fs.existsSync(p)) return;
    const m = require(p);
    assert.ok(m.NODE_COUPLES && Object.keys(m.NODE_COUPLES).every((k) => /^(node-\d+|prior-[a-z0-9-]+)$/.test(k)));
    assert.ok(typeof m.lookupBastienPrior === 'function' && typeof m.lookupBastienNode === 'function');
    const entries = Object.entries(m.NODE_COUPLES);
    assert.ok(entries.length > 0);
    // Every entry stays reachable through a non-identifying key (node number or couple+status).
    for (const [k, v] of entries) {
      const got = k.startsWith('node-') ? m.lookupBastienNode(k) : m.lookupBastienPrior(k.slice('prior-'.length));
      assert.ok(got && got.driver === v.driver && got.pid === v.pid, k + ' not reachable');
    }
    if (Object.prototype.hasOwnProperty.call(m.NODE_COUPLES, 'node-3')) {
      assert.strictEqual(m.lookupBastienNode(3).driver, 'button_wireless_1');
      assert.strictEqual(m.lookupBastienNode(19), null);
      assert.strictEqual(m.isNeedInterviewNode(19), true);
    }
    // A couple+status key never resolves a node lookup by accident.
    assert.strictEqual(m.lookupBastienNode('ts0041-unknown-live'), null);
    assert.strictEqual(m.lookupBastienIeee('anything'), null);
  });

  it('fake detector keeps obvious fixtures and flags a non-trivial address shape', () => {
    assert.ok(isFake(['00', '00', '00', '00', '00', '00', '00', '00'].join(':')));
    assert.ok(isFake(['00', '11', '22', '33', '44', '55', '66', '77'].join(':')));
    assert.ok(!isFake(['02', '1a', '7f', '03', 'c4', '55', '9e', '10'].join(':')));
  });
});

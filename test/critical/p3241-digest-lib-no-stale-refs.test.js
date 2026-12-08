'use strict';
// P3241: scripts/digest/lib.js must not describe digest jobs/scripts removed in P3232
// (self-check.js writer, Labs job, old 08:16/08:49/11:41 slots).
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

describe('P3241 digest lib has no stale references', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../scripts/digest/lib.js'), 'utf8');
  it('does not claim a self-check.js owner that no longer exists', () => {
    if (!fs.existsSync(path.join(__dirname, '../../scripts/digest/self-check.js'))) {
      assert.ok(!/owned by scripts\/digest\/self-check\.js/.test(src));
    }
  });
  it('does not list removed Labs job or old slots', () => {
    assert.ok(!/Labs 08:49/.test(src));
    assert.ok(!/08:16|11:41/.test(src));
  });
  it('still renders a legacy selfcheck block (additive)', () => {
    const { renderBody } = require('../../scripts/digest/lib.js');
    const body = renderBody({ selfcheck: { markdown: 'x', fp: 'f' } });
    assert.ok(body.includes('<!-- self-check:BEGIN -->'));
  });
  it('scrubs the stale self-check.js owner line from a legacy selfcheck block (P3538)', () => {
    // WHY(P3538): the persisted state.selfcheck.markdown on #557 still carries the
    // ownership line written by the self-check job removed in P3232/P3241. The block
    // is re-rendered intact on every saveState, so the stale citation survives
    // unless the renderer scrubs it; the rest of the block must stay untouched.
    const { renderBody } = require('../../scripts/digest/lib.js');
    const stale = '### Free self-check\n\n- History sweep: x\n\n*Section owned by `scripts/digest/self-check.js` (daily-digest \u203a selfcheck). No comment, no commit, no publish.*';
    const body = renderBody({ selfcheck: { markdown: stale, fp: 'f' } });
    assert.ok(!body.includes('scripts/digest/self-check.js'), body);
    assert.ok(body.includes('### Free self-check'), body);
    assert.ok(body.includes('- History sweep: x'), body);
    assert.ok(body.includes('ci-self-check.yml'), body);
  });
});

'use strict';

// P3556 (constitution R26 "Never block on missing diagnostics"):
// When a report lacks a diagnostic log, stack trace, device interview or
// user reply, investigation must proceed with maximum research and
// cross-checking instead of waiting. This locks the rule in place:
// the R26 text lives in the constitution SSOT, is propagated to every
// generated agent-instruction file, is documented, and is referenced by
// the issue template, the investigation scripts and the triage workflows.
// Negative control: on unpatched code there is no R26 anywhere, so every
// assertion below fails.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { describe, it } = require('../_support/dual-runner');

const ROOT = path.resolve(__dirname, '..', '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function r26Block(text) {
  const m = text.match(/- R26\. Never block on missing diagnostics[\s\S]*?See docs\/rules\/NO_DIAG_BLOCK\.md\./);
  return m ? m[0] : null;
}

describe('P3556 constitution R26: never block on missing diagnostics', () => {
  it('constitution SSOT carries R26 with its core requirements', () => {
    const text = read('.specify/memory/constitution.md');
    const block = r26Block(text);
    assert.ok(block, 'R26 block missing from .specify/memory/constitution.md');
    assert.ok(block.includes('P3556'), 'R26 must cite P3556');
    assert.ok(block.includes('at least two independent sources'), 'R26 must require two independent sources');
    assert.ok(block.includes('never end with "waiting for the diagnostic"'), 'R26 must forbid ending on waiting for the diagnostic');
    assert.ok(block.includes('confidence level'), 'R26 must require a confidence level');
    assert.ok(block.includes('never invent a manufacturerName/productId couple'), 'R26 must keep the R6/R11 boundary');
  });

  it('generated agent-instruction files mirror the SSOT R26 block', () => {
    const ssot = r26Block(read('.specify/memory/constitution.md'));
    assert.ok(ssot, 'SSOT R26 block missing');
    for (const target of [
      'AGENTS.md',
      'CORE_RULES.md',
      '.cursorrules',
      '.clinerules',
      '.windsurfrules',
      '.agents/rules/constitution.md',
      '.gemini/rules/constitution.md',
    ]) {
      const block = r26Block(read(target));
      assert.ok(block, `R26 block missing from generated ${target} — run node scripts/gen/agent-rules.js`);
      assert.strictEqual(block, ssot, `R26 block in ${target} differs from the SSOT`);
    }
  });

  it('rule doc exists and states the boundaries and the two-source rule', () => {
    const doc = read('docs/rules/NO_DIAG_BLOCK.md').replace(/\s+/g, ' ');
    assert.ok(doc.includes('R26'), 'rule doc must name R26');
    assert.ok(doc.includes('at least two independent sources'), 'rule doc must state the two-source rule');
    assert.ok(doc.includes('R6') && doc.includes('R11'), 'rule doc must state the R6/R11 boundary');
    assert.ok(doc.includes('High') && doc.includes('Medium') && doc.includes('Low'), 'rule doc must define confidence levels');
    assert.ok(doc.toLowerCase().includes('never end with "waiting for the diagnostic"'), 'rule doc must state the no-wait conclusion');
  });

  it('bug-report template still invites a diagnostic but no longer implies waiting', () => {
    const tpl = read('.github/ISSUE_TEMPLATE/bug-report.yml');
    assert.ok(tpl.includes('diagnostic-id'), 'diagnostic field must stay in the template');
    assert.ok(tpl.includes('R26'), 'diagnostic field must reference R26');
    assert.ok(tpl.includes('investigated even without one'), 'template must say reports are investigated without a diagnostic');
    // The diagnostic stays optional: the field must not become required.
    const section = tpl.slice(tpl.indexOf('diagnostic-id'));
    assert.ok(section.includes('required: false'), 'diagnostic field must stay optional');
  });

  it('investigation scripts reference R26', () => {
    assert.ok(read('tools/ci/auto-investigate-need-action.js').includes('R26'), 'auto-investigate-need-action.js must reference R26');
    assert.ok(read('tools/ci/cross-source-user-report-triage.js').includes('R26'), 'cross-source-user-report-triage.js must reference R26');
    // NOTE: the .github/workflows/*.yml header references were omitted from
    // this change — the GitHub App integration has no `workflows` permission
    // and the API refuses workflow-file writes (403). They are comment-only
    // pointers; see docs/rules/NO_DIAG_BLOCK.md. No assertion on them here.
  });
});

'use strict';
// P3255e (t834u chunk 4): scraping workflows keep output in artifacts/job summary; repo commits only with vars.SCRAPE_COMMIT == '1'.
// P3474: forum-harvest-leads uses dedicated vars.FORUM_HARVEST_COMMIT == '1' (do not turn on the global SCRAPE_COMMIT switch).
// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const WF = path.join(__dirname, '..', '..', '.github', 'workflows');
const SCRAPERS = ['blakadder-fetch', 'forum-poll', 'upstream-thread-miner', 'homey-store-peer-probe', 'monthly-tuya-intelligence',
  'oss-lan-source-enrich', 'johan-thread-intel', 'l99-inbox-intelligence', 'peer-complementary-enrich', 'market-couples-intake'];
const COMMIT = /git (push|commit)|git-push-retry|safe-auto-commit\.js/;
// P3400: the history-sweep checkpoint is resume state, not scrape output; with SCRAPE_COMMIT never set
// the sweep was frozen (johan 856 / own 241). Exactly this one step is exempt, and only for these paths.
const UNGATED = { 'johan-thread-intel': { 'Commit sweep checkpoint':
  'data/leads/sweep-checkpoint.json data/leads/deep-read-checkpoint.json data/progress/ledger.json data/leads/johan-acceptance.json' } };
// P3474: harvest auto-commit is gated by its own repo variable, not the global SCRAPE_COMMIT switch.
const HARVEST_GATED = { 'forum-poll': { 'Commit harvest state and leads (max one per day)':
  'docs/knowledge/forum-harvest-state.json docs/knowledge/forum-leads.jsonl' } };

function isExemptCheckpointCommit(w, name, run) {
  const exemptPaths = (UNGATED[w] || {})[name];
  if (!exemptPaths || !COMMIT.test(run)) { return false; }
  assert.deepStrictEqual(run.match(/--paths="([^"]*)"/g) || [], [`--paths="${exemptPaths}"`], `${w}: ${name} commits only checkpoint paths`);
  assert.ok(!/git (push|commit)/.test(run), `${w}: ${name} commits only via safe-auto-commit`);
  return true;
}

function isHarvestCommit(w, name, run, ifcond) {
  const paths = (HARVEST_GATED[w] || {})[name];
  if (!paths || !COMMIT.test(run)) { return false; }
  assert.ok(String(ifcond).includes("vars.FORUM_HARVEST_COMMIT == '1'"), `${w}: ${name} must use FORUM_HARVEST_COMMIT`);
  assert.ok(!String(ifcond).includes('SCRAPE_COMMIT'), `${w}: ${name} must not use SCRAPE_COMMIT`);
  assert.deepStrictEqual(run.match(/--paths="([^"]*)"/g) || [], [`--paths="${paths}"`], `${w}: ${name} commits only harvest paths`);
  assert.ok(run.includes('--max-per-day=1'), `${w}: ${name} must cap at one commit per day`);
  assert.ok(!/git (push|commit)/.test(run), `${w}: ${name} commits only via safe-auto-commit`);
  return true;
}

describe('P3255e scrape output to artifacts only', () => {
  for (const w of SCRAPERS) {
    const f = path.join(WF, `${w}.yml`);
    (fs.existsSync(f) ? it : it.skip)(`${w}: commit steps gated, artifact upload present`, () => {
      const doc = yaml.load(fs.readFileSync(f, 'utf8'));
      let art = 0;
      for (const job of Object.values(doc.jobs || {})) for (const st of job.steps || []) {
        if (String(st.uses || '').startsWith('actions/upload-artifact@')) art++;
        const run = String(st.run || '').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
        if (isExemptCheckpointCommit(w, st.name, run)) { continue; }
        if (isHarvestCommit(w, st.name, run, st.if)) { continue; }
        if (COMMIT.test(run) && !/^Apply \+ commit/.test(st.name || '')) assert.ok(String(st.if || '').includes("vars.SCRAPE_COMMIT == '1'"), `${w}: ${st.name}`);
      }
      assert.ok(art > 0, `${w}: no artifact upload`);
    });
  }
});

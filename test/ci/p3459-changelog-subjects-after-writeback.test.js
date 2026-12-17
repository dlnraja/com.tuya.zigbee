'use strict';
/* eslint-env mocha */
// P3459: a skip-ci version writeback sitting on later device fixes must not
// produce an empty subject list / false "maintenance only" store note.
// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const CE = require('../../scripts/automation/changelog-entry.js');

describe('P3459 changelog subjects after a late version writeback', () => {
  const log = [
    'chore(stable): v5.12.588 [skip ci]',
    'chore(stable): v5.12.587 [skip ci]',
    'fix(P3454): SSOT couple-sources key regex accepts Tuya zero-padded mfr ids',
    'fix(P3451): port weekly upstream 2026-11-30 to stable',
    'fix(P3452): ZG-204ZK battery',
    'chore(stable): v5.12.586 [skip ci]',
    'fix(P3447): port device compat to stable',
  ].join('\n');

  it('walks past leading writebacks and stops at the previous publish bump', () => {
    const subjects = CE.subjectsFromLog(log);
    assert.ok(subjects.some((s) => /P3454/.test(s)), subjects.join(' | '));
    assert.ok(subjects.some((s) => /P3451/.test(s)), subjects.join(' | '));
    assert.ok(!subjects.some((s) => /P3447/.test(s)), subjects.join(' | '));
  });

  it('does not emit a maintenance-only note for those subjects', () => {
    const subjects = CE.subjectsFromLog(log);
    const note = CE.noteForPublish(subjects);
    assert.ok(note && note.en, JSON.stringify(note));
    assert.doesNotMatch(note.en, /Maintenance build: same devices|Maintenance release: checks, tests and build tooling only/i);
    assert.match(note.en, /P3454|P3451|zero-padded|weekly|Device fixes|pairing|recognition/i);
  });

  it('still stops at the previous write-back when HEAD is a user-facing fix', () => {
    const subjects = CE.subjectsFromLog([
      'fix(P4): TS011F plug energy',
      'chore(version): v1.0.217 written back after Test [skip ci]',
      'fix(P0): old TS0601 thing',
    ].join('\n'));
    assert.deepStrictEqual(subjects, ['fix(P4): TS011F plug energy']);
  });
});

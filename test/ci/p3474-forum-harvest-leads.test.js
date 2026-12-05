'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('../../scripts/scanners/forum-harvest-leads');

const FIX = path.join(__dirname, '../fixtures/forum-harvest');

describe('P3474 forum harvest leads', () => {
  it('extracts mfr+pid and models, and strips IEEE/email/IP', () => {
    const ieeeFake = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88].map((n) => n.toString(16).padStart(2, '0')).join(':');
    const html = fs.readFileSync(path.join(FIX, 'post-zml4lt2.html'), 'utf8').replace(/IEEE_PLACEHOLDER/g, ieeeFake);
    const idents = h.extractIdentities(html);
    assert.ok(idents.mfrs.includes('_TZ3000_ao0jtacj'));
    assert.ok(idents.pids.includes('TS0002'));
    const cleaned = h.cleanText(html);
    assert.ok(!cleaned.includes(ieeeFake));
    assert.doesNotMatch(cleaned, /user@example\.com/);
    assert.ok(h.stripSecrets(html).includes('[IEEE]') || h.stripSecrets(html).includes('[email]'));
    const couples = h.couplesFrom(idents);
    assert.strictEqual(couples.length, 1);
    assert.strictEqual(couples[0].mfr, '_TZ3000_ao0jtacj');
    assert.strictEqual(couples[0].pid, 'TS0002');
  });

  it('does not cross-product a long device list (F1)', () => {
    const html = fs.readFileSync(path.join(FIX, 'post-device-list.html'), 'utf8');
    const idents = h.extractIdentities(html);
    assert.ok(idents.mfrs.length >= 8);
    assert.deepStrictEqual(h.couplesFrom(idents), []);
  });

  it('builds a stable dedup key and issue comment without personal data', () => {
    const key = h.leadKey(156967, 145, { mfr: '_TZ3000_ao0jtacj', pid: 'TS0002' });
    assert.strictEqual(key, '156967/145/_TZ3000_ao0jtacj/TS0002');
    const body = h.formatIssueComment([{
      status: 'missing',
      mfr: '_TZ3000_ao0jtacj',
      pid: 'TS0002',
      model: null,
      topic: 156967,
      post: 145,
      url: 'https://community.homey.app/t/x/156967/145',
      author: 'Rastislav_Soltys',
      drivers: [],
    }]);
    assert.ok(body.includes('<!-- forum-harvest-leads -->'));
    assert.doesNotMatch(body, /[0-9a-f]{2}(?::[0-9a-f]{2}){7}/i);
  });

  it('triages covered, missing and conflict against compose index', () => {
    const index = [
      { driver: 'switch_2gang', mfrs: new Set(['_TZ3000_knownxx']), pids: new Set(['TS0002']), mfrsLc: new Set(['_tz3000_knownxx']), pidsLc: new Set(['ts0002']) },
      { driver: 'switch_2gang_alt', mfrs: new Set(['_TZ3000_dupxxxx']), pids: new Set(['TS0002']), mfrsLc: new Set(['_tz3000_dupxxxx']), pidsLc: new Set(['ts0002']) },
      { driver: 'switch_2gang', mfrs: new Set(['_TZ3000_dupxxxx']), pids: new Set(['TS0002']), mfrsLc: new Set(['_tz3000_dupxxxx']), pidsLc: new Set(['ts0002']) },
    ];
    // rebuild as two drivers with same couple
    const idx = [
      { driver: 'a', mfrs: new Set(['_TZ3000_dupxxxx']), pids: new Set(['TS0002']), mfrsLc: new Set(['_tz3000_dupxxxx']), pidsLc: new Set(['ts0002']) },
      { driver: 'b', mfrs: new Set(['_TZ3000_dupxxxx']), pids: new Set(['TS0002']), mfrsLc: new Set(['_tz3000_dupxxxx']), pidsLc: new Set(['ts0002']) },
      { driver: 'switch_2gang', mfrs: new Set(['_TZ3000_knownxx']), pids: new Set(['TS0002']), mfrsLc: new Set(['_tz3000_knownxx']), pidsLc: new Set(['ts0002']) },
    ];
    assert.strictEqual(h.triage({ mfr: '_TZ3000_knownxx', pid: 'TS0002' }, idx).status, 'covered-by-one-driver');
    assert.strictEqual(h.triage({ mfr: '_TZ3000_ao0jtacj', pid: 'TS0002' }, idx).status, 'missing');
    assert.strictEqual(h.triage({ mfr: '_TZ3000_dupxxxx', pid: 'TS0002' }, idx).status, 'conflict');
    assert.deepStrictEqual(h.triage({ mfr: '_TZ3000_dupxxxx', pid: 'TS0002' }, idx).drivers.sort(), ['a', 'b']);
  });

  it('appends jsonl once per topic+post+couple and rejects IEEE lines', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3474-'));
    const file = path.join(dir, 'forum-leads.jsonl');
    const keys = h.loadExistingKeys(file);
    const row = {
      key: '156967/145/_TZ3000_ao0jtacj/TS0002',
      topic: 156967,
      post: 145,
      url: 'https://community.homey.app/t/x/156967/145',
      author: 'Rastislav_Soltys',
      mfr: '_TZ3000_ao0jtacj',
      pid: 'TS0002',
      model: null,
      status: 'missing',
      drivers: [],
      symptoms: [],
      clusters: [],
      source: 'cat-7',
      created_at: '2026-11-29T12:11:06.190Z',
      at: '2026-12-05T17:00:00.000Z',
    };
    assert.strictEqual(h.appendJsonl(file, [row], keys), 1);
    assert.strictEqual(h.appendJsonl(file, [row], keys), 0);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('only accepts allow-listed upload image hosts', () => {
    const cooked = '<img src="https://community.homey.app/uploads/default/original/1X/abc.png">'
      + '<img src="https://evil.example/x.png">'
      + '<img class="emoji" src="https://community.homey.app/images/emoji/foo.png">';
    const urls = h.imageUrls(cooked);
    assert.deepStrictEqual(urls, ['https://community.homey.app/uploads/default/original/1X/abc.png']);
  });

  it('authHeaders are present only when both env vars are set', () => {
    const prevK = process.env.DISCOURSE_USER_API_KEY;
    const prevC = process.env.DISCOURSE_USER_API_CLIENT_ID;
    delete process.env.DISCOURSE_USER_API_KEY;
    delete process.env.DISCOURSE_USER_API_CLIENT_ID;
    assert.deepStrictEqual(h.authHeaders(), {});
    process.env.DISCOURSE_USER_API_KEY = 'dummy-key';
    assert.deepStrictEqual(h.authHeaders(), {});
    process.env.DISCOURSE_USER_API_CLIENT_ID = 'dummy-client';
    const hdr = h.authHeaders();
    assert.strictEqual(hdr['User-Api-Key'], 'dummy-key');
    assert.strictEqual(hdr['User-Api-Client-Id'], 'dummy-client');
    if (prevK === undefined) { delete process.env.DISCOURSE_USER_API_KEY; } else { process.env.DISCOURSE_USER_API_KEY = prevK; }
    if (prevC === undefined) { delete process.env.DISCOURSE_USER_API_CLIENT_ID; } else { process.env.DISCOURSE_USER_API_CLIENT_ID = prevC; }
  });

  it('harvest job commits only under FORUM_HARVEST_COMMIT, never SCRAPE_COMMIT', () => {
    const yml = fs.readFileSync(path.join(__dirname, '../../.github/workflows/forum-poll.yml'), 'utf8');
    const harvestJob = yml.split('forum-harvest-leads:')[1];
    assert.ok(harvestJob, 'forum-harvest-leads job missing');
    const otherJobs = yml.split('forum-harvest-leads:')[0];
    assert.ok(otherJobs.includes("vars.SCRAPE_COMMIT == '1'"), 'other Forum Poll jobs still use SCRAPE_COMMIT');
    assert.ok(harvestJob.includes("vars.FORUM_HARVEST_COMMIT == '1'"));
    assert.ok(!/if:\s*vars\.SCRAPE_COMMIT\s*==\s*'1'\s*&&\s*steps\.harvest/.test(harvestJob));
    const commitStep = harvestJob.split('Commit harvest state and leads')[1] || '';
    assert.ok(commitStep.includes("docs/knowledge/forum-harvest-state.json"));
    assert.ok(commitStep.includes("docs/knowledge/forum-leads.jsonl"));
    assert.ok(commitStep.includes('--max-per-day=1'));
  });

});

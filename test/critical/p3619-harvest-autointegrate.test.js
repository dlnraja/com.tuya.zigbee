'use strict';
/**
 * P3619 - harvest-autointegrate anti-regression locks.
 * Token-free workflow: deterministic code + public source cross-check only.
 * No network in these tests: every source is an inline fixture.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const H = require('../../scripts/autonomy/harvest-autointegrate');

const DRIVERS = [
  { id: 'button_wireless_6', compose: { class: 'button',
    capabilities: ['button.1', 'measure_battery'],
    zigbee: { manufacturerName: ['_TZ3000_nrfkrgf4'], productId: ['TS0046'] } } },
  { id: 'presence_sensor_radar', compose: { class: 'sensor',
    capabilities: ['alarm_motion'],
    zigbee: { manufacturerName: ['_TZE200_ka8l86iu'], productId: ['TS0601', 'ZG-204ZK'] } } },
  { id: 'climate_sensor', compose: { class: 'sensor',
    capabilities: ['measure_temperature', 'measure_humidity'],
    zigbee: { manufacturerName: ['_TZE200_bjawzodf'], productId: ['TS0601'] } } },
  { id: 'illuminance_sensor', compose: { class: 'sensor',
    capabilities: ['measure_luminance'],
    zigbee: { manufacturerName: ['_TZ3000_7y90pany'], productId: ['ZG-106Z', 'TS0222'] } } },
];
const INDEX = H.indexDrivers(DRIVERS);

const ZHC_FIXTURE = `
const definitions = [
    {
        fingerprint: tuya.fingerprint("TS0046", ["_TZE284_abcd1234"]),
        model: "TS0046_remote",
        vendor: "Tuya",
        description: "6 button remote control",
        exposes: [e.battery(), e.action(["1_single", "2_single"])],
    },
    {
        fingerprint: tuya.fingerprint("TS0601", ["_TZE284_gnpflcoq"]),
        model: "TS0601_TZE284_gnpflcoq",
        vendor: "Tuya",
        description: "4-in-1 mmWave presence sensor",
        exposes: [e.presence(), e.illuminance(), e.temperature(), e.humidity(), e.battery()],
    },
];
`;

test('P3619 token-free: script has no network, LLM or API-key surface', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', '..', 'scripts', 'autonomy', 'harvest-autointegrate.js'), 'utf8');
  assert.ok(!/require\(['"](?:https?|net|undici)['"]\)/.test(src), 'no http client');
  assert.ok(!/\bfetch\s*\(/.test(src), 'no fetch');
  assert.ok(!/API_KEY|OPENAI|ANTHROPIC|GEMINI|GROQ|CEREBRAS|DEEPSEEK|MISTRAL|OPENROUTER/.test(src),
    'no LLM/API key references');
});

test('P3619 noise filtering: bare pid, covered, misattribution, malformed', () => {
  const leads = [
    { mfr: null, pid: null, model: 'ZG-204Z', status: 'missing' },
    { mfr: '_TZE284_hdml1aav', pid: 'ZS-301Z', status: 'covered-by-one-driver' },
    { mfr: '_TZ3000_nrfkrgf4', pid: 'TS0046', status: 'misattribution' },
    { mfr: '_TZE2841000000_qf5mzewi', pid: 'TS0601', status: 'missing' },
    { mfr: 'not-a-mfr', pid: 'TS0046', status: 'missing' },
    { mfr: '_TZE284_abcd1234', pid: 'TS0046', status: 'missing' },
    { mfr: '_TZE284_abcd1234', pid: 'TS0046', status: 'missing' },
  ];
  const { candidates, rejected } = H.filterCandidates(leads);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].mfr, '_TZE284_abcd1234');
  assert.equal(rejected.length, 6);
});

test('P3619 issue comment table parsing (rolling #557 comment)', () => {
  const md = [
    '<!-- forum-harvest-leads -->',
    '## Forum harvest leads (auto, read-only)',
    '| Status | Couple | Topic/post | Author | Drivers |',
    '|---|---|---|---|---|',
    '| missing | _TZE284_gnpflcoq / TS0046 | [140352/2301](https://community.homey.app/t/x/140352/2301) | dlnraja | - |',
    '| missing | ZG-204Z | [140352/2299](https://community.homey.app/t/x/140352/2299) | DomLAJO | - |',
  ].join('\n');
  const leads = H.parseIssueCommentTable(md);
  assert.equal(leads.length, 2);
  assert.equal(leads[0].mfr, '_TZE284_gnpflcoq');
  assert.equal(leads[0].pid, 'TS0046');
  assert.equal(leads[1].mfr, null);
  assert.equal(leads[1].model, 'ZG-204Z');
});

test('P3619 L1: exact Z2M couple + single pid driver + compatible class', () => {
  const evidence = H.mergeEvidence([H.parseZhcTuya(ZHC_FIXTURE)]);
  const d = H.decide({ mfr: '_TZE284_abcd1234', pid: 'TS0046', status: 'missing' }, INDEX, evidence);
  assert.equal(d.action, 'integrate');
  assert.equal(d.level, 'L1');
  assert.equal(d.driver, 'button_wireless_6');
});

test('P3619 conflict: source gives the mfr another pid -> park, no edit', () => {
  const evidence = H.mergeEvidence([H.parseZhcTuya(ZHC_FIXTURE)]);
  const d = H.decide({ mfr: '_TZE284_gnpflcoq', pid: 'TS0046', status: 'missing' }, INDEX, evidence);
  assert.equal(d.action, 'park');
  assert.equal(d.level, 'conflict');
  assert.equal(d.retry, false);
  assert.match(d.reasons[0], /TS0601/);
});

test('P3619 absent everywhere -> park with retry (sources evolve)', () => {
  const evidence = H.mergeEvidence([H.parseZhcTuya(ZHC_FIXTURE)]);
  const d = H.decide({ mfr: '_TZE284_z7a2jmyy', pid: 'TS0046', status: 'missing' }, INDEX, evidence);
  assert.equal(d.action, 'park');
  assert.equal(d.level, 'absent');
  assert.equal(d.retry, true);
});

test('P3619 unreachable source: empty evidence map parks, never integrates', () => {
  const d = H.decide({ mfr: '_TZE284_abcd1234', pid: 'TS0046', status: 'missing' },
    INDEX, new Map());
  assert.equal(d.action, 'park');
  assert.equal(d.level, 'absent');
});

test('P3619 L2: two independent sources agree on type', () => {
  const zha = H.parseZhaQuirks([{ name: 'tuya_button.py', text:
    'TuyaQuirkBuilder("_TZE284_abcd1234", "TS0046").add_to_registry()' }]);
  const deconz = H.parseDeconz([{ name: '_TZE284_abcd1234_remote.json', text: JSON.stringify({
    manufacturername: ['_TZE284_abcd1234'], modelid: ['TS0046'],
    subdevices: [{ type: '$TYPE_SWITCH' }],
  }) }]);
  const evidence = H.mergeEvidence([zha, deconz]);
  const d = H.decide({ mfr: '_TZE284_abcd1234', pid: 'TS0046', status: 'missing' }, INDEX, evidence);
  assert.equal(d.action, 'integrate');
  assert.equal(d.level, 'L2');
  assert.equal(d.driver, 'button_wireless_6');
});

test('P3619 ambiguous driver: pid on two compatible drivers -> park', () => {
  const index = H.indexDrivers(DRIVERS.concat([
    { id: 'button_wireless_6_alt', compose: { class: 'button', capabilities: [],
      zigbee: { manufacturerName: [], productId: ['TS0046'] } } },
  ]));
  const evidence = H.mergeEvidence([H.parseZhcTuya(ZHC_FIXTURE)]);
  const d = H.decide({ mfr: '_TZE284_abcd1234', pid: 'TS0046', status: 'missing' }, index, evidence);
  assert.equal(d.action, 'park');
  assert.equal(d.level, 'ambiguous-driver');
});

test('P3619 already covered couple is an idempotent skip', () => {
  const d = H.decide({ mfr: '_TZ3000_7y90pany', pid: 'TS0222', status: 'missing' },
    INDEX, new Map());
  assert.equal(d.action, 'skip');
  assert.equal(d.driver, 'illuminance_sensor');
});

test('P3619 per-run cap defers excess integrations to the ledger', () => {
  const mk = (n) => ({ mfr: `_TZE284_aaaa000${n}`, pid: 'TS0046',
    action: 'integrate', level: 'L1', driver: 'button_wireless_6',
    reasons: ['x'], evidence: [], lead: {} });
  const capped = H.applyRunCap([mk(1), mk(2), mk(3)], 2);
  assert.equal(capped.filter((d) => d.action === 'integrate').length, 2);
  assert.equal(capped[2].action, 'park');
  assert.equal(capped[2].level, 'run-cap');
  assert.equal(capped[2].retry, true);
});

test('P3619 ledger merge is idempotent and resolves integrated couples', () => {
  const parked = { mfr: '_TZE284_z7a2jmyy', pid: 'TS0046', action: 'park',
    level: 'absent', retry: true, reasons: ['absent'], evidence: [], lead: {} };
  const once = H.mergeLedger(null, [parked], '2026-12-16T08:00:00.000Z');
  const twice = H.mergeLedger(once, [parked], '2026-12-17T08:00:00.000Z');
  assert.equal(twice.entries.length, 1);
  assert.equal(twice.entries[0].count, 2);
  assert.equal(twice.entries[0].firstSeen, '2026-12-16T08:00:00.000Z');
  const resolved = H.mergeLedger(twice,
    [{ ...parked, action: 'integrate', level: 'L1' }], '2026-12-18T08:00:00.000Z');
  assert.equal(resolved.entries.length, 0);
  assert.equal(H.retryLeadsFromLedger(twice).length, 1);
});

test('P3619 applyIntegrations is additive and idempotent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-p3619-'));
  const write = (rel, doc) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(doc, null, 2) + '\n');
  };
  write('drivers/button_wireless_6/driver.compose.json', DRIVERS[0].compose);
  write('config/architecture/publish-sacred-keep-couples.json', { couples: [] });
  write('data/leads/reported-couples.json', { couples: [] });
  const decision = { mfr: '_TZE284_abcd1234', pid: 'TS0046', action: 'integrate',
    level: 'L1', driver: 'button_wireless_6', reasons: ['fixture'],
    evidence: [{ source: 'zigbee2mqtt' }], lead: { topic: 140352, post: 2301 } };
  const first = H.applyIntegrations(root, [decision], INDEX);
  assert.equal(first.length, 3);
  const compose = JSON.parse(fs.readFileSync(
    path.join(root, 'drivers/button_wireless_6/driver.compose.json'), 'utf8'));
  assert.ok(compose.zigbee.manufacturerName.includes('_TZE284_abcd1234'));
  assert.ok(compose.zigbee.manufacturerName.includes('_TZ3000_nrfkrgf4'),
    'existing couples are never removed');
  const second = H.applyIntegrations(root, [decision], INDEX);
  assert.equal(second.length, 0, 're-run has no effect');
  fs.rmSync(root, { recursive: true, force: true });
});

test('P3619 PR body cites crossed sources with pinned links', () => {
  const evidence = H.mergeEvidence([H.parseZhcTuya(ZHC_FIXTURE)]);
  const d = H.decide({ mfr: '_TZE284_abcd1234', pid: 'TS0046', status: 'missing',
    url: 'https://community.homey.app/t/x/140352/2301', author: 'someone' }, INDEX, evidence);
  const body = H.buildPrBody([d], { zhc: { sha: 'b4e2767fa047773d9bbc071c21c955e92777c8c5' } });
  assert.match(body, /token-free/);
  assert.match(body, /zigbee-herdsman-converters\/blob\/b4e2767/);
  assert.match(body, /button_wireless_6/);
  assert.match(body, /#557 stays open/);
});

test('P3621 zhc scan covers every src/devices/*.ts vendor file, not only tuya.ts', () => {
  const neoFixture = `
    {
        fingerprint: tuya.fingerprint("TS0601", [
            "_TZE204_z7a2jmyy",
            "_TZE284_z7a2jmyy",
        ]),
        model: "NAS-WV03B",
        vendor: "NEO",
        description: "Smart sprinkler timer with measurements",
        exposes: [e.switch(), e.battery()],
    },
`;
  const evidence = H.parseZhcDevices([
    { name: 'tuya.ts', text: ZHC_FIXTURE },
    { name: 'neo.ts', text: neoFixture },
  ]);
  const valve = evidence.get('_tze284_z7a2jmyy');
  assert.ok(valve && valve.length === 1, 'neo.ts couple found');
  assert.equal(valve[0].pid, 'TS0601');
  assert.equal(valve[0].model, 'NAS-WV03B');
  assert.match(valve[0].ref, /^src\/devices\/neo\.ts#L\d+$/);
  assert.ok(evidence.get('_tze284_abcd1234'), 'tuya.ts couple still found');
});

test('P3621 cross-product lead already covered under another pid resolves as skip', () => {
  const drivers = [
    { id: 'water_valve_smart', compose: { class: 'switch', capabilities: ['onoff'],
      zigbee: { manufacturerName: ['_TZE284_z7a2jmyy'], productId: ['TS0601'] } } },
    { id: 'button_wireless_6', compose: { class: 'button', capabilities: ['button.1'],
      zigbee: { manufacturerName: ['_TZ3000_nrfkrgf4'], productId: ['TS0046'] } } },
  ];
  const index = H.indexDrivers(drivers);
  const evidence = H.parseZhcDevices([{ name: 'neo.ts', text:
    'fingerprint: tuya.fingerprint("TS0601", ["_TZE284_z7a2jmyy"]), model: "NAS-WV03B", description: "Smart sprinkler timer", exposes: [e.switch()]' }]);
  const d = H.decide({ mfr: '_TZE284_z7a2jmyy', pid: 'TS0046' }, index, evidence);
  assert.equal(d.action, 'skip');
  assert.equal(d.level, 'already-covered-other-pid');
  assert.equal(d.driver, 'water_valve_smart');
  // Ledger: the parked cross-product entry leaves on skip.
  const ledger = { version: 1, entries: [{ mfr: '_TZE284_z7a2jmyy', pid: 'TS0046',
    level: 'absent', retry: true, reasons: [], evidence: [], lead: {}, count: 1 }] };
  const merged = H.mergeLedger(ledger, [d], '2026-12-16T18:40:00.000Z');
  assert.equal(merged.entries.length, 0);
});

test('P3621 exact-couple evidence still wins over the cross-product skip', () => {
  const drivers = [
    { id: 'water_valve_smart', compose: { class: 'switch', capabilities: ['onoff'],
      zigbee: { manufacturerName: ['_TZE284_z7a2jmyy'], productId: ['TS0601'] } } },
  ];
  const index = H.indexDrivers(drivers);
  const evidence = H.parseZhcDevices([{ name: 'tuya.ts', text:
    'fingerprint: tuya.fingerprint("TS0046", ["_TZE284_z7a2jmyy"]), model: "TS0046_remote", description: "6 button remote control", exposes: [e.action(["1_single"])]' }]);
  const d = H.decide({ mfr: '_TZE284_z7a2jmyy', pid: 'TS0046' }, index, evidence);
  assert.notEqual(d.level, 'already-covered-other-pid');
});

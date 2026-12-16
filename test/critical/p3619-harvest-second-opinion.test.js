'use strict';
/**
 * P3619 - harvest second opinion (free LLM layer) anti-regression locks.
 * Mocked model responses only: no network in tests. The deterministic
 * token-free path stays the decision maker; the opinion is advisory and
 * promotion requires every deterministic guard to pass.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const H = require('../../scripts/autonomy/harvest-autointegrate');
const S = require('../../scripts/autonomy/harvest-second-opinion');

const INDEX = H.indexDrivers([
  { id: 'button_wireless_6', compose: { class: 'button', capabilities: [],
    zigbee: { manufacturerName: ['_TZ3000_nrfkrgf4'], productId: ['TS0046'] } } },
  { id: 'button_wireless_6_alt', compose: { class: 'button', capabilities: [],
    zigbee: { manufacturerName: [], productId: ['TS0046'] } } },
  { id: 'climate_sensor', compose: { class: 'sensor', capabilities: [],
    zigbee: { manufacturerName: [], productId: ['TS0601'] } } },
]);

const AMBIGUOUS = {
  mfr: '_TZE284_abcd1234', pid: 'TS0046', action: 'park',
  level: 'ambiguous-driver', driver: null, retry: true,
  reasons: ['several compatible drivers declare TS0046'],
  evidence: [{ source: 'zigbee2mqtt', pid: 'TS0046', model: 'TS0046_remote',
    description: '6 button remote control', typeTags: ['button'],
    ref: 'src/devices/tuya.ts#L1' }],
  lead: {},
};

test('P3619 second opinion: conflict and absent are never eligible', () => {
  assert.equal(S.isEligible({ action: 'park', level: 'conflict' }), false);
  assert.equal(S.isEligible({ action: 'park', level: 'absent' }), false);
  assert.equal(S.isEligible({ action: 'park', level: 'no-driver' }), false);
  assert.equal(S.isEligible(AMBIGUOUS), true);
  assert.equal(S.isEligible({ action: 'integrate', level: 'L1' }), false);
});

test('P3619 second opinion: strict parsing, malformed output discarded', () => {
  assert.equal(S.parseOpinion('no json here'), null);
  assert.equal(S.parseOpinion('{"driver":"x","confidence":2}'), null);
  assert.equal(S.parseOpinion('{"driver":"x"}'), null);
  const ok = S.parseOpinion('prefix {"driver":"button_wireless_6","deviceType":"remote","confidence":0.9,"justification":"Z2M says 6 button remote"} suffix');
  assert.equal(ok.driver, 'button_wireless_6');
  assert.equal(ok.confidence, 0.9);
});

test('P3619 second opinion: promotion only when every guard passes', () => {
  const good = { driver: 'button_wireless_6', deviceType: 'remote',
    confidence: 0.9, justification: 'Z2M description matches' };
  const promoted = S.applyOpinion(AMBIGUOUS, good, INDEX, 'github-models');
  assert.equal(promoted.action, 'integrate');
  assert.equal(promoted.level, 'L3');
  assert.equal(promoted.secondOpinion.provider, 'github-models');

  const hallucinated = { ...good, driver: 'climate_sensor' };
  const kept1 = S.applyOpinion(AMBIGUOUS, hallucinated, INDEX, 'github-models');
  assert.equal(kept1.action, 'park', 'driver not declaring the pid never promotes');
  assert.ok(kept1.secondOpinion, 'opinion still traced in the ledger');

  const unsure = { ...good, confidence: 0.5 };
  const kept2 = S.applyOpinion(AMBIGUOUS, unsure, INDEX, 'ollama-local');
  assert.equal(kept2.action, 'park', 'low confidence never promotes');

  const none = S.applyOpinion(AMBIGUOUS, null, INDEX, 'none');
  assert.equal(none.action, 'park', 'provider unavailable = clean parking');
  assert.equal(none.secondOpinion, null);
});

test('P3619 second opinion: disagreement with sources stays parked', () => {
  const conflicted = { ...AMBIGUOUS, evidence: [
    { source: 'zigbee2mqtt', pid: 'TS0601', model: 'x',
      description: 'presence sensor', typeTags: ['presence'], ref: 'r' },
  ] };
  const opinion = { driver: 'button_wireless_6', deviceType: 'remote',
    confidence: 0.95, justification: 'guess' };
  const kept = S.applyOpinion(conflicted, opinion, INDEX, 'github-models');
  assert.equal(kept.action, 'park');
});

test('P3619 second opinion: pass is bounded and skips ineligible leads', async () => {
  let calls = 0;
  const ask = async () => {
    calls += 1;
    return { opinion: { driver: 'button_wireless_6', deviceType: 'remote',
      confidence: 0.9, justification: 'mock' }, provider: 'mock' };
  };
  const decisions = [
    AMBIGUOUS,
    { ...AMBIGUOUS, mfr: '_TZE284_gnpflcoq', level: 'conflict' },
    { ...AMBIGUOUS, mfr: '_TZE284_z7a2jmyy', level: 'absent' },
  ];
  const out = await S.secondOpinionPass(decisions, INDEX, ask);
  assert.equal(calls, 1, 'only the ambiguous lead is sent to the model');
  assert.equal(out[0].action, 'integrate');
  assert.equal(out[1].action, 'park');
  assert.equal(out[2].action, 'park');
});

test('P3619 second opinion: prompt cites evidence, bounds candidates', () => {
  const prompt = S.buildPrompt(AMBIGUOUS, S.candidateDrivers(AMBIGUOUS, INDEX));
  assert.match(prompt, /_TZE284_abcd1234/);
  assert.match(prompt, /6 button remote control/);
  assert.match(prompt, /button_wireless_6, button_wireless_6_alt/);
  assert.match(prompt, /Never invent a fingerprint/);
});

test('P3619 second opinion: ollama path speaks plain HTTP on loopback', async () => {
  // Regression lock: the local Ollama endpoint is http://127.0.0.1:11434.
  // Routing it through https.request never connects, so the failover
  // silently never fired. Serve a fixture Ollama response on loopback
  // (no external network) and require a parsed opinion back.
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      assert.equal(req.url, '/api/generate');
      const sent = JSON.parse(body);
      assert.equal(sent.model, 'qwen2.5:1.5b');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        response: JSON.stringify({
          driver: 'button_wireless_6', deviceType: 'remote',
          confidence: 0.9, justification: 'fixture ollama answer',
        }),
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const opinion = await S.ollamaOpinion('prompt', {
      HARVEST_OLLAMA: '1',
      HARVEST_OLLAMA_URL: `http://127.0.0.1:${port}`,
      HARVEST_OLLAMA_MODEL: 'qwen2.5:1.5b',
    });
    assert.ok(opinion, 'opinion parsed from local HTTP Ollama fixture');
    assert.equal(opinion.driver, 'button_wireless_6');
    assert.equal(opinion.confidence, 0.9);
    const off = await S.ollamaOpinion('prompt', {
      HARVEST_OLLAMA: '0',
      HARVEST_OLLAMA_URL: `http://127.0.0.1:${port}`,
    });
    assert.equal(off, null, 'opt-in variable off = no local model call');
  } finally {
    server.close();
  }
});

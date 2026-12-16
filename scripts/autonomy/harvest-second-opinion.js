#!/usr/bin/env node
'use strict';
/**
 * harvest-second-opinion.js - free LLM second opinion for ambiguous
 * harvest leads (P3619, optional layer).
 *
 * The main path stays token-free and deterministic
 * (harvest-autointegrate.js: Zigbee2MQTT / ZHA / deCONZ / Blakadder
 * cross-check). This layer only classifies leads the deterministic
 * cross-check left ambiguous, by order of preference:
 *   1. GitHub Models via the workflow GITHUB_TOKEN (permission
 *      models: read, no extra secret, free tier limits).
 *   2. Failover: small local model in the runner (Ollama on CPU,
 *      Qwen2.5 1.5B/3B preferred - Apache-2.0) when enabled by repo
 *      variable - edge, zero key, zero cost.
 *   3. Otherwise: clean parking in the ledger, as before.
 *
 * GitHub Actions compliance (Additional Products and Features terms,
 * Actions section): this runs only to classify a handful of ambiguous
 * device leads for integration into this repository's own app - directly
 * related to producing the project, bounded (opt-in variable, off by
 * default, only when ambiguous leads exist, per-run cap, hard step
 * timeouts), never offered as a service to third parties, no mining, no
 * remote desktop, no disproportionate load.
 *
 * Guardrails (non-negotiable):
 *   - LLM output never merges alone. It only adds a traced opinion to
 *     the PR / ledger; deterministic gates and required checks decide.
 *   - Promotion of a parked lead requires ALL of: eligible park level
 *     (ambiguous-driver or insufficient-evidence), proposed driver
 *     declares the pid, class compatible with source type evidence,
 *     no source conflict, high stated confidence. The integration then
 *     goes through the exact same PR + gates path as L1/L2.
 *   - Disagreement between the opinion and the sources: lead stays
 *     parked for the agent layer, opinion recorded.
 *   - conflict / absent leads are never sent to the LLM (nothing to
 *     cite; a guess would risk inventing a couple - constitution R6).
 *   - No paid API key, no secret for Dylan to create on the default
 *     path. Optional providers needing a secret (Hugging Face, Groq,
 *     Cloudflare) are documented in INSTALL.md, disabled by default,
 *     and intentionally not implemented here.
 *
 * Tests mock the model responses: no network in tests. Network happens
 * only in CLI mode, only for eligible leads, bounded per run.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const H = require('./harvest-autointegrate');

const ELIGIBLE_LEVELS = ['ambiguous-driver', 'insufficient-evidence'];
const MAX_OPINIONS_PER_RUN = 10;

function isEligible(decision) {
  return !!decision && decision.action === 'park' &&
    ELIGIBLE_LEVELS.includes(decision.level);
}

/** Candidate drivers the opinion may choose from (deterministic bound). */
function candidateDrivers(decision, index) {
  const pidDrivers = index.pidToDrivers.get(String(decision.pid).toLowerCase()) || [];
  const tags = [...new Set((decision.evidence || []).flatMap((e) => e.typeTags || []))];
  const compatible = pidDrivers.filter((id) =>
    H.classCompatible(tags, (index.byId.get(id) || {}).class));
  return compatible.length ? compatible : pidDrivers;
}

function buildPrompt(decision, candidates) {
  const evidence = (decision.evidence || []).map((e) =>
    `- ${e.source}: pid=${e.pid || 'n/a'} model=${e.model || 'n/a'} ` +
    `description="${e.description || ''}" typeTags=[${(e.typeTags || []).join(', ')}] ref=${e.ref}`
  ).join('\n') || '- (no source evidence)';
  return [
    'You classify one Zigbee device fingerprint for a Homey app.',
    'Answer with a single JSON object only, no markdown, schema:',
    '{"driver": "<one candidate driver id or null>", "deviceType": "<short type>",',
    ' "confidence": <0..1>, "justification": "<one sentence citing the evidence>"}',
    'Rules: choose only from the candidate drivers; if the evidence does not',
    'support a choice, return driver null. Never invent a fingerprint.',
    '',
    `Couple: manufacturerName=${decision.mfr} productId=${decision.pid}`,
    `Deterministic park reason: ${(decision.reasons || [])[0] || ''}`,
    'Source evidence:',
    evidence,
    `Candidate drivers (declare this productId): ${candidates.join(', ') || '(none)'}`,
  ].join('\n');
}

/** Strict opinion parsing: anything malformed is discarded, never guessed. */
function parseOpinion(text) {
  if (!text || typeof text !== 'string') { return null; }
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) { return null; }
  let doc;
  try { doc = JSON.parse(match[0]); } catch { return null; }
  const driver = typeof doc.driver === 'string' && doc.driver ? doc.driver : null;
  const confidence = Number(doc.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) { return null; }
  return {
    driver,
    deviceType: typeof doc.deviceType === 'string' ? doc.deviceType.slice(0, 80) : '',
    confidence,
    justification: typeof doc.justification === 'string'
      ? doc.justification.slice(0, 300) : '',
  };
}

/**
 * Apply one opinion to one decision. Pure. Returns a new decision:
 * promoted to integrate (level L3) only when every deterministic guard
 * passes; otherwise stays parked with the opinion traced.
 */
function applyOpinion(decision, opinion, index, provider) {
  const traced = { ...decision, secondOpinion: opinion
    ? { ...opinion, provider } : null };
  if (!isEligible(decision) || !opinion || !opinion.driver) { return traced; }
  const candidates = candidateDrivers(decision, index);
  const tags = [...new Set((decision.evidence || []).flatMap((e) => e.typeTags || []))];
  const driverEntry = index.byId.get(opinion.driver);
  const guards = {
    candidate: candidates.includes(opinion.driver),
    declaresPid: !!driverEntry &&
      driverEntry.pids.some((p) => p.toLowerCase() === String(decision.pid).toLowerCase()),
    classOk: !!driverEntry && (!tags.length || H.classCompatible(tags, driverEntry.class)),
    confident: opinion.confidence >= 0.8,
    noConflict: !(decision.evidence || []).some(
      (e) => e.pid && e.pid.toLowerCase() !== String(decision.pid).toLowerCase()),
  };
  if (Object.values(guards).every(Boolean)) {
    return {
      ...traced, action: 'integrate', level: 'L3', driver: opinion.driver,
      reasons: [`second opinion (${provider}) proposes ${opinion.driver} ` +
        `(confidence ${opinion.confidence}): ${opinion.justification} ` +
        'Deterministic guards passed; gates and required checks still decide.'],
      retry: false,
    };
  }
  return {
    ...traced,
    reasons: [...(decision.reasons || []),
      `second opinion (${provider}) not promoted: guards ${JSON.stringify(guards)}`],
  };
}

// ------------------------------------------------------------- providers
function httpsJson(url, { headers = {}, body = null, timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    const u = new URL(url);
    // Local Ollama is plain HTTP on loopback; GitHub Models is HTTPS.
    // Pick the transport from the URL - https.request to an http://
    // endpoint never connects.
    const transport = u.protocol === 'http:' ? http : https;
    const req = transport.request({
      hostname: u.hostname, port: u.port || undefined,
      path: u.pathname + u.search, method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...headers }, timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* keep null */ }
        resolve({ status: res.statusCode || 0, json });
      });
    });
    req.on('error', () => resolve({ status: 0, json: null }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, json: null }); });
    if (body) { req.write(JSON.stringify(body)); }
    req.end();
  });
}

/** GitHub Models (free tier, workflow GITHUB_TOKEN, models: read). */
async function githubModelsOpinion(prompt, env = process.env) {
  const token = env.GITHUB_TOKEN || '';
  if (!token) { return null; }
  const endpoint = env.HARVEST_MODELS_ENDPOINT ||
    'https://models.github.ai/inference/chat/completions';
  const model = env.HARVEST_MODELS_MODEL || 'openai/gpt-4o-mini';
  const r = await httpsJson(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
    body: {
      model, temperature: 0, max_tokens: 300,
      messages: [
        { role: 'system', content: 'You output only the requested JSON object.' },
        { role: 'user', content: prompt },
      ],
    },
  });
  if (r.status !== 200 || !r.json) { return null; }
  const text = r.json.choices && r.json.choices[0] &&
    r.json.choices[0].message && r.json.choices[0].message.content;
  return parseOpinion(text || '');
}

/** Local Ollama failover (edge, zero key). Only when explicitly enabled. */
async function ollamaOpinion(prompt, env = process.env) {
  if (env.HARVEST_OLLAMA !== '1') { return null; }
  const base = env.HARVEST_OLLAMA_URL || 'http://127.0.0.1:11434';
  const model = env.HARVEST_OLLAMA_MODEL || 'qwen2.5:1.5b';
  const r = await httpsJson(`${base}/api/generate`, {
    body: { model, prompt, stream: false, format: 'json',
      options: { temperature: 0, num_predict: 300 } },
    timeoutMs: 120000,
  }).catch(() => ({ status: 0, json: null }));
  if (r.status !== 200 || !r.json) { return null; }
  return parseOpinion(r.json.response || '');
}

/**
 * Second-opinion pass over decisions. `ask(prompt)` is injectable for
 * tests; default chain is GitHub Models then Ollama then clean parking.
 */
async function secondOpinionPass(decisions, index, ask) {
  const askFn = ask || (async (prompt) => {
    const gh = await githubModelsOpinion(prompt);
    if (gh) { return { opinion: gh, provider: 'github-models' }; }
    const local = await ollamaOpinion(prompt);
    if (local) { return { opinion: local, provider: 'ollama-local' }; }
    return { opinion: null, provider: 'none' };
  });
  const out = [];
  let used = 0;
  for (const decision of decisions || []) {
    if (!isEligible(decision) || used >= MAX_OPINIONS_PER_RUN) {
      out.push(decision);
      continue;
    }
    used += 1;
    const candidates = candidateDrivers(decision, index);
    const { opinion, provider } = await askFn(buildPrompt(decision, candidates));
    out.push(applyOpinion(decision, opinion, index, provider));
  }
  return out;
}

// ------------------------------------------------------------------- CLI
function argvOpt(k, d) {
  const a = process.argv.find((x) => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : d;
}

async function main() {
  const root = path.resolve(argvOpt('root', process.cwd()));
  const decisionsPath = path.resolve(argvOpt('decisions', ''));
  const outPath = path.resolve(argvOpt('out', decisionsPath));
  const summary = JSON.parse(fs.readFileSync(decisionsPath, 'utf8'));
  const index = H.loadDriverIndex(root);
  // Decisions in the summary are projections; rebuild lead shells so the
  // apply step downstream keeps topic/post/url when present.
  const decisions = (summary.decisions || []).map((d) => ({
    ...d, lead: d.lead || {},
  }));
  const updated = await secondOpinionPass(decisions, index);
  summary.decisions = updated.map((d) => ({
    mfr: d.mfr, pid: d.pid, action: d.action, level: d.level,
    driver: d.driver, reasons: d.reasons, retry: !!d.retry,
    evidence: d.evidence, lead: d.lead, secondOpinion: d.secondOpinion || null,
  }));
  summary.integrate = updated.filter((d) => d.action === 'integrate').length;
  summary.park = updated.filter((d) => d.action === 'park').length;
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
  process.stdout.write(JSON.stringify({
    eligible: decisions.filter(isEligible).length,
    promoted: updated.filter((d) => d.level === 'L3').length,
    integrate: summary.integrate, park: summary.park,
  }) + '\n');
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(String(err && err.stack || err) + '\n');
    process.exitCode = 1;
  });
}

module.exports = {
  ELIGIBLE_LEVELS, MAX_OPINIONS_PER_RUN, isEligible, candidateDrivers,
  buildPrompt, parseOpinion, applyOpinion, secondOpinionPass,
  githubModelsOpinion, ollamaOpinion,
};

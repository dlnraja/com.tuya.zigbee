'use strict';

/**
 * P3581 BayesianEvidenceFuser - naive-Bayes fusion of independent evidence channels into a
 * calibrated posterior per (capability, divisor) hypothesis, with full explainability.
 *
 *   log-odds(h) = log(base posterior from DpHypothesisClassifier: prior x datatype x range x context)
 *              + log LR_catalog   (sibling family vote, CatalogSimilarityMatcher: 1 + 6 p on match)
 *              + log LR_physics   (cross-DP coherence: P ~ V x I within 25 %, battery never jumps up)
 *              + log LR_model     (user feedback of the SAME manufacturerName + modelId: confirm x20,
 *                                  reject x0.02)
 *   posterior(h) = softmax over hypotheses (sums to 1).
 * Independence is an approximation (naive Bayes); LRs are capped (0.02 .. 20) so no single channel
 * can force a write alone except explicit user feedback. Pure functions, never throws.
 */

const LR_MIN = 0.02;
const LR_MAX = 20;

function clampLr(x) { return Math.min(LR_MAX, Math.max(LR_MIN, x)); }

/** Physics LR for one hypothesis given current device values (Homey units). */
function physicsLr(h, s, values) {
  const reasons = [];
  let lr = 1;
  const v = values || {};
  if (s && s.last !== null && s.last !== undefined && h.divisor) {
    const x = s.last / h.divisor;
    const V = Number(v.measure_voltage); const I = Number(v.measure_current); const P = Number(v.measure_power);
    const close = (a, b) => Math.abs(a - b) <= Math.max(5, 0.25 * Math.abs(b));
    if (h.capability === 'measure_power' && V > 0 && I > 0) { if (close(x, V * I)) { lr *= 4; reasons.push('P ~ V x I'); } else { lr *= 0.3; reasons.push('P != V x I'); } }
    if (h.capability === 'measure_current' && V > 0 && P > 5) { if (close(x * V, P)) { lr *= 4; reasons.push('V x I ~ P'); } else { lr *= 0.3; reasons.push('V x I != P'); } }
    if (h.capability === 'measure_voltage' && I > 0 && P > 5) { if (close(x * I, P)) { lr *= 4; reasons.push('V x I ~ P'); } else { lr *= 0.3; reasons.push('V x I != P'); } }
    if (h.capability === 'measure_battery' && s.prev !== null && s.prev !== undefined && (s.last - s.prev) / h.divisor > 15) { lr *= 0.4; reasons.push('battery jumped up'); }
  }
  return { lr: clampLr(lr), reasons };
}

/**
 * ranked: classifier output [{capability, divisor, posterior, applicable}]
 * ev: { stats, catalogHint, values, modelPrior: { capability, divisor, verdict } | [] }
 * @returns [{ capability, divisor, applicable, posterior, reasons[], evidenceSources[] }] best first
 */
function fuse(ranked, ev = {}) {
  const out = [];
  const priors = Array.isArray(ev.modelPrior) ? ev.modelPrior : ev.modelPrior ? [ev.modelPrior] : [];
  for (const h of ranked || []) {
    const reasons = [...h.evidence || []];
    const sources = ['classifier'];
    let lo = Math.log(Math.max(1e-6, h.posterior));
    const c = ev.catalogHint;
    if (c && c.capability) {
      if (c.capability === h.capability && c.divisor === h.divisor) { const lr = clampLr(1 + 6 * c.p); lo += Math.log(lr); reasons.push(`siblings agree (p ${  c.p  }, ${  c.siblings  } profiles)`); sources.push('catalog-siblings'); }
      else if (c.capability === h.capability) { lo += Math.log(clampLr(1 + 2 * c.p)); reasons.push('siblings: same cap, other scale'); sources.push('catalog-siblings'); }
      else if (c.p >= 0.5) { lo += Math.log(0.5); reasons.push('siblings disagree'); sources.push('catalog-siblings'); }
    }
    const ph = physicsLr(h, ev.stats, ev.values);
    if (ph.reasons.length) { lo += Math.log(ph.lr); reasons.push(...ph.reasons); sources.push('physics'); }
    for (const mp of priors) {
      if (!mp || mp.capability !== h.capability) { continue; }
      if (mp.divisor && mp.divisor !== h.divisor) { continue; }
      lo += Math.log(mp.verdict === 'reject' ? LR_MIN : LR_MAX);
      reasons.push(`model feedback ${  mp.verdict}`); sources.push('user-model-prior');
    }
    out.push({ capability: h.capability, divisor: h.divisor, applicable: h.applicable, lo, reasons, evidenceSources: sources });
  }
  const m = Math.max(...out.map((x) => x.lo), -Infinity);
  const z = out.reduce((a, x) => a + Math.exp(x.lo - m), 0) || 1;
  for (const x of out) { x.posterior = Math.round((Math.exp(x.lo - m) / z) * 1000) / 1000; delete x.lo; }
  return out.sort((a, b) => b.posterior - a.posterior);
}

module.exports = { fuse, physicsLr, LR_MIN, LR_MAX };

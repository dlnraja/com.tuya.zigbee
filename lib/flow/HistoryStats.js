'use strict';

/**
 * P3572 - window statistics for the "Retrieve historical capability value" action (P2687).
 * Idea: Device Capabilities (Arie J. Godschalk, topic 43287) Insights/"has been" cards; clean-room, MIT.
 * Source is the app's in-memory capability ring (FeatureFlowCards.storeCapabilityHistory): SDK3
 * ManagerInsights only reads this app's own logs, device logs need homey:manager:api (not requested).
 * Pure: history = [{ ts, value }] oldest first.
 */

function round3(n) { return Math.round(n * 1000) / 1000; }

function historyStats(history, minutes, now) {
  const list = Array.isArray(history) ? history : [];
  const from = Number(minutes) > 0 ? now - (Number(minutes) * 60000) : -Infinity;
  const win = list.filter((e) => e && typeof e.ts === 'number' && e.ts >= from && e.ts <= now);
  const toNum = (v) => {
    if (typeof v === 'boolean') {return v ? 1 : 0;}
    return Number(v);
  };
  const nums = win.map((e) => toNum(e.value)).filter((n) => Number.isFinite(n));
  let changes = 0;
  for (let i = 1; i < win.length; i++) {if (win[i].value !== win[i - 1].value) {changes++;}}
  const last = list.length ? list[list.length - 1] : null;
  const out = {
    min: 0, max: 0, avg: 0, samples: nums.length, changes,
    seconds_since_change: last && typeof last.ts === 'number' ? Math.max(0, Math.floor((now - last.ts) / 1000)) : -1,
  };
  if (nums.length) {
    out.min = round3(Math.min(...nums));
    out.max = round3(Math.max(...nums));
    out.avg = round3(nums.reduce((a, b) => a + b, 0) / nums.length);
  }
  return out;
}

module.exports = { historyStats };

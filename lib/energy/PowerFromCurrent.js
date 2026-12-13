'use strict';

/**
 * PowerFromCurrent - P3595 (issue #559, _TZ3210_w0qqde0g / TS011F, Haozee HT-SP-ZB-01).
 *
 * WHY: the plug reports rmsVoltage and rmsCurrent but its activePower attribute can stay at 0 under load
 * (user: 0 W for hours while A moved and the kWh counter rose). zhc tuya.ts TS011F_electrical_measurement
 * already treats a power of 0 as suspect and forces power 0 when the current is 0 (Koenkk/zigbee2mqtt#16709,
 * discussion 19680); Koenkk/zigbee2mqtt#13222 shows the same "A and V reported, W = 0" firmware symptom on
 * other TS011F plugs. This tracker derives W = V x A x PF from the plug's own fresh readings.
 *
 * Pure state tracker: no timers, no device access, no imports (works whether or not P3593 is present).
 * PF is 1 unless the device reports powerFactor (0x0510, int8 percent).
 *
 * Priority (enforced by the caller): real non-zero activePower > calculated > energy-derived average > [EST].
 */

const MIN_CURRENT_A = 0.02; // below this the plug is idle: 0 W (zhc: current 0 => power 0)
const VOLT_MIN = 50;
const VOLT_MAX = 300;
const VOLT_TTL_MS = 60 * 60 * 1000;
const DEFAULT_FRESH_MS = 120 * 1000;
const MIN_FRESH_MS = 30 * 1000;

function num(v) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** powerFactor attribute (int8, percent, may be negative) -> 0..1, or null when absent or implausible */
function normalizePf(raw) {
  const n = num(raw);
  if (n === null) { return null; }
  const a = Math.abs(n);
  const pf = a > 1 ? a / 100 : a;
  return pf > 0 && pf <= 1 ? pf : null;
}

/** W = V x A x PF, one decimal; null on invalid input */
function calcPowerW(volts, amps, pf) {
  const v = num(volts);
  const a = num(amps);
  if (v === null || a === null || v < VOLT_MIN || v > VOLT_MAX || a < 0) { return null; }
  const p = normalizePf(pf);
  return Math.round(v * a * (p === null ? 1 : p) * 10) / 10;
}

/** poll interval setting (seconds): 0 = off, 1..9 -> 10, > 3600 -> 3600, bad input -> default */
function clampPollSeconds(value, dflt = 60) {
  if (value === undefined || value === null || value === '') { return dflt; }
  const n = num(value);
  if (n === null || n < 0) { return dflt; }
  if (n === 0) { return 0; }
  return Math.min(3600, Math.max(10, Math.round(n)));
}

class PowerFromCurrent {
  constructor(now = () => Date.now()) {
    this.now = now;
    this.freshMs = DEFAULT_FRESH_MS;
    this.volts = null;
    this.voltsAt = 0;
    this.amps = null;
    this.ampsAt = 0;
    this.pf = null;
    this.realW = null; // last REAL activePower report (W)
    this.realWAt = 0;
    this.on = null;
  }

  /** fresh window = about 2 x poll interval (never below 30 s; 120 s when polling is off) */
  setPollSeconds(sec) {
    const s = num(sec);
    this.freshMs = s && s > 0 ? Math.max(MIN_FRESH_MS, Math.round(s * 2000)) : DEFAULT_FRESH_MS;
  }

  noteVoltage(v) {
    const n = num(v);
    if (n === null || n < VOLT_MIN || n > VOLT_MAX) { return; }
    this.volts = n;
    this.voltsAt = this.now();
  }

  noteCurrent(a) {
    const n = num(a);
    if (n === null || n < 0) { return; }
    this.amps = n;
    this.ampsAt = this.now();
  }

  notePf(raw) { const p = normalizePf(raw); if (p !== null) { this.pf = p; } }

  noteRealPower(w) {
    const n = num(w);
    if (n === null) { return; }
    this.realW = n;
    this.realWAt = this.now();
  }

  noteOnOff(on) { this.on = on === true ? true : on === false ? false : null; }

  currentFresh() { return this.amps !== null && this.now() - this.ampsAt <= this.freshMs; }
  realPowerFresh() { return this.realW !== null && this.now() - this.realWAt <= this.freshMs; }
  voltageKnown() { return this.volts !== null && this.now() - this.voltsAt <= VOLT_TTL_MS; }

  /** a fresh real activePower above zero: it always wins */
  realPowerWins() { return this.realPowerFresh() && this.realW > 0; }

  /** fresh current reading at (or under) the idle threshold */
  currentIdle() { return this.currentFresh() && this.amps < MIN_CURRENT_A; }

  /** calculated W while ON with a fresh non-idle current and a known voltage; otherwise null */
  derive() {
    if (this.on === false || !this.currentFresh() || this.amps < MIN_CURRENT_A || !this.voltageKnown()) { return null; }
    return calcPowerW(this.volts, this.amps, this.pf);
  }
}

module.exports = { PowerFromCurrent, calcPowerW, normalizePf, clampPollSeconds, MIN_CURRENT_A, DEFAULT_FRESH_MS };

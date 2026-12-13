'use strict';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const INTERVAL_MS = 15 * 60 * 1000;
const DataProvenance = require('../telemetry/DataProvenance');
const DerivedTelemetry = require('../telemetry/DerivedTelemetry'); // P3464
const LocalSmartEnergyLearner = require('../telemetry/LocalSmartEnergyLearner');
const PowerSourceResolver = require('../energy/PowerSourceResolver');
const PowerSelfCalibration = require('../energy/PowerSelfCalibration');
const PCAL_STORE = 'pcal_v1';
const MAX_ACCRUE_GAP_MS = 2 * HOUR_MS; // P3067: cap drift - never invent energy over a long restart/offline gap

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeTimestamp(value) {
  if (!value) {return 0;}
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value === 'number') {
    return value < 10000000000 ? value * 1000 : value;
  }
  return 0;
}

class DeviceTelemetryEstimator {
  constructor(device, options = {}) {
    this.device = device;
    this.options = options;
    this.interval = null;
    this._applyingEstimate = false;
    this._refreshing = false;
  }

  static attach(device, options = {}) {
    if (!device) {return null;}
    if (device.__deviceTelemetryEstimator) {
      return device.__deviceTelemetryEstimator;
    }

    const estimator = new DeviceTelemetryEstimator(device, options);
    device.__deviceTelemetryEstimator = estimator;
    estimator.init().catch(err => estimator._log(`[TELEMETRY] Init failed: ${err.message}`));
    return estimator;
  }

  static async record(device, capability, value, meta = {}) {
    const estimator = DeviceTelemetryEstimator.attach(device);
    if (!estimator) {return false;}
    return estimator.recordCapability(capability, value, meta);
  }

  async init() {
    await this.refresh('init');
    // P2915: destroy() can run while refresh() is awaited (device deleted/uninit during init); without
    // this check the interval was created afterwards, never cleared, and pinned the device forever.
    if (this._destroyedByOwner) {return;}
    const homey = this.device.homey;
    const setIntervalFn = homey?.setInterval?.bind(homey) || setInterval;
    this.interval = setIntervalFn(async () => {
      if (this._isDestroyed()) {return;}
      await this.refresh('periodic');
    }, INTERVAL_MS);
    this.interval?.unref?.();
  }

  destroy() {
    this._destroyedByOwner = true;
    try { DerivedTelemetry.destroy(this.device); } catch (_e) { /* P3464 soft */ }
    if (!this.interval) {return;}
    const homey = this.device.homey;
    const clearIntervalFn = homey?.clearInterval?.bind(homey) || clearInterval;
    clearIntervalFn(this.interval);
    this.interval = null;
  }

  async recordCapability(capability, value, meta = {}) {
    if (!capability || this._isDestroyed()) {return false;}

    // WHY(P2556): normalize origin - measured | estimated | calculated (legacy direct->measured)
    const origin = this._applyingEstimate
      ? DataProvenance.originFromReason(meta.reason || meta.via) || 'estimated'
      : DataProvenance.normalizeOrigin(meta.origin || meta.source) || 'measured';
    const source = DataProvenance.toLegacySource(origin);
    const now = Date.now();
    await this._stampProvenance(capability, origin, meta.reason || meta.via || source);

    // WHY(P3464 / t1102u): derived values (dew point, presence duration) are CALCULATED
    // from measured reports only and written back as origin=calculated (no loop: the
    // derived capability ids never match the inputs).
    if (origin === 'measured' && !this._applyingEstimate) {
      const write = (cap, v, o, r) => this._setCapabilityWithOrigin(cap, v, o, r);
      await DerivedTelemetry.onMeasuredClimate(this.device, capability, value, write, now).catch(() => null);
      await DerivedTelemetry.onMeasuredPresence(this.device, capability, value, write, now).catch(() => null);
    }

    if (capability === 'measure_battery') {
      await this._recordBattery(value, source, now);
    } else if (capability === 'onoff') {
      await this._recordUsage(value, now);
      await this.refresh('onoff');
    } else if (['measure_power', 'measure_current', 'measure_voltage', 'meter_power'].includes(capability)) {
      if (!this._applyingEstimate && isFiniteNumber(value)) {
        await this._setStore(`telemetry_last_${capability}`, value);
        await this._setStore(`telemetry_last_${capability}_at`, now);
        // P2560: local auto-learn when a real power sample arrives while ON
        if (capability === 'measure_power' && DataProvenance.isMeasured(origin)) {
          this._learnCurve(value, now);
          const isOn = this._getCapability('onoff') === true;
          const learner = this._learner();
          await learner.observeMeasuredPower(value, { isOn, now });
          const lastEst = Number(this._getStore('telemetry_estimated_power_w', NaN));
          if (isOn && isFiniteNumber(lastEst) && lastEst > 0.05) {
            await learner.observeEstimateBias(lastEst, value);
          }
        }
      }
    }

    return true;
  }

  /** P3067: fixed 10-bucket per-dim power table (powercalc LUT idea), loaded lazily, persisted <= daily. */
  _pcal() {
    if (!this.__pcal) {
      const saved = this._getStore(PCAL_STORE, null);
      this.__pcal = new PowerSelfCalibration(Array.isArray(saved) ? saved : null);
    }
    return this.__pcal;
  }

  _learnCurve(watts, now) {
    try {
      const onoff = this._getCapability('onoff');
      if (typeof onoff !== 'boolean') {return;}
      const dim = this._getCapability('dim');
      const cal = this._pcal();
      cal.learn({ on: onoff, dim: isFiniteNumber(dim) ? dim : 1, watts });
      const compact = cal.persistIfDue(now);
      if (compact) {this._setStore(PCAL_STORE, compact).catch(() => {});}
    } catch (_e) { /* learning is best effort */ }
  }

  /** Lazy local habit/power learner (P2560) - no cloud AI. */
  _learner() {
    if (!this.__smartLearner) {
      this.__smartLearner = new LocalSmartEnergyLearner(this.device);
    }
    return this.__smartLearner;
  }

  async _stampProvenance(capability, origin, reason) {
    try {
      await DataProvenance.stampProvenance(this.device, capability, origin, {
        reason,
        applyUx: true,
        onChanged: (prev, next) => {
          this._emitSourceChanged(capability, prev, next).catch(() => {});
        },
      });
    } catch (_e) {
      await this._setStore(`telemetry_${capability}_source`, DataProvenance.toLegacySource(origin));
      await this._setStore(`telemetry_${capability}_origin`, DataProvenance.normalizeOrigin(origin) || 'measured');
      await this._setStore(`telemetry_${capability}_updated_at`, Date.now());
    }
  }

  async _emitSourceChanged(capability, prev, next) {
    try {
      const card = this.device.homey?.flow?.getDeviceTriggerCard?.('telemetry_source_changed');
      if (!card || typeof card.trigger !== 'function') {return;}
      const quality = DataProvenance.flowLabelFor
        ? DataProvenance.flowLabelFor(next, 'en')
        : String(next || '');
      await card.trigger(this.device, {
        capability: String(capability),
        previous: String(prev || ''),
        origin: String(next || ''),
        quality_label: String(quality || next || ''),
      }, {}).catch(() => {});
    } catch (_e) { /* soft */ }
  }

  async refresh(reason = 'manual') {
    if (this._refreshing || this._isDestroyed()) {return false;}
    this._refreshing = true;
    try {
      const usage = await this._updateUsageFromCurrentState();
      await this._ensureBattery(reason);
      await this._ensureEnergy(reason, usage);
      await this._setStore('telemetry_last_refresh_at', Date.now());
      await this._setStore('telemetry_last_refresh_reason', reason);
      return true;
    } catch (err) {
      this._log(`[TELEMETRY] Refresh failed: ${err.message}`);
      return false;
    } finally {
      this._refreshing = false;
    }
  }

  async _recordBattery(value, source, now) {
    if (!this._isValidBattery(value)) {
      await this._setStore('telemetry_battery_last_invalid', value);
      await this._setStore('telemetry_battery_last_invalid_at', now);
      return;
    }

    if (source !== 'estimated') {
      const percent = Math.round(clamp(value, 0, 100));
      await this._setStore('telemetry_last_battery_percent', percent);
      await this._setStore('telemetry_last_battery_at', now);
      await this._setStore('last_battery_percentage', percent);
      await this._setStore('telemetry_battery_estimated', false);
      await this._setBatteryStatus(`direct:${percent}%`);
    }
  }

  async _ensureBattery(reason) {
    if (!this._hasCapability('measure_battery')) {return;}

    const current = this._getCapability('measure_battery');
    const currentSource = this._getStore('telemetry_measure_battery_source', null);
    if (this._isValidBattery(current) && currentSource !== 'estimated') {
      await this._recordBattery(current, 'direct', Date.now());
      await this._updateBatteryHealthCaps(current, false);
      return;
    }

    const estimate = this._estimateBattery();
    if (!estimate) {return;}

    await this._setStore('telemetry_battery_estimated', true);
    await this._setStore('telemetry_battery_estimate_reason', estimate.reason);
    await this._setStore('telemetry_estimated_battery_percent', estimate.percent);
    await this._setStore('telemetry_estimated_battery_at', Date.now());

    // v10.6.0 (cross-platform consensus z2m/ZHA): NEVER fabricate a battery
    // percentage out of thin air. A pure default (no real value ever seen)
    // stays in store for diagnostics only - the capability keeps its real
    // state (null -> Homey shows "-" like z2m's sentinel->unknown). Decay
    // estimates anchored on a REAL last-known value remain displayed.
    if (estimate.reason === 'profile-default:no-direct-report') {
      this._log?.(`[TELEMETRY] No real battery ever reported - leaving measure_battery unset (estimate kept in store: ${estimate.percent}%)`);
      return;
    }

    await this._setCapabilityEstimated('measure_battery', estimate.percent, reason);
    await this._setCapabilityEstimated('alarm_battery', estimate.percent <= 20, reason);
    await this._updateBatteryHealthCaps(estimate.percent, true);
  }

  _estimateBattery() {
    const now = Date.now();
    const candidates = [
      ['telemetry_last_battery_percent', 'telemetry_last_battery_at'],
      ['last_battery_percentage', 'last_battery_time'],
      ['last_battery_percentage', 'last_battery_update'],
      ['previous_battery_level', null],
    ];

    for (const [valueKey, timeKey] of candidates) {
      const raw = this._getStore(valueKey, null);
      if (raw === null || raw === undefined || raw === '') {continue;}
      const percent = Number(raw);
      if (!this._isValidBattery(percent)) {continue;}

      const lastAt = normalizeTimestamp(timeKey ? this._getStore(timeKey, 0) : 0);
      const elapsedDays = lastAt ? Math.max(0, (now - lastAt) / DAY_MS) : 0;
      const drain = this._dailyBatteryDrainPercent();
      const cyclePenalty = Math.min(5, this._getUsageCycleCount() * 0.005);
      return {
        percent: Math.round(clamp(percent - (elapsedDays * drain) - cyclePenalty, 1, 100)),
        reason: lastAt ? `last-real:${valueKey}:${Math.round(elapsedDays * 10) / 10}d` : `stored:${valueKey}`,
      };
    }

    const alarmBattery = this._getCapability('alarm_battery');
    if (alarmBattery === true) {
      return { percent: 15, reason: 'alarm_battery:true' };
    }

    const batteryState = String(this._getStore('battery_state', '') || this._getSetting('battery_state') || '').toLowerCase();
    if (batteryState.includes('low')) {return { percent: 15, reason: 'battery_state:low' };}
    if (batteryState.includes('medium')) {return { percent: 55, reason: 'battery_state:medium' };}
    if (batteryState.includes('high') || batteryState.includes('full')) {return { percent: 90, reason: 'battery_state:high' };}

    return { percent: this._defaultBatteryPercent(), reason: 'profile-default:no-direct-report' };
  }

  async _updateBatteryHealthCaps(percent, estimated) {
    if (!this._isValidBattery(percent)) {return;}
    if (this._hasCapability('measure_battery_health')) {
      await this._setCapabilityEstimated('measure_battery_health', Math.round(clamp(percent, 0, 100)), estimated ? 'battery-estimate' : 'battery-direct');
    }
    if (this._hasCapability('measure_battery_cycles')) {
      await this._setCapabilityEstimated('measure_battery_cycles', this._getUsageCycleCount(), 'usage-cycles');
    }
    await this._setBatteryStatus(`${estimated ? 'estimated' : 'direct'}:${Math.round(percent)}%`);
  }

  async _setBatteryStatus(status) {
    await this._setStore('telemetry_battery_status', status);
    if (this._hasCapability('text_battery_status')) {
      await this._setCapabilityEstimated('text_battery_status', status, 'battery-status');
    }
  }

  async _ensureEnergy(reason, usage = null) {
    const energyCaps = ['measure_power', 'measure_current', 'measure_voltage', 'meter_power'];
    if (!energyCaps.some(cap => this._hasCapability(cap))) {return;}
    if (this._isBatteryOnlyDevice()) {return;}

    const now = Date.now();
    usage = usage || await this._updateUsageFromCurrentState(now);
    const power = this._estimatePower();
    const voltage = this._estimateVoltage();
    const current = voltage > 0 ? round(power / voltage, 3) : 0;
    const energy = this._estimateEnergy(power, usage.elapsedMs, now);

    await this._setStore('telemetry_estimated_power_w', power);
    await this._setStore('telemetry_estimated_voltage_v', voltage);
    await this._setStore('telemetry_estimated_current_a', current);
    await this._setStore('telemetry_estimated_meter_power_kwh', energy);
    await this._setStore('estimated_energy', energy);
    await this._publishPowerSource();

    // P2560: habit refresh + next-hour prediction (store only - capability fill stays calculated/estimated)
    try {
      const learner = this._learner();
      await learner.refreshHabitsFromUsage({
        onMs: Number(this._getStore('telemetry_usage_on_ms', 0)) || 0,
        offMs: Number(this._getStore('telemetry_usage_off_ms', 0)) || 0,
      });
      const predKwh = learner.predictNextHourKwh({ powerW: power });
      await this._setStore('telemetry_predicted_next_hour_kwh', predKwh);
      await this._setStore('telemetry_smart_learn_snapshot', learner.snapshot());
    } catch (_e) { /* soft */ }

    if (this._shouldFill('measure_power')) {
      const powerOrigin = this._getStore('telemetry_measure_power_source', null) !== 'estimated'
        && this._isRealNumber(this._getCapability('measure_power'))
        ? 'measured'
        : 'estimated';
      await this._setCapabilityWithOrigin('measure_power', power, powerOrigin, `${reason}:power`);
    }
    if (this._shouldFill('measure_voltage')) {
      const voltOrigin = this._getStore('telemetry_measure_voltage_source', null) !== 'estimated'
        && this._isRealNumber(this._getCapability('measure_voltage'))
        ? 'measured'
        : 'estimated';
      await this._setCapabilityWithOrigin('measure_voltage', voltage, voltOrigin, `${reason}:voltage`);
    }
    if (this._shouldFill('measure_current')) {
      // WHY(P2556): I = P/V is calculated when not a live meter report
      const curOrigin = this._getStore('telemetry_measure_current_source', null) === 'direct'
        || this._getStore('telemetry_measure_current_origin', null) === 'measured'
        ? 'measured'
        : 'calculated';
      await this._setCapabilityWithOrigin(
        'measure_current',
        current,
        curOrigin === 'measured' ? 'measured' : 'calculated',
        `${reason}:from_vi`,
      );
    }
    if (this._shouldFill('meter_power')) {
      // Energy integral of estimated power -> calculated; profile fill -> estimated
      const energyOrigin = /integral|usage|elapsed|accumul/i.test(String(reason))
        ? 'calculated'
        : 'calculated';
      await this._setCapabilityWithOrigin('meter_power', energy, energyOrigin, `${reason}:energy-integral`);
    }
  }

  _estimatePower() {
    const onoff = this._getCapability('onoff');
    const isOn = onoff === true;
    const specW = this._numberSetting(['nominal_power', 'power_estimate_w', 'estimated_power_w'], this._defaultPowerWatts());
    const standby = this._numberSetting(['standby_power', 'standby_power_w'], this._defaultStandbyWatts());
    const directPower = this._getCapability('measure_power');
    const origin = this._getStore('telemetry_measure_power_origin', null)
      || this._getStore('telemetry_measure_power_source', null);

    // Measured-first: live meter wins (never invent over real W)
    if (this._isRealNumber(directPower)
        && this._getStore('telemetry_measure_power_source', null) !== 'estimated'
        && origin !== 'estimated' && origin !== 'predicted'
        && (DataProvenance.isMeasured(origin) || origin === 'direct' || origin == null)) {
      this._powerSource = 'measured';
      return round(Math.max(0, directPower), 2);
    }

    // P3067: calculated P = V x I x PF when the device reports V and I but no W
    const calc = this._calculatedPowerW();
    if (calc !== null) { this._powerSource = 'calculated'; return calc; }

    const userW = this._numberSetting(['nominal_power', 'power_estimate_w', 'estimated_power_w'], NaN);
    if (!(isFiniteNumber(userW) && userW > 0) && (this.__pcal || Array.isArray(this._getStore(PCAL_STORE, null)))) {
      const learned = this._pcal().estimate({ on: isOn, dim: this._getCapability('dim') });
      if (learned !== null) { this._powerSource = 'learned'; return round(learned, 2); }
    }
    this._powerSource = isFiniteNumber(userW) && userW > 0 ? 'user' : 'default';

    // P2560: smart blend - manufacturer/driver ref + dim/color + local EMA habits + bias
    try {
      return this._learner().estimateSmartPowerW({
        isOn,
        standbyW: standby,
        specW,
        driverClass: `${this._deviceClass()} ${this._driverId()} ${this._name()}`,
      });
    } catch (_e) {
      return round(Math.max(0, isOn ? specW : standby), 2);
    }
  }

  _calculatedPowerW() {
    const isReal = (cap) => this._isRealNumber(this._getCapability(cap))
      && this._getStore(`telemetry_${cap}_source`, null) !== 'estimated'
      && this._getStore(`telemetry_${cap}_origin`, null) !== 'estimated';
    if (!isReal('measure_voltage') || !isReal('measure_current')) {return null;}
    const pfCap = this._getCapability('measure_power_factor');
    const pfNorm = pfCap > 1 ? pfCap / 100 : pfCap;
    const pf = isFiniteNumber(pfCap) ? pfNorm : this._numberSetting(['power_factor'], 1);
    return PowerSourceResolver.powerFromVI(this._getCapability('measure_voltage'), this._getCapability('measure_current'), pf);
  }

  /** P3067: read-only "where does this W come from" label (only when the driver declares the setting).
   * The id was energy_source. homey-lib rejects that prefix, so the setting is tuya_energy_source.
   * A device that still has the old key keeps that value until the new key is written. */
  async _publishPowerSource() {
    let src = this._powerSource || 'default';
    try { const F = require('../metering/EstimatedMeteringFleet'); if (F.isEstimating(this.device)) {src = F.LABEL_EST;} } catch (_e) { /* P3593 */ }
    if (this._getStore('telemetry_power_source', null) !== src) {await this._setStore('telemetry_power_source', src);}
    if (typeof this.device.getSetting !== 'function' || typeof this.device.setSettings !== 'function') {
      return;
    }
    try {
      const { migrateSettingKey } = require('../settings/migrateSettingKey');
      await migrateSettingKey(this.device, 'energy_source', 'tuya_energy_source', src);
    } catch (_e) { /* label only */ }
  }

  _estimateVoltage() {
    const directVoltage = this._getCapability('measure_voltage');
    if (this._isRealNumber(directVoltage) && this._getStore('telemetry_measure_voltage_source', null) !== 'estimated'
        && this._getStore('telemetry_measure_voltage_origin', null) !== 'estimated') {
      return round(directVoltage, 1);
    }
    return this._numberSetting(['nominal_voltage', 'voltage_estimate_v'], 230);
  }

  _estimateEnergy(power, elapsedMs, now) {
    const directEnergy = this._getCapability('meter_power');
    const source = this._getStore('telemetry_meter_power_source', null);
    const origin = this._getStore('telemetry_meter_power_origin', null);
    let base = Number(this._getStore('telemetry_estimated_meter_power_kwh', NaN));

    if (this._isRealNumber(directEnergy) && source !== 'estimated' && origin !== 'estimated') {
      base = directEnergy;
    }
    if (!isFiniteNumber(base)) {
      base = Number(this._getStore('estimated_energy', 0)) || 0;
    }

    // P3067: no accrual while unavailable; clamp gaps (restart/offline) so no phantom kWh
    let available = true;
    try { available = typeof this.device.getAvailable === 'function' ? this.device.getAvailable() !== false : true; } catch (_e) { available = true; }
    const safeElapsed = available ? Math.min(Math.max(0, elapsedMs || 0), MAX_ACCRUE_GAP_MS) : 0;
    const delta = power * safeElapsed / HOUR_MS / 1000;
    return round(Math.max(0, base + delta), 4);
  }

  async _updateUsageFromCurrentState(now = Date.now()) {
    const current = this._getCapability('onoff');
    if (typeof current !== 'boolean') {
      return { elapsedMs: 0, state: null };
    }
    return this._recordUsage(current, now);
  }

  async _recordUsage(current, now) {
    if (typeof current !== 'boolean') {
      return { elapsedMs: 0, state: null };
    }

    const lastState = this._getStore('telemetry_usage_last_state', null);
    const lastAt = Number(this._getStore('telemetry_usage_last_at', 0)) || now;
    const elapsedMs = Math.max(0, now - lastAt);

    if (typeof lastState === 'boolean') {
      const bucket = lastState ? 'telemetry_usage_on_ms' : 'telemetry_usage_off_ms';
      await this._setStore(bucket, (Number(this._getStore(bucket, 0)) || 0) + elapsedMs);
      if (lastState !== current) {
        await this._setStore('telemetry_usage_transition_count', this._getUsageTransitionCount() + 1);
        if (current === true) {
          await this._setStore('telemetry_usage_cycle_count', this._getUsageCycleCount() + 1);
        }
      }
    }

    await this._setStore('telemetry_usage_last_state', current);
    await this._setStore('telemetry_usage_last_at', now);
    await this._setStore('telemetry_usage_last_elapsed_ms', elapsedMs);
    return { elapsedMs, state: current };
  }

  _shouldFill(capability) {
    if (!this._hasCapability(capability)) {return false;}
    // WHY(P3593): the fleet estimator owns the metering tiles while its [EST] fallback is active
    if (['measure_power', 'measure_voltage', 'measure_current', 'meter_power'].includes(capability)) {
      try { if (require('../metering/EstimatedMeteringFleet').isEstimating(this.device)) {return false;} } catch (_e) { /* P3593 optional */ }
    }
    // WHY(P2558): measured-first - never fill over a real device report
    const origin = this._getStore(`telemetry_${capability}_origin`, null)
      || this._getStore(`telemetry_${capability}_source`, null);
    if (DataProvenance.isMeasured(origin) || origin === 'direct') {return false;}
    if (this.device._energyRealCaps instanceof Set && this.device._energyRealCaps.has(capability)) {return false;}
    const smart = this.device.smartEnergy;
    if (smart && typeof smart.isAuditComplete === 'function' && !smart.isAuditComplete()) {
      return false;
    }
    if (smart && typeof smart.isRealCapability === 'function' && smart.isRealCapability(capability)) {
      return false;
    }
    const value = this._getCapability(capability);
    if (!this._isRealNumber(value)) {return true;}
    // Refresh soft origins only (estimated / calculated / predicted)
    return DataProvenance.isNonMeasured(origin)
      || origin === 'estimated' || origin === 'calculated' || origin === 'predicted';
  }

  async _setCapabilityEstimated(capability, value, reason) {
    const origin = DataProvenance.originFromReason(reason) || 'estimated';
    return this._setCapabilityWithOrigin(capability, value, origin, reason);
  }

  async _setCapabilityWithOrigin(capability, value, origin, reason) {
    if (!this._hasCapability(capability)) {return false;}
    const current = this._getCapability(capability);
    if (current === value) {
      await this._stampProvenance(capability, origin, reason);
      return true;
    }

    this._applyingEstimate = true;
    try {
      await this._stampProvenance(capability, origin, reason);

      if (typeof this.device.safeSetCapabilityValue === 'function') {
        return await this.device.safeSetCapabilityValue(capability, value, {
          skipThrottle: true,
          forceDedupe: false,
          source: DataProvenance.toLegacySource(origin),
          origin: DataProvenance.normalizeOrigin(origin),
        });
      }
      if (typeof this.device.setCapabilityValue === 'function') {
        await this.device.setCapabilityValue(capability, value);
        return true;
      }
    } catch (err) {
      this._log(`[TELEMETRY] Could not set ${capability}: ${err.message}`);
    } finally {
      this._applyingEstimate = false;
    }
    return false;
  }

  _dailyBatteryDrainPercent() {
    const id = this._driverId();
    const cls = this._deviceClass();
    const text = `${id} ${cls} ${this._name()}`.toLowerCase();

    if (/remote|button|switch|fingerbot/.test(text)) {return 0.03;}
    if (/contact|door|window/.test(text)) {return 0.08;}
    if (/motion|presence|pir/.test(text)) {return 0.12;}
    if (/thermostat|radiator|trv|climate/.test(text)) {return 0.18;}
    if (/soil|water|leak|temp|humid|sensor/.test(text)) {return 0.1;}
    if (/lock|siren/.test(text)) {return 0.22;}
    return 0.08;
  }

  _defaultBatteryPercent() {
    const id = this._driverId();
    const name = this._name();
    if (/button|remote|contact|motion|sensor|soil|temp|humid|lock|thermostat|radiator/i.test(`${id} ${name}`)) {
      return 50;
    }
    return 75;
  }

  _defaultPowerWatts() {
    // v9.0.375: référence produit d'abord (valeurs typiques par driver),
    // heuristiques par classe ensuite.
    const id = this._driverId();
    const def = this._defaultPowerEntry();
    if (def && isFiniteNumber(def.onW) && def.onW > 0) {return def.onW;}
    const ref = this._energyReference();
    if (ref.drivers?.[id]?.nominalW !== undefined && ref.drivers[id].nominalW > 0) {
      return ref.drivers[id].nominalW;
    }
    const cls = this._deviceClass();
    if (ref.classes?.[cls]?.nominalW !== undefined) {return ref.classes[cls].nominalW;}
    const text = `${id} ${cls} ${this._name()}`.toLowerCase();
    if (cls === 'light' || /light|dimmer/.test(text)) {return 9;}
    if (/heater|radiator|thermostat/.test(text)) {return 1200;}
    if (/fan/.test(text)) {return 45;}
    if (/plug|socket|outlet|switch/.test(text)) {return 5;}
    if (/usb/.test(text)) {return 10;}
    return 1;
  }

  /** P3067 (t580u): data/energy/default-power.json - couple > driver rule > class (approximations). */
  _defaultPowerEntry() {
    if (this.__defPower === undefined) {
      try {
        this.__defPower = PowerSourceResolver.defaultFor({
          manufacturerName: this._getSetting('zb_manufacturer_name') || this._getStore('manufacturerName', '') || '',
          productId: this._getSetting('zb_model_id') || this._getStore('modelId', '') || '',
          driverId: this._driverId(),
          deviceClass: this._deviceClass(),
        });
      } catch (_e) { this.__defPower = null; }
    }
    return this.__defPower;
  }

  _defaultStandbyWatts() {
    const def = this._defaultPowerEntry();
    if (def && isFiniteNumber(def.standbyW)) {return def.standbyW;}
    const id = this._driverId();
    const ref = this._energyReference();
    if (ref.drivers?.[id]?.standbyW !== undefined) {return ref.drivers[id].standbyW;}
    const cls = this._deviceClass();
    if (ref.classes?.[cls]?.standbyW !== undefined) {return ref.classes[cls].standbyW;}
    const text = `${id} ${cls} ${this._name()}`.toLowerCase();
    if (/plug|socket|outlet|switch|usb|heater/.test(text)) {return 0.5;}
    return 0;
  }

  _energyReference() {
    // WHY(memory): shared bounded cache instead of a per-instance copy + module-cache pin
    return require('./BoundedJsonCache').shared().getSync(
      require('path').join(__dirname, '..', '..', 'data', 'energy-consumption-reference.json'),
      { drivers: {}, classes: {} },
    );
  }

  _isBatteryOnlyDevice() {
    const powerType = String(this._getStore('power_type', '') || this._getSetting('power_type') || '').toUpperCase();
    if (powerType === 'AC' || powerType === 'MAINS') {return false;}
    if (powerType === 'BATTERY') {return true;}
    return this._hasCapability('measure_battery')
      && !this._hasCapability('measure_power')
      && !this._hasCapability('meter_power')
      && !this._hasCapability('measure_current');
  }

  _numberSetting(keys, fallback) {
    for (const key of keys) {
      const value = Number(this._getSetting(key));
      if (isFiniteNumber(value) && value >= 0) {return value;}
    }
    return fallback;
  }

  _isValidBattery(value) {
    return isFiniteNumber(value) && value >= 0 && value <= 100;
  }

  _isRealNumber(value) {
    return isFiniteNumber(value) && value >= 0;
  }

  _getUsageCycleCount() {
    return Number(this._getStore('telemetry_usage_cycle_count', 0)) || 0;
  }

  _getUsageTransitionCount() {
    return Number(this._getStore('telemetry_usage_transition_count', 0)) || 0;
  }

  _hasCapability(capability) {
    try {
      return !!this.device.hasCapability?.(capability);
    } catch (e) {
      return false;
    }
  }

  _getCapability(capability) {
    try {
      return this.device.getCapabilityValue?.(capability);
    } catch (e) {
      return null;
    }
  }

  _getStore(key, fallback = null) {
    try {
      const value = this.device.getStoreValue?.(key);
      return value === undefined ? fallback : value;
    } catch (e) {
      return fallback;
    }
  }

  async _setStore(key, value) {
    try {
      if (typeof this.device.setStoreValue === 'function') {
        await this.device.setStoreValue(key, value);
      }
    } catch (e) {
      // Store writes are best-effort; capability values remain authoritative.
    }
  }

  _getSetting(key) {
    try {
      return this.device.getSetting?.(key);
    } catch (e) {
      return undefined;
    }
  }

  _driverId() {
    try {
      return this.device.driver?.id || this.device.getDriverId?.() || '';
    } catch (e) {
      return '';
    }
  }

  _deviceClass() {
    try {
      return this.device.getClass?.() || this.device.getDeviceClass?.() || 'other';
    } catch (e) {
      return 'other';
    }
  }

  _name() {
    try {
      return this.device.getName?.() || '';
    } catch (e) {
      return '';
    }
  }

  _isDestroyed() {
    return !!(!this.device || this.device._destroyed || this.device._deleted || this.device.destroyed);
  }

  _log(message) {
    try {
      this.device.log?.(message);
    } catch (e) {
      // Ignore logging failures during teardown.
    }
  }
}

module.exports = DeviceTelemetryEstimator;

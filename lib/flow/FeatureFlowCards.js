'use strict';

/**
 * FeatureFlowCards - Flow Card Registration for Feature Modules
 * v9.1.0
 *
 * Registers run listeners for all flow cards declared in .homeycompose/flow/
 * that correspond to the new feature modules:
 *   - SolarElevation (Adaptive Lighting)
 *   - TransitionEngine (Smooth Transitions)
 *   - EnergyHistoryStore (Energy History)
 *   - TariffCalculator (Tariff Management)
 *   - ScheduleManager (Scheduling)
 *   - ConditionEngine (Condition Evaluation)
 *   - PredictiveHealthEngine (Predictive Health)
 *   - NetworkTopologyCollector (Network Topology)
 *   - VirtualPresenceDetector (Presence Detection)
 *   - P2687 Interaction history (list caps/actions + fleet ring)
 *
 * Instantiated once in app.js onInit(). Non-critical: all handlers are wrapped
 * in try/catch so a failure in one card does not prevent others from registering.
 */

const { isCardDeclared, FanoutLimiter } = require('./FlowCardPresence');
const {
  classifyInteractionKind,
  formatInteractionList,
  pushInteraction,
  interactedRecently,
  listActionableCapabilities,
} = require('./InteractionHistory');

class FeatureFlowCards {
  constructor(homey) {
    this.homey = homey;
    this._solarElevation = null;
    this._transitionEngine = null;
    this._energyHistoryStore = null;
    this._tariffCalculator = null;
    this._scheduleManager = null;
    this._conditionEngine = null;
    this._predictiveHealthEngine = null;
    this._networkTopologyCollector = null;
    this._registered = { triggers: new Set(), conditions: new Set(), actions: new Set() };
  }

  /* ------------------------------------------------------------------ */
  /*  Module instance setters (called after modules are created)         */
  /* ------------------------------------------------------------------ */

  setSolarElevation(instance) { this._solarElevation = instance; }
  setTransitionEngine(instance) { this._transitionEngine = instance; }
  setEnergyHistoryStore(instance) { this._energyHistoryStore = instance; }
  setTariffCalculator(instance) { this._tariffCalculator = instance; }
  setScheduleManager(instance) { this._scheduleManager = instance; }
  setConditionEngine(instance) { this._conditionEngine = instance; }
  setPredictiveHealthEngine(instance) { this._predictiveHealthEngine = instance; }
  setNetworkTopologyCollector(instance) { this._networkTopologyCollector = instance; }

  /** Resolve a device object from its ID across all drivers (lazy cached). */
  _resolveDevice(deviceId) {
    if (!deviceId) { return null; }
    // P2778 + bastien e181504939: miss-rebuild kept, plus 15 min TTL and destroyed-device skip.
    // WHY: the index was built once and never refreshed - new devices were never
    // found and deleted devices stayed referenced (heap). Rebuild on TTL, or on a
    // miss at most once per minute; ignore destroyed devices.
    const now = Date.now();
    const age = now - (this._deviceIndexAt || 0);
    if (this._deviceIndex) {
      const hit = this._deviceIndex.get(deviceId);
      if (hit && !hit._destroyed && age < 15 * 60 * 1000) { return hit; }
      if (age > 60 * 1000) { this._deviceIndex = null; }
    }
    if (!this._deviceIndex) {
      this._deviceIndexAt = Date.now();
      this._deviceIndex = new Map();
      try {
        for (const driver of Object.values(this.homey.drivers.getDrivers())) {
          for (const device of driver.getDevices()) {
            const id = (device.getData && device.getData().id) || device.id;
            if (id) { this._deviceIndex.set(id, device); }
          }
        }
      } catch (_e) { /* non-critical */ }
    }
    const dev = this._deviceIndex.get(deviceId);
    return dev && !dev._destroyed ? dev : null;
  }

  /**
   * WHY: history maps are keyed per device(+capability) and only pruned when the
   * same key is written again - keys of deleted devices / silent capabilities
   * lingered forever. Sweep stale keys every 500 writes (no timer needed).
   */
  _maybeSweepHistory(now) {
    this._historyWrites = (this._historyWrites || 0) + 1;
    if (this._historyWrites % 500 !== 0) { return; }
    const maxAge = Math.max(this._historyMaxAge || 0, this._interactionMaxAge || 0) || 24 * 3600 * 1000;
    for (const map of [this._capabilityHistory, this._deviceInteractionRing]) {
      if (!map) { continue; }
      for (const [key, arr] of map) {
        const last = Array.isArray(arr) && arr.length ? arr[arr.length - 1] : null;
        if (!last || now - (last.ts || 0) > maxAge) { map.delete(key); }
      }
    }
  }
  setAvailabilityManager(instance) { this._availabilityManager = instance; }
  setSensorSuppressionManager(instance) { this._sensorSuppressionManager = instance; }
  setPresenceSimulationManager(instance) { this._presenceSimulationManager = instance; }
  setFeatureFallbackRouter(instance) {
    this._featureFallbackRouter = instance;
    if (instance) {
      instance.onCountdownChange = (device, gang, running, secondsLeft) => {
        try {
          if (!isCardDeclared(this.homey, 'trigger', 'device_timer_changed')) { return; }
          const card = this.homey.flow.getTriggerCard('device_timer_changed');
          const deviceId = (device.getData && device.getData().id) || device.id;
          card?.trigger({ running, minutes_left: Math.ceil(secondsLeft / 60), gang }, { deviceId })?.catch?.(() => {});
        } catch (_e) { /* non-critical */ }
      };
    }
  }
  setCircadianEngine(instance) { this._circadianEngine = instance; }
  setMotionCascadeManager(instance) { this._motionCascadeManager = instance; }
  setHomeModeManager(instance) {
    this._homeModeManager = instance;
    if (this._homeModeManager) {
      this._homeModeManager.on('mode_changed', (data) => {
        try {
          if (!isCardDeclared(this.homey, 'trigger', 'home_mode_changed')) { return; }
          const card = this.homey.flow.getTriggerCard('home_mode_changed');
          card?.trigger({ mode: data.mode, previous_mode: data.previous }, { mode: data.mode })?.catch?.(() => {});
        } catch (_e) { /* non-critical */ }
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Registration                                                       */
  /* ------------------------------------------------------------------ */

  registerAll() {
    this._registerSolarCards();
    this._registerTransitionCards();
    this._registerEnergyCards();
    this._registerTariffCards();
    this._registerScheduleCards();
    this._registerConditionCards();
    this._registerHealthCards();
    this._registerNetworkCards();
    this._registerAvailabilityCards();
    // P2775: generic device cards (threshold, gang, child lock, backlight, motion absence)
    try {
      const { GenericDeviceCards } = require('./GenericDeviceCards');
      this._genericDeviceCards = new GenericDeviceCards(this);
      this._genericDeviceCards.register();
    } catch (e) { this.homey.log('[FEATURE-FLOW] generic device cards skipped:', e.message); }
    // P3490: sustained triggers (stayed active / above / below for X min, once or repeating)
    try {
      const { SustainedValueCards } = require('./SustainedValueCards');
      this._sustainedValueCards = new SustainedValueCards(this);
      this._sustainedValueCards.register();
    } catch (e) { this.homey.log('[FEATURE-FLOW] sustained value cards skipped:', e.message); }
    // P3065: generic value cards for every capability (sub-caps per gang/phase + custom caps)
    try {
      const { CapabilityValueCards } = require('./CapabilityValueCards');
      this._capabilityValueCards = new CapabilityValueCards(this);
      this._capabilityValueCards.register();
    } catch (e) { this.homey.log('[FEATURE-FLOW] capability value cards skipped:', e.message); }
    // P3570: rename any capability of a device (per-device title option; idea Device Capabilities, topic 43287)
    try {
      const { CapabilityTitleCards } = require('./CapabilityTitleCards');
      this._capabilityTitleCards = new CapabilityTitleCards(this);
      this._capabilityTitleCards.register();
    } catch (e) { this.homey.log('[FEATURE-FLOW] capability title cards skipped:', e.message); }
    // P3065 D10: dedicated family cards (alarm_human, frost_protection, power_on_behavior)
    try {
      const { FamilyCapabilityCards } = require('./FamilyCapabilityCards');
      this._familyCapabilityCards = new FamilyCapabilityCards(this);
      this._familyCapabilityCards.register();
    } catch (e) { this.homey.log('[FEATURE-FLOW] family capability cards skipped:', e.message); }
    // P3065 D11 (t576u): adaptive lighting per device (on/off, pause N min, is active, kelvin changed)
    try {
      const { AdaptiveLightingCards } = require('./AdaptiveLightingCards');
      this._adaptiveLightingCards = new AdaptiveLightingCards(this);
      this._adaptiveLightingCards.register();
    } catch (e) { this.homey.log('[FEATURE-FLOW] adaptive lighting cards skipped:', e.message); }
    // P3065 D12 (t575u): raw Scenes-cluster recall trigger (scene number + endpoint)
    try {
      const { SceneRecallCards } = require('./SceneRecallCards');
      this._sceneRecallCards = new SceneRecallCards(this);
      this._sceneRecallCards.register();
    } catch (e) { this.homey.log('[FEATURE-FLOW] scene recall cards skipped:', e.message); }
    // P2777: predictive / smart cards (forecast, anomaly, trend, offline risk)
    try {
      const { PredictiveFlowCards } = require('./PredictiveFlowCards');
      this._predictiveFlowCards = new PredictiveFlowCards(this);
      this._predictiveFlowCards.register();
    } catch (e) { this.homey.log('[FEATURE-FLOW] predictive cards skipped:', e.message); }
    this._registerSensorSuppressionCards();
    this._registerLightAlertCards();
    this._registerPulseAndPresenceSimCards();
    this._registerCircadianCards();
    this._registerMotionCascadeCards();
    this._registerHomeModeCards();
    this._registerCycleCards();
    // VirtualPresenceDetector cards are registered in app.js _registerPresenceFlowCards()
    // but we add the enhanced ones here
    this._registerPresenceCards();

    // v9.2.0: Device Capabilities inspired features (from DC app #43287)
    this._registerDeviceCapabilitiesCards();

    const t = this._registered.triggers.size;
    const c = this._registered.conditions.size;
    const a = this._registered.actions.size;
    this.homey.log(`[FEATURE-FLOW] Registered: ${t} triggers, ${c} conditions, ${a} actions`);
  }

  /* ------------------------------------------------------------------ */
  /*  SolarElevation cards                                               */
  /* ------------------------------------------------------------------ */

  _registerSolarCards() {
    // -- Trigger: Sunrise detected --
    this._safeRegister('trigger', 'solar_sunrise_detected', (args, state) => {
      const elev = this._solarElevation?.getElevation();
      if (!Number.isFinite(elev)) {return false;}
      const threshold = args.elevation_threshold ?? 0;
      return state._lastWasBelow && elev > threshold;
    });
    // State tracking: observe sunrise/sunset
    if (this._solarElevation) {
      this._solarElevation.on('sunrise', (data) => {
        this._triggerFeatureCard('solar_sunrise_detected', this._getSolarFlowTokens(data), {
          _lastWasBelow: true,
          elevation_threshold: 0
        });
      });
      this._solarElevation.on('sunset', (data) => {
        this._triggerFeatureCard('solar_sunset_detected', this._getSolarFlowTokens(data), {
          _lastWasAbove: true,
          elevation_threshold: 0
        });
      });
    }

    // -- Trigger: Sunset detected --
    this._safeRegister('trigger', 'solar_sunset_detected', (args, state) => {
      const elev = this._solarElevation?.getElevation();
      if (!Number.isFinite(elev)) {return false;}
      const threshold = args.elevation_threshold ?? 0;
      return state._lastWasAbove && elev < threshold;
    });

    // -- Condition: It is daytime --
    this._safeRegister('condition', 'solar_is_daytime', (args) => {
      if (!this._solarElevation) {return false;}
      const threshold = args.elevation_threshold ?? 0;
      const elevation = this._solarElevation.getElevation();
      if (!Number.isFinite(elevation)) {return false;}
      return elevation > threshold;
    }, (args) => ({
      elevation: this._safeNumber(this._solarElevation?.getElevation(), 0),
      category: this._safeString(this._solarElevation?.getElevationCategory(), 'unknown')
    }));

    // -- Condition: It is golden hour --
    this._safeRegister('condition', 'solar_is_golden_hour', (args) => {
      if (!this._solarElevation) {return false;}
      const elev = this._solarElevation.getElevation();
      if (!Number.isFinite(elev)) {return false;}
      const minElev = args.min_elevation ?? 0;
      const maxElev = args.max_elevation ?? 18;
      return elev >= minElev && elev <= maxElev;
    }, (args) => ({
      elevation: this._safeNumber(this._solarElevation?.getElevation(), 0),
      category: this._safeString(this._solarElevation?.getElevationCategory(), 'unknown')
    }));

    // -- Action: Set adaptive lighting mode --
    this._safeRegister('action', 'solar_set_adaptive_lighting', async (args) => {
      if (!this._solarElevation) {return false;}
      const mode = args.mode || 'auto';
      const transitionSeconds = args.transition_seconds ?? 300;
      const elev = this._solarElevation.getElevation();
      if (!Number.isFinite(elev)) {return { elevation: 0, color_temp: 2700 };}

      // Calculate target color temp based on mode
      let targetTemp;
      switch (mode) {
      case 'day': targetTemp = 6500; break;
      case 'warm': targetTemp = 2700; break;
      case 'golden': targetTemp = 3200; break;
      case 'night': targetTemp = 2200; break;
      case 'auto':
      default:
        // Interpolate based on elevation: 0deg=2700K, 90deg=6500K
        targetTemp = Math.round(2700 + (Math.max(0, elev) / 90) * (6500 - 2700));
        targetTemp = Math.max(2700, Math.min(6500, targetTemp));
        break;
      }

      return { elevation: elev, color_temp: targetTemp };
    });

    this._registered.triggers.add('solar_sunrise_detected');
    this._registered.triggers.add('solar_sunset_detected');
    this._registered.conditions.add('solar_is_daytime');
    this._registered.conditions.add('solar_is_golden_hour');
    this._registered.actions.add('solar_set_adaptive_lighting');
  }

  /* ------------------------------------------------------------------ */
  /*  TransitionEngine cards                                             */
  /* ------------------------------------------------------------------ */

  _registerTransitionCards() {
    // -- Trigger: Transition completed --
    this._safeRegister('trigger', 'transition_completed', (args, state) => {
      return state.completed === true;
    });

    // -- Condition: Transition in progress --
    this._safeRegister('condition', 'transition_in_progress', (args) => {
      if (!this._transitionEngine) {return false;}
      return this._transitionEngine.getActiveCount() > 0;
    }, () => ({
      active_count: this._transitionEngine?.getActiveCount() || 0
    }));

    // -- Action: Start smooth transition --
    this._safeRegister('action', 'transition_start_smooth', async (args) => {
      if (!args.device) {return false;}
      if (!this._transitionEngine) {
        // Fallback: direct set
        if (args.device.setCapabilityValue) {
          await args.device.setCapabilityValue(args.capability, args.to_value);
        }
        return true;
      }

      const from = args.from_value ?? 0;
      const to = args.to_value ?? 1;
      const durationMs = (args.duration_seconds ?? 2) * 1000;
      const easing = args.easing || 'easeInOut';

      await this._transitionEngine.transition({
        from,
        to,
        durationMs,
        easing,
        onStep: async (value) => {
          if (args.device.setCapabilityValue) {
            await args.device.setCapabilityValue(args.capability, value);
          }
        }
      });

      return true;
    });

    this._registered.triggers.add('transition_completed');
    this._registered.conditions.add('transition_in_progress');
    this._registered.actions.add('transition_start_smooth');
  }

  /* ------------------------------------------------------------------ */
  /*  EnergyHistoryStore cards                                           */
  /* ------------------------------------------------------------------ */

  _registerEnergyCards() {
    // -- Trigger: Daily energy summary ready --
    this._safeRegister('trigger', 'energy_daily_summary_ready', (args, state) => {
      return state.type === 'daily';
    });

    // -- Trigger: Weekly energy summary ready --
    this._safeRegister('trigger', 'energy_weekly_summary_ready', (args, state) => {
      return state.type === 'weekly';
    });

    // -- Condition: Energy usage above threshold --
    this._safeRegister('condition', 'energy_usage_above_threshold', (args) => {
      if (!this._energyHistoryStore) {return false;}

      const thresholdKwh = args.threshold_kwh ?? 10;
      const period = args.period || 'today';
      const now = Date.now();
      let fromMs;

      switch (period) {
      case 'today': {
        const midnight = new Date();
        midnight.setHours(0, 0, 0, 0);
        fromMs = midnight.getTime();
        break;
      }
      case 'yesterday': {
        const d = new Date();
        d.setDate(d.getDate() - 1);
        d.setHours(0, 0, 0, 0);
        fromMs = d.getTime();
        const midnight = new Date();
        midnight.setHours(0, 0, 0, 0);
        return this._getTotalEnergyKwh(fromMs, midnight.getTime()) > thresholdKwh;
      }
      case 'this_week': {
        const d = new Date();
        d.setDate(d.getDate() - d.getDay());
        d.setHours(0, 0, 0, 0);
        fromMs = d.getTime();
        break;
      }
      case 'last_24h':
        fromMs = now - 86400000;
        break;
      case 'last_7d':
        fromMs = now - 604800000;
        break;
      default:
        fromMs = 0;
      }

      return this._getTotalEnergyKwh(fromMs, now) > thresholdKwh;
    }, (args) => ({
      actual_usage_kwh: this._getTotalEnergyKwh(0, Date.now()),
      threshold_kwh: args.threshold_kwh ?? 10
    }));

    // -- Action: Export energy data --
    this._safeRegister('action', 'energy_export_data', async (args) => {
      if (!this._energyHistoryStore) {return { export_data: '{}', total_devices: 0, total_energy_kwh: 0 };}

      const format = args.format || 'json';
      const period = args.period || 'today';
      const now = Date.now();

      let fromMs = 0;
      if (period === 'today') {
        const midnight = new Date();
        midnight.setHours(0, 0, 0, 0);
        fromMs = midnight.getTime();
      } else if (period === 'this_week') {
        const d = new Date();
        d.setDate(d.getDate() - d.getDay());
        d.setHours(0, 0, 0, 0);
        fromMs = d.getTime();
      } else if (period === 'this_month') {
        const d = new Date();
        d.setDate(1);
        d.setHours(0, 0, 0, 0);
        fromMs = d.getTime();
      }

      const devices = this._energyHistoryStore.getTrackedDevices();
      let totalEnergyKwh = 0;

      if (format === 'summary') {
        const summary = {};
        for (const deviceId of devices) {
          const agg = this._energyHistoryStore.getAggregation(deviceId, fromMs, now);
          summary[deviceId] = { energyKwh: agg.totalEnergyWh / 1000, avgW: agg.avgPowerW, peakW: agg.peakPowerW };
          totalEnergyKwh += agg.totalEnergyWh / 1000;
        }
        return {
          export_data: JSON.stringify(summary),
          total_devices: devices.length,
          total_energy_kwh: Math.round(totalEnergyKwh * 1000) / 1000
        };
      }

      // Full JSON export
      const exportData = {};
      for (const deviceId of devices) {
        const entries = this._energyHistoryStore.getHistory(deviceId, fromMs, now);
        exportData[deviceId] = entries.map(e => ({
          timestamp: new Date(e.timestamp).toISOString(),
          powerW: e.powerW,
          energyWh: e.energyWh
        }));
        totalEnergyKwh += entries.reduce((s, e) => s + e.energyWh, 0) / 1000;
      }

      return {
        export_data: JSON.stringify(exportData),
        total_devices: devices.length,
        total_energy_kwh: Math.round(totalEnergyKwh * 1000) / 1000
      };
    });

    this._registered.triggers.add('energy_daily_summary_ready');
    this._registered.triggers.add('energy_weekly_summary_ready');
    this._registered.conditions.add('energy_usage_above_threshold');
    this._registered.actions.add('energy_export_data');
  }

  _getTotalEnergyKwh(fromMs, toMs) {
    if (!this._energyHistoryStore) {return 0;}
    let totalWh = 0;
    for (const deviceId of this._energyHistoryStore.getTrackedDevices()) {
      const agg = this._energyHistoryStore.getAggregation(deviceId, fromMs, toMs);
      totalWh += agg.totalEnergyWh;
    }
    return Math.round(totalWh / 1000 * 1000) / 1000;
  }

  /* ------------------------------------------------------------------ */
  /*  TariffCalculator cards                                             */
  /* ------------------------------------------------------------------ */

  _registerTariffCards() {
    // -- Trigger: Tariff period changed --
    this._safeRegister('trigger', 'tariff_period_changed', (args, state) => {
      return state.changed === true;
    });

    // Hook into TariffCalculator events
    if (this._tariffCalculator) {
      this._tariffCalculator.on('tariffChanged', (data) => {
        try {
          const card = this.homey.flow.getTriggerCard('tariff_period_changed');
          const rate = this._tariffCalculator.getRateForHour(new Date().getHours());
          card?.trigger({}, {
            new_period: rate.label || 'standard',
            old_period: data.previousPeriod || 'unknown',
            rate_per_kwh: rate.ratePerKwh,
            currency: this._tariffCalculator.currency
          });
        } catch (_e) { /* non-critical */ }
      });
    }

    // -- Condition: Currently in peak period --
    this._safeRegister('condition', 'tariff_is_peak_period', (args) => {
      if (!this._tariffCalculator) {return false;}
      const periodType = args.period_type || 'peak';
      const hour = new Date().getHours();
      const rate = this._tariffCalculator.getRateForHour(hour);
      return (rate.label || 'standard') === periodType;
    }, () => {
      const hour = new Date().getHours();
      const rate = this._tariffCalculator?.getRateForHour(hour);
      return {
        current_period: rate?.label || 'standard',
        current_rate: rate?.ratePerKwh || 0
      };
    });

    // -- Action: Set tariff rate --
    this._safeRegister('action', 'tariff_set_rate', async (args) => {
      if (!this._tariffCalculator) {return false;}

      const preset = args.preset || 'custom';
      if (preset !== 'custom') {
        // Use built-in preset
        const { TARIFF_PRESETS } = require('../features/TariffCalculator');
        if (TARIFF_PRESETS[preset]) {
          this._tariffCalculator.setTariff({
            ...TARIFF_PRESETS[preset],
            taxRate: args.tax_rate ?? 0
          });
          return true;
        }
      }

      // Custom rate
      this._tariffCalculator.setTariff({
        name: 'Custom Rate',
        rates: [{ startHour: 0, endHour: 24, ratePerKwh: args.custom_rate_kwh ?? 0.25, label: 'standard' }],
        dailyCharge: args.daily_charge ?? 0,
        currency: args.currency || 'EUR'
      });
      this._tariffCalculator.taxRate = args.tax_rate ?? 0;
      return true;
    });

    this._registered.triggers.add('tariff_period_changed');
    this._registered.conditions.add('tariff_is_peak_period');
    this._registered.actions.add('tariff_set_rate');
  }

  /* ------------------------------------------------------------------ */
  /*  ScheduleManager cards                                              */
  /* ------------------------------------------------------------------ */

  _registerScheduleCards() {
    // -- Trigger: Scheduled action executed --
    this._safeRegister('trigger', 'schedule_action_executed', (args, state) => {
      return state.type === 'executed';
    });

    // -- Trigger: Schedule activated/deactivated --
    this._safeRegister('trigger', 'schedule_toggled', (args, state) => {
      return state.type === 'toggled';
    });

    // Hook into ScheduleManager events
    if (this._scheduleManager) {
      this._scheduleManager.on('scheduleExecuted', (data) => {
        try {
          const card = this.homey.flow.getTriggerCard('schedule_action_executed');
          const schedule = this._scheduleManager.getSchedule(data.id);
          card?.trigger({}, {
            schedule_id: data.id,
            schedule_name: data.name,
            success: data.success,
            execution_count: schedule?.executionCount || 0,
            type: 'executed'
          });
        } catch (_e) { /* non-critical */ }
      });

      this._scheduleManager.on('scheduleToggled', (data) => {
        try {
          const card = this.homey.flow.getTriggerCard('schedule_toggled');
          card?.trigger({}, {
            schedule_id: data.id,
            schedule_name: this._scheduleManager.getSchedule(data.id)?.name || data.id,
            enabled: data.enabled,
            type: 'toggled'
          });
        } catch (_e) { /* non-critical */ }
      });
    }

    // -- Condition: Schedule is active --
    this._safeRegister('condition', 'schedule_is_active', () => {
      if (!this._scheduleManager) {return false;}
      const stats = this._scheduleManager.getStats();
      return stats.enabled > 0;
    }, () => {
      const stats = this._scheduleManager?.getStats() || { total: 0, enabled: 0, totalExecutions: 0 };
      return {
        total_schedules: stats.total,
        active_schedules: stats.enabled,
        total_executions: stats.totalExecutions
      };
    });

    // -- Action: Create schedule --
    this._safeRegister('action', 'schedule_create', async (args) => {
      if (!this._scheduleManager) {return false;}

      const config = {
        name: args.schedule_name || 'Flow Schedule',
        deviceId: args.device?.id,
        action: {
          capability: args.capability || 'onoff',
          value: this._parseCapabilityValue(args.capability_value)
        },
        recurrence: {}
      };

      if (args.cron_expression) {
        config.recurrence.cron = args.cron_expression;
      } else if (args.interval_minutes > 0) {
        config.recurrence.intervalMinutes = args.interval_minutes;
      } else {
        // One-shot: fire once
        config.recurrence = {};
      }

      const scheduleId = this._scheduleManager.createSchedule(config);
      return { schedule_id: scheduleId };
    });

    // -- Action: Cancel schedule --
    this._safeRegister('action', 'schedule_cancel', async (args) => {
      if (!this._scheduleManager) {return false;}
      const identifier = args.schedule_id;
      if (!identifier) {return false;}

      // Try by ID first
      if (this._scheduleManager.getSchedule(identifier)) {
        this._scheduleManager.deleteSchedule(identifier);
        return true;
      }

      // Try by name
      const allSchedules = this._scheduleManager.getAllSchedules();
      const match = allSchedules.find(s => s.name === identifier);
      if (match) {
        this._scheduleManager.deleteSchedule(match.id);
        return true;
      }

      return false;
    });

    this._registered.triggers.add('schedule_action_executed');
    this._registered.triggers.add('schedule_toggled');
    this._registered.conditions.add('schedule_is_active');
    this._registered.actions.add('schedule_create');
    this._registered.actions.add('schedule_cancel');
  }

  _parseCapabilityValue(value) {
    if (value === undefined || value === null) {return true;}
    if (value === 'true') {return true;}
    if (value === 'false') {return false;}
    const num = Number(value);
    if (!isNaN(num)) {return num;}
    return value;
  }

  /* ------------------------------------------------------------------ */
  /*  ConditionEngine cards                                              */
  /* ------------------------------------------------------------------ */

  _registerConditionCards() {
    // -- Trigger: Condition evaluated true --
    this._safeRegister('trigger', 'condition_evaluated_true', (args, state) => {
      return state.result === true;
    });

    // -- Condition: All conditions met --
    this._safeRegister('condition', 'condition_all_met', async (args) => {
      if (!args.device) {return false;}

      const checkCondition = (cap, op, val) => {
        if (!cap || !op) {return true;} // No condition means pass
        const actual = args.device.getCapabilityValue?.(cap);
        if (actual === undefined || actual === null) {return false;}
        const expected = Number(val);
        const actualNum = Number(actual);
        switch (op) {
        case '==': return String(actual) === String(val);
        case '!=': return String(actual) !== String(val);
        case '>': return actualNum > expected;
        case '<': return actualNum < expected;
        case '>=': return actualNum >= expected;
        case '<=': return actualNum <= expected;
        default: return actual === val;
        }
      };

      const met1 = checkCondition(args.condition_1_cap, args.condition_1_op, args.condition_1_val);
      const met2 = checkCondition(args.condition_2_cap, args.condition_2_op, args.condition_2_val);
      return met1 && met2;
    }, (args) => ({
      all_met: true
    }));

    // -- Action: Evaluate condition set --
    this._safeRegister('action', 'condition_evaluate_set', async (args) => {
      if (!this._conditionEngine || !args.device) {return { result: false, condition_set_id: args.condition_set_id || '' };}

      const result = await this._conditionEngine.evaluate(
        { type: 'device_capability', params: { deviceId: args.device.id } },
        { deviceStates: {} }
      );

      return { result, condition_set_id: args.condition_set_id || '' };
    });

    this._registered.triggers.add('condition_evaluated_true');
    this._registered.conditions.add('condition_all_met');
    this._registered.actions.add('condition_evaluate_set');
  }

  /* ------------------------------------------------------------------ */
  /*  PredictiveHealthEngine cards                                       */
  /* ------------------------------------------------------------------ */

  _registerHealthCards() {
    // -- Trigger: Device failure predicted --
    // P2777: also match the Flow's device argument (previously every Flow fired for any device)
    const devMatch = (args, state) => {
      if (!args || !args.device || !state || !state.deviceId) {return true;}
      try { return require('./GenericDeviceCards').sameDevice(args.device, state.deviceId); } catch (_e) { return true; }
    };
    this._safeRegister('trigger', 'health_failure_predicted', (args, state) => {
      return state.type === 'failure_predicted' && devMatch(args, state);
    });

    // -- Trigger: Battery replacement predicted --
    this._safeRegister('trigger', 'health_battery_replacement_predicted', (args, state) => {
      return state.type === 'battery_replacement' && devMatch(args, state);
    });

    // Hook into PredictiveHealthEngine events
    if (this._predictiveHealthEngine) {
      this._predictiveHealthEngine.on('deviceCritical', (data) => {
        try {
          // SDK3: device trigger cards need getDeviceTriggerCard + real device object
          const device = this._resolveDevice(data.deviceId);
          this._safeDeviceTrigger('health_failure_predicted', device, {
            health_score: this._safeNumber(data.analysis?.score, 0),
            status: this._safeString(data.analysis?.status, 'critical'),
            failure_type: this._safeString(data.analysis?.anomalies?.[0]?.type, 'health_degradation'),
            days_until_failure: this._safeNumber(data.analysis?.daysUntilFailure, 0),
          }, { type: 'failure_predicted' });
        } catch (_e) { /* non-critical */ }
      });

      this._predictiveHealthEngine.on('alert', (data) => {
        if (data.type === 'battery_critical' || data.type === 'battery_low') {
          try {
            const device = this._resolveDevice(data.deviceId);
            const analysis = this._predictiveHealthEngine.analyzeDevice(data.deviceId) || {};
            const batt = analysis.battery || {};
            this._safeDeviceTrigger('health_battery_replacement_predicted', device, {
              current_battery: this._safeNumber(batt.currentLevel, 0),
              drain_rate_per_day: this._safeNumber(Math.abs(Number(batt.drainRate) || 0), 0),
              days_remaining: this._safeNumber(batt.daysRemaining, 0),
              battery_type: this._safeString(batt.alert?.type, 'unknown'),
            }, { type: 'battery_replacement' });
          } catch (_e) { /* non-critical */ }
        }
      });
    }

    // -- Condition: Device health below threshold --
    this._safeRegister('condition', 'health_below_threshold', (args) => {
      if (!this._predictiveHealthEngine || !args.device) {return false;}
      const analysis = this._predictiveHealthEngine.analyzeDevice(args.device.id);
      const threshold = args.threshold ?? 50;
      return analysis.score < threshold;
    }, (args) => {
      if (!this._predictiveHealthEngine || !args?.device) {return { health_score: 0, health_status: 'unknown' };}
      const analysis = this._predictiveHealthEngine.analyzeDevice(args.device.id);
      return { health_score: analysis.score, health_status: analysis.status };
    });

    // -- Action: Run health prediction --
    this._safeRegister('action', 'health_run_prediction', async (args) => {
      if (!this._predictiveHealthEngine || !args.device) {
        return { health_score: 0, health_status: 'unknown', signal_quality: 'unknown', battery_days_remaining: null, error_rate: 0 };
      }

      const analysis = this._predictiveHealthEngine.analyzeDevice(args.device.id);
      const batteryDays = this._predictiveHealthEngine.predictBatteryLife(args.device.id);

      return {
        health_score: analysis.score,
        health_status: analysis.status,
        signal_quality: analysis.signal?.quality || 'unknown',
        battery_days_remaining: batteryDays,
        error_rate: analysis.reliability?.errorRate || 0
      };
    });

    this._registered.triggers.add('health_failure_predicted');
    this._registered.triggers.add('health_battery_replacement_predicted');
    this._registered.conditions.add('health_below_threshold');
    this._registered.actions.add('health_run_prediction');
  }

  /* ------------------------------------------------------------------ */
  /*  NetworkTopologyCollector cards                                     */
  /* ------------------------------------------------------------------ */

  _registerNetworkCards() {
    // -- Trigger: New device joined network --
    this._safeRegister('trigger', 'network_new_device_joined', (args, state) => {
      return state.type === 'device_joined';
    });

    // -- Trigger: Weak signal detected --
    this._safeRegister('trigger', 'network_weak_signal_detected', (args, state) => {
      return state.type === 'weak_signal';
    });

    // -- Trigger: Router offline --
    this._safeRegister('trigger', 'network_router_offline', (args, state) => {
      return state.type === 'router_offline';
    });

    // -- Condition: Network health good --
    this._safeRegister('condition', 'network_health_good', (args) => {
      if (!this._networkTopologyCollector) {return false;}
      const stats = this._networkTopologyCollector.getStats();
      const minCoverage = args.min_coverage ?? 80;
      const maxOrphaned = args.max_orphaned ?? 2;
      return stats.coverageScore >= minCoverage && stats.orphanedDevices <= maxOrphaned;
    }, () => {
      const stats = this._networkTopologyCollector?.getStats() || {};
      return {
        coverage_score: stats.coverageScore || 100,
        total_devices: stats.totalDevices || 0,
        orphaned_devices: stats.orphanedDevices || 0,
        average_lqi: stats.averageLQI || 0
      };
    });

    // -- Action: Scan network topology --
    this._safeRegister('action', 'network_scan_topology', async () => {
      if (!this._networkTopologyCollector) {
        return { total_devices: 0, routers: 0, end_devices: 0, coverage_score: 0, average_lqi: 0, weak_signal_devices: 0, orphaned_devices: 0, max_depth: 0 };
      }

      const stats = this._networkTopologyCollector.getStats();
      const weakDevices = this._networkTopologyCollector.findWeakSignalDevices();
      const orphans = this._networkTopologyCollector.findOrphanedDevices();

      return {
        total_devices: stats.totalDevices,
        routers: stats.routers,
        end_devices: stats.endDevices,
        coverage_score: stats.coverageScore,
        average_lqi: stats.averageLQI,
        weak_signal_devices: weakDevices.length,
        orphaned_devices: orphans.length,
        max_depth: stats.maxDepth
      };
    });

    this._registered.triggers.add('network_new_device_joined');
    this._registered.triggers.add('network_weak_signal_detected');
    this._registered.triggers.add('network_router_offline');
    this._registered.conditions.add('network_health_good');
    this._registered.actions.add('network_scan_topology');
  }

  /* ------------------------------------------------------------------ */
  /*  Device Availability cards (v9.0.401, P92.104 - z2m availability)   */
  /* ------------------------------------------------------------------ */

  _registerAvailabilityCards() {
    if (this._availabilityManager) {
      // Wire manager events to the flow triggers.
      // SDK3: device trigger cards MUST use getDeviceTriggerCard + trigger(device, tokens, state).
      // P2770: grace period before "became unavailable" fires (app setting
      // `availability_trigger_grace_s`, default 120 s, 0 = immediate). A device that
      // comes back inside the grace fires neither unavailable nor back-online.
      const { resolveAvailabilityGraceMs } = require('./TriggerGuards');
      const { safeSetTimeout, safeClearTimeout } = require('../utils/safe-timers');
      this._pendingUnavailable = this._pendingUnavailable || new Map();
      const devKey = (d) => {
        try { return (d.getData && d.getData() && d.getData().id) || d.id || d; } catch (_e) { return d; }
      };
      const fireUnavailable = (data) => {
        try {
          const card = this.homey.flow.getDeviceTriggerCard('device_became_unavailable');
          if (card && data.device) {
            card.trigger(data.device, {
              minutes_silent: data.minutes_silent,
              is_battery: data.is_battery === true,
            }, { type: 'unavailable' });
          }
        } catch (_e) { /* non-critical */ }
      };
      this._availabilityManager.on('unavailable', (data) => {
        let graceMs = 0;
        try { graceMs = resolveAvailabilityGraceMs(this.homey.settings && this.homey.settings.get('availability_trigger_grace_s')); } catch (_e) { graceMs = 0; }
        if (!data || !data.device || graceMs <= 0) { fireUnavailable(data || {}); return; }
        const key = devKey(data.device);
        if (this._pendingUnavailable.has(key)) {return;}
        const t = safeSetTimeout(this.homey, () => {
          this._pendingUnavailable.delete(key);
          fireUnavailable(data);
        }, graceMs);
        this._pendingUnavailable.set(key, t);
      });
      this._availabilityManager.on('back_online', (data) => {
        try {
          const key = data && data.device ? devKey(data.device) : null;
          if (key !== null && this._pendingUnavailable.has(key)) {
            // Came back inside the grace: brief drop, no Flow noise either way.
            safeClearTimeout(this.homey, this._pendingUnavailable.get(key));
            this._pendingUnavailable.delete(key);
            return;
          }
        } catch (_e) { /* non-critical */ }
        try {
          const card = this.homey.flow.getDeviceTriggerCard('device_back_online');
          if (card && data.device) {
            card.trigger(data.device, {
              minutes_silent: data.minutes_silent,
              is_battery: data.is_battery === true,
            }, { type: 'back_online' });
          }
        } catch (_e) { /* non-critical */ }
      });
      this._availabilityManager.on('rejoined', (data) => {
        try {
          const card = this.homey.flow.getDeviceTriggerCard('device_rejoined');
          if (card && data.device) {
            card.trigger(data.device, {
              gap_seconds: Math.round((data.gap_ms || 0) / 1000),
              is_battery: data.is_battery === true,
              reason: String(data.reason || 'power_restore'),
            }, { type: 'rejoined' });
          }
        } catch (_e) { /* non-critical */ }
      });
    }

    // -- Trigger: Device became unavailable --
    this._safeRegister('trigger', 'device_became_unavailable', (args, state) => {
      return state.type === 'unavailable';
    });

    // -- Trigger: Device back online --
    this._safeRegister('trigger', 'device_back_online', (args, state) => {
      return state.type === 'back_online';
    });

    this._safeRegister('trigger', 'device_rejoined', (args, state) => {
      return state.type === 'rejoined';
    });

    // -- Condition: Device is unavailable --
    this._safeRegister('condition', 'device_is_unavailable', (args) => {
      if (!this._availabilityManager || !args.device) { return false; }
      const id = args.device.id || (args.device.getData && args.device.getData().id);
      return this._availabilityManager.isUnavailable(id);
    });

    // -- Action: Availability report --
    this._safeRegister('action', 'network_availability_report', async () => {
      if (!this._availabilityManager) {
        return { total_devices: 0, battery_devices: 0, mains_devices: 0, unavailable_count: 0, unavailable_names: '' };
      }
      const report = this._availabilityManager.getReport();
      return {
        total_devices: report.total_devices,
        battery_devices: report.battery_devices,
        mains_devices: report.mains_devices,
        unavailable_count: report.unavailable_count,
        unavailable_names: report.unavailable.map((u) => u.name).join(', '),
      };
    });

    this._registered.triggers.add('device_became_unavailable');
    this._registered.triggers.add('device_back_online');
    this._registered.triggers.add('device_rejoined');
    this._registered.conditions.add('device_is_unavailable');
    this._registered.actions.add('network_availability_report');
  }

  /* ------------------------------------------------------------------ */
  /*  Sensor Suppression cards (v9.0.402, P92.105 - Hue "suppress sensor") */
  /* ------------------------------------------------------------------ */

  _registerSensorSuppressionCards() {
    // -- Action: Suppress a sensor's motion flows for N minutes --
    this._safeRegister('action', 'sensor_suppress', async (args) => {
      if (!this._sensorSuppressionManager || !args.device) { return false; }
      const device = args.device;
      const id = device.id || (device.getData && device.getData().id);
      const minutes = Math.max(1, Math.min(1440, parseInt(args.duration_minutes, 10) || 60));
      return this._sensorSuppressionManager.suppress(id, minutes, device.getName?.() || id);
    });

    // -- Action: Lift suppression --
    this._safeRegister('action', 'sensor_unsuppress', async (args) => {
      if (!this._sensorSuppressionManager || !args.device) { return false; }
      const id = args.device.id || (args.device.getData && args.device.getData().id);
      return this._sensorSuppressionManager.unsuppress(id);
    });

    // -- Condition: Sensor is suppressed --
    this._safeRegister('condition', 'sensor_is_suppressed', (args) => {
      if (!this._sensorSuppressionManager || !args.device) { return false; }
      const id = args.device.id || (args.device.getData && args.device.getData().id);
      return this._sensorSuppressionManager.isSuppressed(id);
    });

    this._registered.actions.add('sensor_suppress');
    this._registered.actions.add('sensor_unsuppress');
    this._registered.conditions.add('sensor_is_suppressed');
  }

  /* ------------------------------------------------------------------ */
  /*  Light Alert cards (v9.0.402, P92.105 - Hue "Alert"/"Blink")        */
  /* ------------------------------------------------------------------ */

  _registerLightAlertCards() {
    // -- Action: Blink a light - routed via FeatureFallbackRouter
    //    (ZCL Identify -> software pulses with state restore) --
    this._safeRegister('action', 'light_alert_blink', async (args) => {
      const device = args.device;
      if (!device) { return false; }
      const seconds = Math.max(1, Math.min(300, parseInt(args.duration_seconds, 10) || 10));
      if (this._featureFallbackRouter) {
        const result = await this._featureFallbackRouter.blink(device, seconds);
        this.log(`[ALERT] blink on ${device.getName?.()} via ${result.path || result.reason}`);
        return result.ok;
      }
      return false;
    });

    // -- Action: Smooth dim with fallback chain (ZCL transition -> Tuya DP -> ramp) --
    this._safeRegister('action', 'light_smooth_dim', async (args) => {
      const device = args.device;
      if (!device) { return false; }
      const target = Math.max(0, Math.min(100, parseInt(args.target_percent, 10) || 50));
      const seconds = Math.max(0, Math.min(60, parseInt(args.duration_seconds, 10) || 2));
      if (this._featureFallbackRouter) {
        const result = await this._featureFallbackRouter.smoothDim(device, target, seconds * 1000);
        this.log(`[DIM] smooth ${target}% on ${device.getName?.()} via ${result.path || result.reason}`);
        return result.ok;
      }
      return false;
    });

    // -- Action: Countdown to OFF with fallback (Tuya DP -> software timer) --
    this._safeRegister('action', 'device_countdown_off', async (args) => {
      const device = args.device;
      if (!device) { return false; }
      const seconds = Math.max(1, Math.min(86400, parseInt(args.duration_seconds, 10) || 60));
      const gang = Math.max(1, Math.min(4, parseInt(args.gang, 10) || 1));
      if (this._featureFallbackRouter) {
        const result = await this._featureFallbackRouter.countdown(device, seconds, gang);
        this.log(`[COUNTDOWN] OFF in ${seconds}s on ${device.getName?.()} via ${result.path || result.reason}`);
        return result.ok;
      }
      return false;
    });

    // -- Action: Turn on for N minutes (on now -> countdown to OFF).
    //    Idea credit: iBush, Switcher app (community.homey.app/t/160624). Own implementation.
    this._safeRegister('action', 'device_on_for_minutes', async (args) => {
      const device = args.device;
      if (!device) { return false; }
      const minutes = Math.max(1, Math.min(1440, parseInt(args.minutes, 10) || 15));
      if (typeof device.triggerCapabilityListener === 'function') {
        await device.triggerCapabilityListener('onoff', true);
      } else if (typeof device.setCapabilityValue === 'function') {
        await device.setCapabilityValue('onoff', true);
      }
      if (this._featureFallbackRouter) {
        const result = await this._featureFallbackRouter.countdown(device, minutes * 60, 1);
        this.log(`[ON-FOR] ${minutes}min on ${device.getName?.()} via ${result.path || result.reason}`);
        return result.ok;
      }
      return false;
    });
    this._registered.actions.add('device_on_for_minutes');

    // -- Trigger: timer started/ended (tokens: running, minutes_left, gang) --
    this._safeRegister('trigger', 'device_timer_changed', (args, state) => {
      const id = args.device && ((args.device.getData && args.device.getData().id) || args.device.id);
      return !!id && id === state.deviceId;
    });
    // -- Condition: timer is running --
    this._safeRegister('condition', 'device_timer_running', (args) => {
      if (!args.device || !this._featureFallbackRouter?.getCountdownLeft) { return false; }
      return this._featureFallbackRouter.getCountdownLeft(args.device, 1) > 0;
    });
    this._registered.triggers.add('device_timer_changed');
    this._registered.conditions.add('device_timer_running');

    // -- Action: set auto shutdown (0 = off) --
    this._safeRegister('action', 'device_auto_shutdown_set', async (args) => {
      const device = args.device;
      if (!device) { return false; }
      const id = (device.getData && device.getData().id) || device.id;
      const minutes = Math.max(0, Math.min(1440, parseInt(args.minutes, 10) || 0));
      const map = this._autoShutdownMap();
      if (minutes) { map[id] = minutes; } else { delete map[id]; }
      this._autoShutdownSave(map);
      return true;
    });
    this._registered.actions.add('device_auto_shutdown_set');

    this._registered.actions.add('light_alert_blink');
    this._registered.actions.add('light_smooth_dim');
    this._registered.actions.add('device_countdown_off');
  }

  /* ------------------------------------------------------------------ */
  /*  Pulse (inching) & Presence Simulation (v9.0.403, P92.106)          */
  /* ------------------------------------------------------------------ */

  _registerPulseAndPresenceSimCards() {
    // -- Action: Pulse a device ON then back to its original state (inching) --
    this._safeRegister('action', 'device_pulse', async (args) => {
      const device = args.device;
      if (!device || typeof device.setCapabilityValue !== 'function' || !device.hasCapability?.('onoff')) { return false; }
      const seconds = Math.max(1, Math.min(3600, parseFloat(args.duration_seconds) || 1));
      const target = args.state !== 'off';
      const original = device.getCapabilityValue?.('onoff') === true;

      await device.setCapabilityValue('onoff', target).catch(() => {});
      this.log(`[PULSE] ${device.getName?.()} -> ${target ? 'ON' : 'OFF'} for ${seconds}s (inching)`);

      const scheduler = this.homey && typeof this.homey.setTimeout === 'function' ? this.homey : globalThis;
      // WHY: a newer pulse/cycle on the same device supersedes this one, and a deleted
      // device must not be written to after the wait (no zombie restore).
      const token = device.__featurePulseToken = (device.__featurePulseToken || 0) + 1;
      await new Promise((r) => scheduler.setTimeout(r, seconds * 1000));
      if (device._destroyed || device.__featurePulseToken !== token) { return true; }
      await device.setCapabilityValue('onoff', original).catch(() => {});
      this.log(`[PULSE] ${device.getName?.()} restored to ${original ? 'ON' : 'OFF'}`);
      return true;
    });

    // -- Action: Start presence simulation on a device --
    this._safeRegister('action', 'presence_simulation_start', async (args) => {
      if (!this._presenceSimulationManager || !args.device) { return false; }
      const device = args.device;
      const id = device.id || (device.getData && device.getData().id);
      return this._presenceSimulationManager.start(id, device, {
        startHour: Math.max(0, Math.min(23, parseInt(args.start_hour, 10) || 18)),
        endHour: Math.max(0, Math.min(23, parseInt(args.end_hour, 10) || 23)),
      });
    });

    // -- Action: Stop presence simulation --
    this._safeRegister('action', 'presence_simulation_stop', async (args) => {
      if (!this._presenceSimulationManager || !args.device) { return false; }
      const id = args.device.id || (args.device.getData && args.device.getData().id);
      return this._presenceSimulationManager.stop(id);
    });

    // -- Condition: Presence simulation is active --
    this._safeRegister('condition', 'presence_simulation_is_active', (args) => {
      if (!this._presenceSimulationManager || !args.device) { return false; }
      const id = args.device.id || (args.device.getData && args.device.getData().id);
      return this._presenceSimulationManager.isActive(id);
    });

    this._registered.actions.add('device_pulse');
    this._registered.actions.add('presence_simulation_start');
    this._registered.actions.add('presence_simulation_stop');
    this._registered.conditions.add('presence_simulation_is_active');
  }

  /* ------------------------------------------------------------------ */
  /*  Circadian cards (v9.0.408, P92.110 - solar white fading)           */
  /* ------------------------------------------------------------------ */

  _registerCircadianCards() {
    // -- Action: Enable circadian adaptation for a light --
    this._safeRegister('action', 'circadian_enable', async (args) => {
      if (!this._circadianEngine || !args.device) { return false; }
      const device = args.device;
      const id = device.id || (device.getData && device.getData().id);
      return this._circadianEngine.enable(id, device);
    });

    // -- Action: Disable circadian adaptation --
    this._safeRegister('action', 'circadian_disable', async (args) => {
      if (!this._circadianEngine || !args.device) { return false; }
      const id = args.device.id || (args.device.getData && args.device.getData().id);
      return this._circadianEngine.disable(id);
    });

    // -- Action: Apply circadian targets right now --
    this._safeRegister('action', 'circadian_apply_now', async () => {
      if (!this._circadianEngine) { return { applied: 0 }; }
      return this._circadianEngine.applyNow();
    });

    // -- Condition: Circadian is enabled for a light --
    this._safeRegister('condition', 'circadian_is_enabled', (args) => {
      if (!this._circadianEngine || !args.device) { return false; }
      const id = args.device.id || (args.device.getData && args.device.getData().id);
      return this._circadianEngine.isEnabled(id);
    });

    this._registered.actions.add('circadian_enable');
    this._registered.actions.add('circadian_disable');
    this._registered.actions.add('circadian_apply_now');
    this._registered.conditions.add('circadian_is_enabled');
  }

  /* ------------------------------------------------------------------ */
  /*  Motion Cascade cards (v9.0.408, P92.110 - path lighting)           */
  /* ------------------------------------------------------------------ */

  _registerMotionCascadeCards() {
    // -- Action: Link a motion sensor to a light (path lighting) --
    this._safeRegister('action', 'cascade_link', async (args) => {
      if (!this._motionCascadeManager || !args.motion_device || !args.light_device) { return false; }
      const motionId = args.motion_device.id || (args.motion_device.getData && args.motion_device.getData().id);
      const offMinutes = Math.max(1, Math.min(120, parseInt(args.off_minutes, 10) || 2));
      const dim = args.dim_percent !== undefined && args.dim_percent !== null
        ? Math.max(1, Math.min(100, parseInt(args.dim_percent, 10) || 100)) / 100
        : null;
      return this._motionCascadeManager.link(motionId, args.light_device, { offMinutes, dim });
    });

    // -- Action: Unlink a motion sensor --
    this._safeRegister('action', 'cascade_unlink', async (args) => {
      if (!this._motionCascadeManager || !args.motion_device) { return false; }
      const motionId = args.motion_device.id || (args.motion_device.getData && args.motion_device.getData().id);
      return this._motionCascadeManager.unlink(motionId);
    });

    // -- Condition: Motion sensor is linked to path lighting --
    this._safeRegister('condition', 'cascade_is_linked', (args) => {
      if (!this._motionCascadeManager || !args.motion_device) { return false; }
      const motionId = args.motion_device.id || (args.motion_device.getData && args.motion_device.getData().id);
      return this._motionCascadeManager.isLinked(motionId);
    });

    this._registered.actions.add('cascade_link');
    this._registered.actions.add('cascade_unlink');
    this._registered.conditions.add('cascade_is_linked');
  }

  /* ------------------------------------------------------------------ */
  /*  Home Mode cards (v9.0.409, P92.113 - Hubitat/SmartThings modes)    */
  /* ------------------------------------------------------------------ */

  _registerHomeModeCards() {
    // -- Trigger: Home mode changed --
    this._safeRegister('trigger', 'home_mode_changed', (args, state) => {
      if (args.mode && state.mode !== args.mode) { return false; }
      return true;
    });

    // -- Condition: Home mode is X --
    this._safeRegister('condition', 'home_mode_is', (args) => {
      if (!this._homeModeManager) { return false; }
      return this._homeModeManager.mode === args.mode;
    });

    // -- Condition: Automatic transitions are enabled --
    this._safeRegister('condition', 'home_mode_auto_is_enabled', () => {
      if (!this._homeModeManager) { return false; }
      return this._homeModeManager.autoEnabled;
    });

    // -- Action: Set home mode --
    this._safeRegister('action', 'home_mode_set', async (args) => {
      if (!this._homeModeManager || !args.mode) { return false; }
      return this._homeModeManager.setMode(args.mode, { manual: true });
    });

    // -- Action: Enable/disable automatic transitions --
    this._safeRegister('action', 'home_mode_set_auto', async (args) => {
      if (!this._homeModeManager) { return false; }
      return this._homeModeManager.setAutoEnabled(args.enabled === 'true' || args.enabled === true);
    });

    this._registered.triggers.add('home_mode_changed');
    this._registered.conditions.add('home_mode_is');
    this._registered.conditions.add('home_mode_auto_is_enabled');
    this._registered.actions.add('home_mode_set');
    this._registered.actions.add('home_mode_set_auto');
  }

  /* ------------------------------------------------------------------ */
  /*  Cycle Timing cards (v9.0.409, P92.113 - Tuya cycle timing)         */
  /* ------------------------------------------------------------------ */

  _registerCycleCards() {
    // -- Action: Cycle a device on/off N times with restore (Tuya cycle timing) --
    this._safeRegister('action', 'device_cycle', async (args) => {
      const device = args.device;
      if (!device || typeof device.setCapabilityValue !== 'function' || !device.hasCapability?.('onoff')) { return false; }
      const onSeconds = Math.max(1, Math.min(3600, parseFloat(args.on_seconds) || 30));
      const offSeconds = Math.max(1, Math.min(3600, parseFloat(args.off_seconds) || 30));
      const cycles = Math.max(1, Math.min(100, parseInt(args.cycles, 10) || 1));
      const original = device.getCapabilityValue?.('onoff') === true;
      const scheduler = this.homey && typeof this.homey.setTimeout === 'function' ? this.homey : globalThis;

      this.log(`[CYCLE] ${cycles}× (ON ${onSeconds}s / OFF ${offSeconds}s) on ${device.getName?.()}, restore=${original}`);
      // WHY: bounded loop (<=100 cycles) but up to hours long - stop when the device is
      // deleted or a newer pulse/cycle supersedes it, instead of writing to a dead device.
      const token = device.__featurePulseToken = (device.__featurePulseToken || 0) + 1;
      const alive = () => !device._destroyed && device.__featurePulseToken === token;
      for (let i = 0; i < cycles && alive(); i++) {
        await device.setCapabilityValue('onoff', true).catch(() => {});
        await new Promise((r) => scheduler.setTimeout(r, onSeconds * 1000));
        if (!alive()) { break; }
        await device.setCapabilityValue('onoff', false).catch(() => {});
        if (i < cycles - 1) { await new Promise((r) => scheduler.setTimeout(r, offSeconds * 1000)); }
      }
      if (!alive()) { return true; }
      await device.setCapabilityValue('onoff', original).catch(() => {});
      return true;
    });

    this._registered.actions.add('device_cycle');
  }

  /* ------------------------------------------------------------------ */
  /*  VirtualPresenceDetector enhanced cards                             */
  /* ------------------------------------------------------------------ */

  _registerPresenceCards() {
    // -- Trigger: Presence detected in zone --
    this._safeRegister('trigger', 'presence_detected_in_zone', (args, state) => {
      return state.type === 'presence_detected';
    });

    // -- Trigger: Presence cleared from zone --
    this._safeRegister('trigger', 'presence_cleared_from_zone', (args, state) => {
      return state.type === 'presence_cleared';
    });

    // -- Condition: Zone is occupied --
    this._safeRegister('condition', 'presence_zone_occupied', (args) => {
      if (!args.device) {return false;}
      // Try the detector's isPresent method
      if (typeof args.device.isPresent === 'function') {return args.device.isPresent();}
      // Fallback: check capability
      const val = args.device.getCapabilityValue?.('alarm_motion');
      return val === true;
    }, (args) => {
      const zoneName = args.device?.getName?.() || 'Unknown';
      const confidence = args.device?.presenceDetector?.confidence || 0;
      const state = args.device?.presenceDetector?.state || 'clear';
      const duration = args.device?.presenceDetector?.presenceDurationMinutes || 0;
      return {
        zone_name: zoneName,
        confidence,
        state,
        presence_duration_minutes: duration
      };
    });

    // -- Action: Force presence in zone --
    this._safeRegister('action', 'presence_force_in_zone', async (args) => {
      if (!args.device) {return false;}

      const forceState = args.force_state || 'present';
      const zoneName = args.device.getName?.() || 'Unknown';

      if (forceState === 'present') {
        if (typeof args.device.forcePresent === 'function') {
          await args.device.forcePresent();
        } else if (args.device.presenceDetector) {
          args.device.presenceDetector.forcePresent();
        }
      } else {
        if (typeof args.device.forceClear === 'function') {
          await args.device.forceClear();
        } else if (args.device.presenceDetector) {
          args.device.presenceDetector.forceClear();
        }
      }

      return {
        zone_name: zoneName,
        new_state: forceState
      };
    });

    this._registered.triggers.add('presence_detected_in_zone');
    this._registered.triggers.add('presence_cleared_from_zone');
    this._registered.conditions.add('presence_zone_occupied');
    this._registered.actions.add('presence_force_in_zone');
  }

  /* ------------------------------------------------------------------ */
  /*  Device Capabilities inspired cards (v9.2.0, from DC app #43287)    */
  /* ------------------------------------------------------------------ */

  /**
   * v9.2.0: Device Capabilities inspired features
   * Features inspired by the Device Capabilities app (QlusterIT):
   * 1. Generic capability value change watcher
   * 2. Historical value retrieval from Insights
   * 3. Zone-wide capability setter
   * 4. App started trigger
   * 5. App running condition
   */
  _registerDeviceCapabilitiesCards() {
    // Historical value store (in-memory ring buffer, 24h retention)
    if (!this._capabilityHistory) {
      this._capabilityHistory = new Map(); // key: deviceId:capability -> [{ts, value}]
      this._historyMaxAge = 24 * 60 * 60 * 1000; // 24 hours
      this._historyMaxEntries = 1440; // 1 per minute for 24h
    }
    // P2687 - fleet interaction ring (action-like + sensor changes)
    if (!this._interactionRing) {
      this._interactionRing = [];
      this._interactionMaxAge = 24 * 60 * 60 * 1000;
      this._interactionMaxEntries = 200;
      this._deviceInteractionRing = new Map(); // deviceId -> [{ts, capability, value, kind}]
    }

    // -- Trigger: Any capability value changed (generic watcher) --
    this._safeRegister('trigger', 'capability_value_changed_generic', (args, state) => {
      // Match if no specific device filter or device matches
      if (args.device && state.deviceId && args.device.id !== state.deviceId) {return false;}
      return true;
    });

    // -- P2687 Trigger: action-like device interaction --
    this._safeRegister('trigger', 'device_interaction', (args, state) => {
      if (args.device && state.deviceId && args.device.id !== state.deviceId) {return false;}
      return true;
    });

    // -- Action: Retrieve historical capability value --
    this._safeRegister('action', 'capability_historical_value', async (args) => {
      const device = args.device;
      if (!device) {return false;}

      const capability = args.capability;
      if (!capability) {return false;}

      const minutesAgo = parseInt(args.minutes_ago) || 0;

      // If minutes_ago is 0, return current value
      if (minutesAgo === 0) {
        const currentValue = device.getCapabilityValue?.(capability);
        return { value: String(currentValue ?? '') };
      }

      // Try to get from Insights API first
      try {
        const insights = await this.homey.insights.getLogEntries({
          uri: `homey:device:${device.id}`,
          name: capability,
        });

        if (insights && insights.length > 0) {
          const targetTime = Date.now() - (minutesAgo * 60 * 1000);
          // Find closest entry to target time
          let closest = insights[0];
          let closestDiff = Math.abs(closest.date - targetTime);

          for (const entry of insights) {
            const diff = Math.abs(entry.date - targetTime);
            if (diff < closestDiff) {
              closest = entry;
              closestDiff = diff;
            }
          }

          return { value: String(closest.value ?? '') };
        }
      } catch (e) {
        // Insights API not available, fall back to in-memory history
      }

      // Fallback: use in-memory history
      const historyKey = `${device.id}:${capability}`;
      const history = this._capabilityHistory.get(historyKey) || [];
      const targetTime = Date.now() - (minutesAgo * 60 * 1000);

      if (history.length === 0) {return { value: '' };}

      // Find closest entry
      let closest = history[0];
      let closestDiff = Math.abs(closest.ts - targetTime);

      for (const entry of history) {
        const diff = Math.abs(entry.ts - targetTime);
        if (diff < closestDiff) {
          closest = entry;
          closestDiff = diff;
        }
      }

      return { value: String(closest.value ?? '') };
    });

    // -- P2687 Action: list all capabilities --
    this._safeRegister('action', 'list_device_capabilities', async (args) => {
      const device = args.device;
      if (!device || typeof device.getCapabilities !== 'function') {
        return { list: '', count: 0 };
      }
      const caps = device.getCapabilities() || [];
      return { list: caps.join(', '), count: caps.length };
    });

    // -- P2773 Action: set a device setting (generic) --
    // P2774: registered directly (not via _safeRegister) so an invalid value surfaces as a
    // clear, localized Flow error instead of a silent false.
    try {
      const card = this.homey.flow.getActionCard('device_set_setting');
      if (card && !this._registered.actions.has('device_set_setting')) {
        card.registerRunListener(async (args) => {
          const DSA = require('./DeviceSettingAction');
          let lang = 'en';
          try { lang = this.homey.i18n?.getLanguage?.() || 'en'; } catch (_e) { lang = 'en'; }
          const res = await DSA.apply(args.device, args.setting, args.value, lang);
          this.homey.log(`[FEATURE-FLOW] device_set_setting ${args.setting?.id || args.setting} -> ${JSON.stringify(res.value)}${res.changed ? '' : ' (unchanged)'}`);
          return true;
        });
        this._registered.actions.add('device_set_setting');
      }
      card?.registerArgumentAutocompleteListener?.('setting', async (query, args) => {
        try { return require('./DeviceSettingAction').autocomplete(args && args.device, query); } catch (_e) { return []; }
      });
    } catch (_e) { /* card absent on this build */ }

    // -- P2687 Action: list setable / action-like capabilities --
    this._safeRegister('action', 'list_device_actions', async (args) => {
      const device = args.device;
      if (!device) {return { list: '', count: 0 };}
      const actions = listActionableCapabilities(device);
      return { list: actions.join(', '), count: actions.length };
    });

    // -- P2687 Action: list recent interactions for one device --
    this._safeRegister('action', 'list_recent_interactions', async (args) => {
      const device = args.device;
      if (!device) {return { list: '', count: 0 };}
      const id = device.id || device.getData?.()?.id;
      const entries = (id && this._deviceInteractionRing?.get(id)) || [];
      return formatInteractionList(entries, args.limit);
    });

    // -- P2687 Action: fleet-wide recent interactions --
    this._safeRegister('action', 'list_fleet_recent_interactions', async (args) => {
      const ring = this._interactionRing || [];
      return formatInteractionList(ring, Math.min(50, Number(args.limit) || 20));
    });

    // -- P2687 Condition: device interacted recently --
    this._safeRegister('condition', 'device_interacted_recently', (args) => {
      const device = args.device;
      if (!device) {return false;}
      const id = device.id || device.getData?.()?.id;
      return interactedRecently(this._interactionRing || [], id, args.minutes);
    });

    // -- Condition: battery % below threshold (any measure_battery device) --
    this._safeRegister('condition', 'battery_percent_below', (args) => {
      const device = args.device;
      if (!device) {return false;}
      const threshold = Number(args.threshold);
      const cap = typeof device.getCapabilities === 'function'
        ? (device.getCapabilities() || []).find((c) => String(c).toLowerCase() === 'measure_battery') || 'measure_battery'
        : 'measure_battery';
      if (typeof device.hasCapability === 'function' && !device.hasCapability(cap)) {return false;}
      const pct = Number(device.getCapabilityValue?.(cap));
      if (!Number.isFinite(pct)) {return false;}
      return pct < (Number.isFinite(threshold) ? threshold : 20);
    });

    // -- Condition: instantaneous power above threshold --
    this._safeRegister('condition', 'energy_power_above', (args) => {
      const device = args.device;
      if (!device) {return false;}
      const threshold = Number(args.threshold);
      if (typeof device.hasCapability === 'function' && !device.hasCapability('measure_power')) {return false;}
      const watts = Number(device.getCapabilityValue?.('measure_power'));
      if (!Number.isFinite(watts)) {return false;}
      return watts > (Number.isFinite(threshold) ? threshold : 50);
    });

    // -- Action: virtual press button (UI parity with physical) --
    this._safeRegister('action', 'virtual_press_button', async (args) => {
      const device = args.device;
      if (!device) {return false;}
      const gang = Math.max(1, Math.min(8, parseInt(args.gang, 10) || 1));
      try {
        if (typeof device.markAppCommand === 'function') {device.markAppCommand();}
        if (typeof device.triggerButtonPress === 'function') {
          await device.triggerButtonPress(gang, 'single', 1, { source: 'virtual' });
          return true;
        }
        const buttonCap = device.hasCapability?.(`button.${gang}`) ? `button.${gang}`
          : device.hasCapability?.('button.1') ? 'button.1'
            : device.hasCapability?.('button') ? 'button' : null;
        if (buttonCap && typeof device.safeSetCapabilityValue === 'function') {
          await device.safeSetCapabilityValue(buttonCap, true).catch(() => {});
          const t = device.homey?.setTimeout?.bind(device.homey) || setTimeout;
          t(() => {
            if (!device._destroyed) {
              device.safeSetCapabilityValue(buttonCap, false).catch(() => {});
            }
          }, 400);
          return true;
        }
        if (gang === 1 && device.hasCapability?.('onoff') && typeof device.safeSetCapabilityValue === 'function') {
          const cur = !!device.getCapabilityValue('onoff');
          await device.safeSetCapabilityValue('onoff', !cur).catch(() => {});
          return true;
        }
        if (device.hasCapability?.('alarm_generic') && typeof device.safeSetCapabilityValue === 'function') {
          await device.safeSetCapabilityValue('alarm_generic', true).catch(() => {});
          return true;
        }
      } catch (_e) { /* non-critical */ }
      return false;
    });

    // -- Action: Set capability for all devices in zone --
    this._safeRegister('action', 'zone_capability_set', async (args) => {
      const zoneId = args.zone;
      const capability = args.capability;
      const value = args.value;
      const includeSubzones = args.include_subzones === true;

      if (!zoneId || !capability) {return false;}

      // Parse value (handle boolean strings)
      let parsedValue = value;
      if (value === 'true') {parsedValue = true;}
      else if (value === 'false') {parsedValue = false;}
      else if (!isNaN(value) && value !== '') {parsedValue = Number(value);}

      let devicesSet = 0;

      try {
        // Get all devices
        const drivers = Object.values(this.homey.drivers.getDrivers());
        for (const driver of drivers) {
          const devices = driver.getDevices?.() || [];
          for (const device of devices) {
            // Check if device is in the target zone
            const deviceZoneId = device.getZone?.();
            if (!deviceZoneId) {continue;}

            let zoneMatch = deviceZoneId === zoneId;

            // Check subzones if requested
            if (!zoneMatch && includeSubzones) {
              try {
                const zone = await this.homey.zones.getZone({ id: deviceZoneId });
                if (zone && zone.parent === zoneId) {
                  zoneMatch = true;
                }
              } catch (_e) { /* zone not found */ }
            }

            if (!zoneMatch) {continue;}

            // Check if device has the capability
            if (!device.hasCapability?.(capability)) {continue;}

            try {
              if (typeof device.triggerCapabilityListener === 'function') {
                await device.triggerCapabilityListener(capability, parsedValue);
              } else {
                await device.setCapabilityValue(capability, parsedValue).catch(() => {});
              }
              devicesSet++;
            } catch (_e) { /* device set failed, continue */ }
          }
        }
      } catch (_e) { /* zone enumeration failed */ }

      return { devices_set: devicesSet };
    });

    // -- Trigger: App is started --
    this._safeRegister('trigger', 'app_started', (args, state) => {
      if (!args.app_id) {return true;} // Any app
      return state.app_id === args.app_id;
    });

    // Listen for app lifecycle events
    try {
      this.homey.on('app.install', (appData) => {
        this._triggerAppStarted(appData);
      });
      this.homey.on('app.update', (appData) => {
        this._triggerAppStarted(appData);
      });
    } catch (_e) {
      // App lifecycle events may not be available in all SDK versions
    }

    // -- Condition: App is running --
    this._safeRegister('condition', 'app_running', async (args) => {
      const appId = args.app_id;
      if (!appId) {return false;}

      try {
        const app = await this.homey.apps.getApp({ id: appId });
        return app && app.state === 'running';
      } catch (_e) {
        return false;
      }
    });

    // Register all new cards
    this._registered.triggers.add('capability_value_changed_generic');
    this._registered.triggers.add('device_interaction');
    this._registered.actions.add('capability_historical_value');
    this._registered.actions.add('list_device_capabilities');
    this._registered.actions.add('list_device_actions');
    this._registered.actions.add('list_recent_interactions');
    this._registered.actions.add('list_fleet_recent_interactions');
    this._registered.actions.add('zone_capability_set');
    this._registered.conditions.add('battery_percent_below');
    this._registered.conditions.add('energy_power_above');
    this._registered.conditions.add('device_interacted_recently');
    this._registered.actions.add('virtual_press_button');
    this._registered.triggers.add('battery_percent_changed');
    this._registered.triggers.add('app_started');
    this._registered.conditions.add('app_running');

    this.homey.log('[FEATURE-FLOW] Device Capabilities cards registered (P2687 interaction + battery % + virtual press)');
  }

  /**
   * Trigger the app_started flow card.
   * @param {Object} appData - App data from Homey event
   */
  _triggerAppStarted(appData) {
    try {
      const card = this.homey.flow.getTriggerCard('app_started');
      if (!card) {return;}

      const appId = appData?.id || appData?.appId || '';
      const appName = appData?.name || appId;

      card.trigger({
        app_id: appId,
      }, {
        app_name: appName,
      }).catch(() => {});
    } catch (_e) { /* non-critical */ }
  }

  /**
   * Store a capability value in the history ring buffer.
   * Called by device base classes on capability change.
   * @param {string} deviceId
   * @param {string} capability
   * @param {*} value
   * @param {{ oldValue?: *, deviceName?: string, kind?: string }} [meta]
   */
  storeCapabilityHistory(deviceId, capability, value, meta = {}) {
    if (!this._capabilityHistory) {return;}

    const key = `${deviceId}:${capability}`;
    let history = this._capabilityHistory.get(key);

    if (!history) {
      history = [];
      this._capabilityHistory.set(key, history);
    }

    const now = Date.now();

    // Add new entry
    history.push({ ts: now, value });

    // Prune old entries
    while (history.length > 0 && (now - history[0].ts > this._historyMaxAge || history.length > this._historyMaxEntries)) {
      history.shift();
    }

    this._maybeSweepHistory(now);

    // P2687 - also push fleet + per-device interaction rings
    try {
      let setable;
      const device = this._resolveDevice(deviceId);
      if (device && typeof device.getCapabilityOptions === 'function') {
        try {
          setable = device.getCapabilityOptions(capability)?.setable === true;
        } catch (_e) { /* soft */ }
      }
      const kind = meta.kind || classifyInteractionKind(capability, { setable });
      const deviceName = meta.deviceName
        || (device && (typeof device.getName === 'function' ? device.getName() : device.name))
        || '';
      const entry = {
        ts: now,
        deviceId,
        deviceName,
        capability,
        value,
        oldValue: meta.oldValue,
        kind,
      };
      if (!this._interactionRing) {this._interactionRing = [];}
      pushInteraction(this._interactionRing, entry, {
        maxAgeMs: this._interactionMaxAge,
        maxEntries: this._interactionMaxEntries,
      });
      if (!this._deviceInteractionRing) {this._deviceInteractionRing = new Map();}
      let perDev = this._deviceInteractionRing.get(deviceId);
      if (!perDev) {
        perDev = [];
        this._deviceInteractionRing.set(deviceId, perDev);
      }
      pushInteraction(perDev, entry, {
        maxAgeMs: this._interactionMaxAge,
        maxEntries: 100,
      });
    } catch (_e) { /* non-critical */ }
  }

  /**
   * Auto shutdown (idea credit: iBush, Switcher app, community.homey.app/t/160624; own implementation).
   * Per-device minutes stored in app settings (bounded to 200 devices). When onoff turns true the
   * countdown router arms the native DP / software timer. Entries of deleted devices are dropped.
   */
  _autoShutdownMap() {
    try { return { ...this.homey.settings.get('auto_shutdown_minutes') || {} }; } catch (_e) { return {}; }
  }

  _autoShutdownSave(map) {
    const ids = Object.keys(map);
    for (const id of ids) { if (!this._resolveDevice(id)) { delete map[id]; } }
    const kept = Object.keys(map).slice(-200);
    const out = {};
    for (const id of kept) { out[id] = map[id]; }
    try { this.homey.settings.set('auto_shutdown_minutes', out); } catch (_e) { /* soft */ }
  }

  _autoShutdownOnChange(device, deviceId, capability, newValue) {
    if (capability !== 'onoff' || !deviceId) { return; }
    const map = this._autoShutdownMap();
    const minutes = map[deviceId];
    if (!minutes) { return; }
    if (!device) { delete map[deviceId]; this._autoShutdownSave(map); return; }
    if (newValue === true && this._featureFallbackRouter) {
      if (this._featureFallbackRouter.getCountdownLeft?.(device, 1) > 0) { return; } // user timer already running
      this._featureFallbackRouter.countdown(device, minutes * 60, 1).catch?.(() => {});
    } else if (newValue === false) {
      this._featureFallbackRouter?._endCountdown?.(device, 1);
    }
  }

  /** P3065 D13: a device was added or deleted - drop cached autocomplete lists (bounded LRU) and the
   * device index (else a deleted device stays referenced until the next 60 s rebuild). */
  onDeviceListChanged() {
    this._deviceIndex = null;
    try { this._flowStormGuard?.invalidate(); } catch (_e) { /* soft */ }
    try { this._sustainedValueCards?.onDeviceListChanged(); } catch (_e) { /* soft */ } // P3490: drop timers of deleted devices
  }

  /** P3065 D12: called by the button detectors on a ZCL Scenes recall (soft). */
  triggerSceneRecalled(device, info) {
    try { this._sceneRecallCards?.onSceneRecalled(device, info); } catch (_e) { /* soft */ }
  }

  /** P3065 D11: called by the adaptive-lighting manager after each computed curve (soft). */
  triggerAdaptiveKelvin(device, kelvin) {
    try { this._adaptiveLightingCards?.onKelvin(device, kelvin); } catch (_e) { /* soft */ }
  }

  /**
   * Trigger the generic capability changed flow card.
   * Called by device base classes on capability change.
   * @param {string} deviceId
   * @param {string} capability
   * @param {*} newValue
   * @param {*} oldValue
   */
  triggerCapabilityChanged(deviceId, capability, newValue, oldValue) {
    try {
      // P2830: no-op changes never fan out; bounded fan-out per second for the whole app.
      if (oldValue !== undefined && oldValue !== null && oldValue === newValue) { return; }
      if (!this._fanoutLimiter) { this._fanoutLimiter = new FanoutLimiter({ max: 40, windowMs: 1000 }); }
      if (!this._fanoutLimiter.allow()) {
        const dropped = this._fanoutLimiter.dropped;
        if (dropped === 1 || dropped % 200 === 0) {
          try { this.homey.app?.log?.(`[FANOUT] capability-changed flow fan-out capped (${dropped} dropped so far)`); } catch (_l) { /* soft */ }
        }
        return;
      }
      const device = this._resolveDevice(deviceId);
      let setable;
      if (device && typeof device.getCapabilityOptions === 'function') {
        try {
          setable = device.getCapabilityOptions(capability)?.setable === true;
        } catch (_e) { /* soft */ }
      }
      const kind = classifyInteractionKind(capability, { setable });
      const deviceName = (device && (typeof device.getName === 'function' ? device.getName() : device.name)) || '';

      // P2775: feed the generic device cards (soft)
      try { this._genericDeviceCards?.onCapabilityChanged(device, deviceId, capability, newValue, oldValue); } catch (_e) { /* soft */ }
      try { this._capabilityValueCards?.onCapabilityChanged(device, deviceId, capability, newValue, oldValue); } catch (_e) { /* soft */ }
      try { this._sustainedValueCards?.onCapabilityChanged(device, deviceId, capability, newValue, oldValue); } catch (_e) { /* soft */ }
      try { this._familyCapabilityCards?.onCapabilityChanged(device, deviceId, capability, newValue, oldValue); } catch (_e) { /* soft */ }
      try { this._predictiveFlowCards?.onCapabilityChanged(device, deviceId, capability, newValue, oldValue); } catch (_e) { /* soft */ }
      try { this._autoShutdownOnChange(device, deviceId, capability, newValue); } catch (_e) { /* soft */ }

      // Store in history + P2687 interaction rings
      this.storeCapabilityHistory(deviceId, capability, newValue, {
        oldValue,
        deviceName,
        kind,
      });

      const card = isCardDeclared(this.homey, 'trigger', 'capability_value_changed_generic')
        ? this.homey.flow.getTriggerCard('capability_value_changed_generic')
        : null;
      if (card) {
        card.trigger({
          device: deviceId,
        }, {
          capability,
          value: String(newValue ?? ''),
          old_value: String(oldValue ?? ''),
          deviceId,
        }).catch(() => {});
      }

      // P2687 - fire device_interaction on action-like changes only
      if (kind === 'action' && isCardDeclared(this.homey, 'trigger', 'device_interaction')) {
        try {
          const ix = this.homey.flow.getTriggerCard('device_interaction');
          if (ix) {
            ix.trigger({
              device_name: String(deviceName || ''),
              capability: String(capability || ''),
              value: String(newValue ?? ''),
              old_value: String(oldValue ?? ''),
              kind,
            }, {
              deviceId,
              capability,
              kind,
            }).catch(() => {});
          }
        } catch (_e) { /* non-critical */ }
      }
    } catch (_e) { /* non-critical */ }
  }

  /* ------------------------------------------------------------------ */
  /*  Helpers                                                            */
  /* ------------------------------------------------------------------ */

  _getSolarFlowTokens(data = {}) {
    // v9.0.259 (P63): Belt-and-suspenders defensive normalization. Gmail
    // diagnostics 2026-07-15 reported 2x "Invalid value for token elevation.
    // Expected number but got undefined" crashes on solar_sunset_detected.
    // Root cause: data.elevation may be NaN, undefined, or null in edge cases
    // (uninitialized lat/long, race in observer interval). Coerce to a finite
    // number BEFORE handing to the flow runtime, which strictly validates
    // token types against the flow card schema.
    const elevSource = data && data.elevation != null ? data.elevation : this._solarElevation?.getElevation?.();
    const azimSource = data && data.azimuth != null ? data.azimuth : this._solarElevation?.getAzimuth?.();
    const catSource = (data && data.category) || this._solarElevation?.getElevationCategory?.();
    const tsSource = data && data.timestamp;

    return {
      elevation: this._safeNumber(elevSource, 0),
      azimuth: this._safeNumber(azimSource, 0),
      category: this._safeString(catSource, 'unknown'),
      timestamp: this._safeString(
        tsSource instanceof Date ? tsSource.toISOString() : tsSource,
        new Date().toISOString()
      )
    };
  }

  _safeNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  _safeString(value, fallback = '') {
    return typeof value === 'string' && value.length > 0 ? value : fallback;
  }

  // Gmail 2026-08-03: unhandled trigger() rejection logged as
  // "Could not trigger Flow card ... Invalid value for token".
  // App-level cards must get trigger(tokens); device cards get trigger(device, tokens).
  _safeDeviceTrigger(cardId, device, tokens = {}, state = {}) {
    if (!device) {return;}
    try {
      try {
        const deviceCard = this.homey.flow.getDeviceTriggerCard(cardId);
        // P2777: a crash-guard noop means "not a device card" -> fall through to the app card
        if (deviceCard && !deviceCard.__flowGuardNoop && typeof deviceCard.trigger === 'function') {
          const result = deviceCard.trigger(device, tokens, state);
          if (result && typeof result.catch === 'function') {result.catch(() => {});}
          return;
        }
      } catch (_e) { /* try app card */ }
      const appCard = this.homey.flow.getTriggerCard(cardId);
      if (!appCard || typeof appCard.trigger !== 'function') {return;}
      // P2777: carry the device id so app-level run listeners can match their device argument
      let deviceId = null;
      try { deviceId = (device.getData && device.getData().id) || device.id || null; } catch (_e) { deviceId = null; }
      const result = appCard.trigger(tokens, { ...state, deviceId: state.deviceId || deviceId });
      if (result && typeof result.catch === 'function') {result.catch(() => {});}
    } catch (_e) { /* non-critical */ }
  }

  _triggerFeatureCard(cardId, tokens = {}, state = {}) {
    try {
      const card = this.homey.flow.getTriggerCard(cardId);
      if (!card || typeof card.trigger !== 'function') {return;}

      const result = card.trigger(tokens, state);
      if (result && typeof result.catch === 'function') {
        result.catch(err => {
          if (typeof this.homey.error === 'function') {
            this.homey.error(`[FEATURE-FLOW] ${cardId} trigger error:`, err?.message || err);
          }
          this.homey.log(`[FEATURE-FLOW] ${cardId} trigger skipped:`, err?.message || err);
        });
      }
    } catch (err) {
      if (typeof this.homey.error === 'function') {
        this.homey.error(`[FEATURE-FLOW] ${cardId} trigger error:`, err?.message || err);
      }
      this.homey.log(`[FEATURE-FLOW] ${cardId} trigger skipped:`, err?.message || err);
    }
  }

  /**
   * Safely register a flow card run listener.
   * @param {'trigger'|'condition'|'action'} type
   * @param {string} cardId
   * @param {Function} runListener
   * @param {Function} [stateFactory] - For triggers: returns state tokens
   */
  _safeRegister(type, cardId, runListener, stateFactory) {
    try {
      // WHY(P2664 / Bastien 52ef684a): app restart / double init spammed
      // "Run listener was already registered" and left flow cards flaky.
      const bucket = type === 'trigger' ? this._registered.triggers
        : type === 'condition' ? this._registered.conditions
          : this._registered.actions;
      if (bucket.has(cardId)) {return;}

      let card;
      switch (type) {
      case 'trigger':
        try {
          card = this.homey.flow.getTriggerCard(cardId);
        } catch (_e) {
          card = this.homey.flow.getDeviceTriggerCard(cardId);
        }
        break;
      case 'condition':
        card = this.homey.flow.getConditionCard(cardId);
        break;
      case 'action':
        card = this.homey.flow.getActionCard(cardId);
        break;
      }

      if (!card) {
        this.homey.log(`[FEATURE-FLOW] Card not found in manifest: ${cardId} (${type})`);
        return;
      }

      try {
        card.registerRunListener(async (args, state) => {
          try {
            return await runListener(args, state);
          } catch (err) {
            this.homey.log(`[FEATURE-FLOW] ${cardId} listener error:`, err.message);
            return false;
          }
        });
      } catch (err) {
        if (!/already registered/i.test(String(err.message || err))) {
          throw err;
        }
      }
      bucket.add(cardId);

      // For conditions: register state getter for token output
      if (type === 'condition' && typeof stateFactory === 'function') {
        try {
          card.registerConditionStateListener(async (args) => {
            try {
              return await stateFactory(args);
            } catch (_e) {
              return {};
            }
          });
        } catch (_e) {
          // registerConditionStateListener may not be available in all SDK versions
        }
      }
    } catch (err) {
      this.homey.log(`[FEATURE-FLOW] Skip register ${type} ${cardId}: ${err.message}`);
    }
  }

  /**
   * Destroy and cleanup.
   */
  destroy() {
    try { this._sustainedValueCards?.destroy(); } catch (_e) { /* soft */ } // P3490: clear every sustained timer
    this._sustainedValueCards = null;
    this._solarElevation = null;
    this._transitionEngine = null;
    this._energyHistoryStore = null;
    this._tariffCalculator = null;
    this._scheduleManager = null;
    this._conditionEngine = null;
    this._predictiveHealthEngine = null;
    this._networkTopologyCollector = null;
    if (this._capabilityHistory) {
      this._capabilityHistory.clear();
      this._capabilityHistory = null;
    }
    if (this._interactionRing) {
      this._interactionRing.length = 0;
      this._interactionRing = null;
    }
    if (this._deviceInteractionRing) {
      this._deviceInteractionRing.clear();
      this._deviceInteractionRing = null;
    }
    this._registered.triggers.clear();
    this._registered.conditions.clear();
    this._registered.actions.clear();
  }
}

module.exports = FeatureFlowCards;

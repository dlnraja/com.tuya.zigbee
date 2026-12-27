'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const VirtualButtonMixin = require('../../lib/mixins/VirtualButtonMixin');

const UnifiedPlugBase = require('../../lib/devices/UnifiedPlugBase');
const PhysicalButtonMixin = require('../../lib/mixins/PhysicalButtonMixin');
const { containsCI, normalize } = require('../../lib/utils/CaseInsensitiveMatcher');
const {
  forcePureTuyaDp,
  sendEf00DpMaxFallback,
} = require('../../lib/zigbee/Ef00OnlyInterview');
const { tuyaPercentToValvePosition, valvePositionToTuyaPercent, powerOffStateFromDp, powerOffStateToDp } = require('../../lib/tuya/valvePosition');

const GARDEN_TIMER_MFRS = ['_tze200_sh1btabb', '_tze200_fphxkxue', '_tze204_sh1btabb', '_tze204_fphxkxue'];
// WHY(P3520 / zhc giex.ts QT06_2 + lib/legacy.ts dataPoints.giexWaterValve): GiEX QT06_2 / GX02 irrigation
// valves. DP1 is the irrigation MODE (duration/capacity), the valve STATE is DP2, battery % DP108, last
// irrigation litres DP111, target DP104, cycle times/interval DP103/DP105, start/end/duration text
// DP101/DP102/DP114, DP106 ignored (zhc: not a valid temperature). The generic map read DP1 as the valve
// and wrote on/off to DP1 (= switched the mode). Exact zhc QT06_2 couples only.
const GIEX_QT06_2_MFRS = ['_tze200_a7sghmms', '_tze204_a7sghmms', '_tze200_7ytb3h8u', '_tze204_7ytb3h8u', '_tze284_7ytb3h8u'];
// WHY(P2464/P2468/P2473): FrankEver FK family - Z2M splits FK_V02 vs FK-BV05 DP maps
// Interview is EF00-only [0,4,5,61184] - compose must NOT require OnOff(6).
const FRANKEVER_FK_V02_MFRS = [
  '_tze200_wt9agwf3', '_tze200_5uodvhgc', '_tze200_1n2zev06',
];
const FRANKEVER_FK_BV05_MFRS = [
  '_tze200_nbqnmkee',
];
const FRANKEVER_VALVE_MFRS = [...FRANKEVER_FK_V02_MFRS, ...FRANKEVER_FK_BV05_MFRS];
// WHY(P2864 / forum 101901#8 Steve_Wilson): Zemismart 214C ultrasonic water meter + valve. Zigbee2MQTT
// `TS0601_water_valve` (vuwtqx0t, TZE284 + TZE200) and the Zemismart ZHA quirk 214c.py agree on the DP map:
// DP1 = total consumption (NOT the valve), DP13 = valve, DP14 = auto clean, DP21 = flow, DP22 = temp/100,
// DP26 = battery voltage. The generic METERED map read DP1 as on/off and wrote the valve to DP1.
const ZEMISMART_214C_MFRS = ['_tze284_vuwtqx0t', '_tze200_vuwtqx0t'];
// WHY(P3037 / forum 140352#2268 seikossss + Z2M neo.ts NAS-WV03B / NAS-WV03B2): NEO / Nous L14 battery
// sprinkler timers. EF00-only end devices (4xAA). Z2M map: DP1 valve, DP3 status enum, DP5 countdown,
// DP6 countdown left, DP9 current flow /1000, DP11 battery %, DP15 water total /1000 (litres on
// _TZE2x4_z7a2jmyy only, gallons by default on the others), DP19 fault, DP104 child lock.
// These couples sat on climate_sensor (no valve, no DP map) and paired as a dead tile.
const NEO_SPRINKLER_MFRS = [
  '_tze204_z7a2jmyy', '_tze284_z7a2jmyy',
  '_tze204_rzrrjkz2', '_tze284_rzrrjkz2',
  '_tze204_uab532m0', '_tze284_uab532m0',
  '_tze204_nnhwcvbk', '_tze284_nnhwcvbk',
  '_tze204_a9ojznj8', '_tze284_a9ojznj8',
];
const NEO_LITRE_MFRS = ['_tze204_z7a2jmyy', '_tze284_z7a2jmyy'];
// WHY(P3436 / Z2M neo.ts NAS-WV03B2): on_with_countdown is DP101 on these couples, DP109 on the other NEO ones.
const NEO_DP101_TIMER_MFRS = ['_tze204_a9ojznj8', '_tze284_a9ojznj8'];
// Z2M neo.ts status_sprinkler enum (DP3).
const NEO_STATUS = ['off', 'on_auto', 'button_locked', 'on_manual_app', 'on_manual_button'];
const TRUE_VALUES = new Set([true, 1, '1', 'true', 'open', 'on']);

function isGiexTrue(value) {
  return value === true || value === 1 || value === '1' || (typeof value === 'string' && value.toLowerCase() === 'true');
}

function isTuyaTrue(value) {
  return TRUE_VALUES.has(typeof value === 'string' ? value.toLowerCase() : value);
}

function firstKnown(...values) {
  for (const value of values) {
    const id = normalize(value);
    if (id && id !== 'unknown') {return id;}
  }
  return '';
}

// DP102 is an integer percentage. The shared converter also accepts normalized
// Homey values, so disambiguate 1% from a fully open slider at the RX boundary.
function tuyaPercentToValvePositionFromDp(value) {
  if (!Number.isInteger(value) || value < 0 || value > 100) {return null;}
  return tuyaPercentToValvePosition(value / 100);
}

/**
 * +==============================================================================+
 * |      SMART WATER VALVE - v9.7.3 UNIVERSAL                                    |
 * +==============================================================================+
 * |  Standardized via Unified Architecture:                                       |
 * |  - PhysicalButtonMixin (tuya/v9.7.3) for button sync & dedup                 |
 * |  - BatteryMixin (tuya/v9.6.0) for standard battery monitoring                |
 * |  - UnifiedPlugBase for core relay logic and Tuya DP/ZCL hybrid support       |
 * +==============================================================================+
 */
class WaterValveSmartDevice extends PhysicalButtonMixin(VirtualButtonMixin(UnifiedPlugBase)) {
  
  get plugCapabilities() { return ['onoff', 'measure_battery', 'measure_temperature', 'meter_water', 'alarm_water']; }

  get isGardenTimer() {
    if (this._gtCached !== undefined) {return this._gtCached;}
    const mfr = this.getSetting('zb_manufacturer_name') || '';
    this._gtCached = GARDEN_TIMER_MFRS.some(m => containsCI(mfr, m));
    return this._gtCached;
  }

  // An early EF00 response can read dpMappings before ensureManufacturerSettings.
  // Never cache that lookup. Use the actual interview, not a manifest default.
  get frankeverManufacturer() {
    const data = this.getData?.();
    const mfr = firstKnown(this.node?.manufacturerName, this.zclNode?.manufacturerName,
      this._identityOverrides?.zb_manufacturer_name, data?.manufacturerName,
      this.getSetting('zb_manufacturer_name'), this._cachedManufacturerName);
    if (!FRANKEVER_VALVE_MFRS.includes(mfr)) {return '';}
    const model = firstKnown(this.node?.modelId, this.node?.productId, this.zclNode?.modelId,
      this._identityOverrides?.zb_model_id, data?.modelId, data?.productId,
      this.getSetting('zb_product_id'), this.getSetting('zb_model_id'), this._cachedModelId);
    // Preserve the existing BV05 mapping for older pairings without a model.
    if (!model && FRANKEVER_FK_BV05_MFRS.includes(mfr)) {return mfr;}
    return model === 'ts0601' ? mfr : '';
  }

  get isFrankeverValve() {
    return FRANKEVER_VALVE_MFRS.includes(this.frankeverManufacturer);
  }

  get isZemismart214c() {
    if (this._z214cCached !== undefined) {return this._z214cCached;}
    const mfr = this.getSetting('zb_manufacturer_name') || this.getData?.()?.manufacturerName || '';
    this._z214cCached = ZEMISMART_214C_MFRS.some((m) => containsCI(mfr, m));
    return this._z214cCached;
  }

  get isFrankeverFkV02() {
    return FRANKEVER_FK_V02_MFRS.includes(this.frankeverManufacturer);
  }

  get isFrankeverFkBv05() {
    return FRANKEVER_FK_BV05_MFRS.includes(this.frankeverManufacturer);
  }

  get isNeoSprinkler() {
    if (this._neoCached !== undefined) {return this._neoCached;}
    const mfr = this.getSetting('zb_manufacturer_name') || this.getData?.()?.manufacturerName || '';
    this._neoCached = NEO_SPRINKLER_MFRS.some((m) => containsCI(mfr, m));
    return this._neoCached;
  }

  /** P3520: exact GiEX QT06_2 couple (zhc giex.ts), lower-case equality, no substring match. */
  get isGiexQt06() {
    if (this._giexCached !== undefined) {return this._giexCached;}
    const mfr = String(this.getSetting('zb_manufacturer_name') || this.getData?.()?.manufacturerName || '').trim().toLowerCase();
    this._giexCached = GIEX_QT06_2_MFRS.includes(mfr);
    return this._giexCached;
  }

  /**
   * WHY(P3040b): UnifiedPlugBase declares every plug mains powered, so FirmwareQuirkCompensator and
   * SmartBatteryManager stripped measure_battery (and set energy mains) on the battery families of this
   * driver, although their DP maps carry a real battery value: NEO / Nous L14 DP11 % (4xAA, Z2M neo.ts),
   * garden timers DP7, Zemismart 214C DP26 (lithium cell, Z2M TS0601_water_valve). Targeted per couple
   * family: only these mfrs are battery; FrankEver FK and the METERED default stay mains (unchanged).
   */
  get isBatteryValve() {
    try {
      return !!(this.isNeoSprinkler || this.isGardenTimer || this.isZemismart214c || this.isGiexQt06);
    } catch (_e) {
      return false;
    }
  }

  get mainsPowered() { return !this.isBatteryValve; }

  /** WHY(P3040b): undo an earlier mains strip on battery families (energy + measure_battery), additive only. */
  async _restoreBatteryValve() {
    if (!this.isBatteryValve) {return false;}
    try {
      const energy = (typeof this.getEnergy === 'function' && this.getEnergy()) || {};
      if (energy.mains === true || !Array.isArray(energy.batteries) || !energy.batteries.length) {
        const batteries = this.isNeoSprinkler
          ? ['AA', 'AA', 'AA', 'AA']
          : this.driver?.manifest?.energy?.batteries || ['AA'];
        if (typeof this.setEnergy === 'function') {await this.setEnergy({ batteries }).catch(() => {});}
      }
    } catch (_e) { /* soft */ }
    if (!this.hasCapability('measure_battery')) {await this.addCapability('measure_battery').catch(() => {});}
    return true;
  }

  get isNeoLitreModel() {
    const mfr = this.getSetting('zb_manufacturer_name') || this.getData?.()?.manufacturerName || '';
    return NEO_LITRE_MFRS.some((m) => containsCI(mfr, m));
  }

  get dpMappings() {
    const parentMappings = super.dpMappings || {};
    if (this.isGiexQt06) {
      // P3520: own map, no generic spread (the generic DP1 = valve entry is exactly the bug). Only the valve
      // and the battery are exposed; mode/target/cycle/time/litres DPs stay unmapped (logged, never a capability).
      return {
        2: { capability: 'onoff', transform: isGiexTrue },
        108: { capability: 'measure_battery', transform: (v) => {
          const n = Number(v);
          if (!Number.isFinite(n)) {return null;}
          return Math.max(0, Math.min(100, Math.round(n)));
        } },
      };
    }
    // WHY(P3037): NEO sprinkler - battery is a plain % (not mV like the METERED default), DP15 is the
    // total. Only the litre model maps DP15 to meter_water (L/1000 -> m3 = raw/1e6); the gallon models
    // keep it internal so we never show a wrong unit. Everything else stays internal (read-only).
    if (this.isNeoSprinkler) {
      return {
        ...parentMappings,
        1: { capability: 'onoff', transform: isTuyaTrue },
        3: { capability: null, internal: 'sprinkler_status', flow: 'water_valve_smart_sprinkler_status_changed' },
        5: { capability: null, internal: 'countdown_min', flow: 'water_valve_smart_open_with_timer' },
        6: { capability: null, internal: 'countdown_left', flow: 'water_valve_smart_countdown_left_changed' },
        9: { capability: null, internal: 'flow_rate' },
        11: { capability: 'measure_battery', transform: (v) => {
          const n = Number(v);
          if (!Number.isFinite(n)) {return null;}
          return Math.max(0, Math.min(100, Math.round(n)));
        } },
        15: this.isNeoLitreModel
          ? { capability: 'meter_water', divisor: 1000000 }
          : { capability: null, internal: 'water_total_raw' },
        19: { capability: null, internal: 'faults', flow: 'water_valve_smart_fault_reported' },
        104: { capability: null, internal: 'child_lock', flow: 'water_valve_smart_set_child_lock' },
        109: { capability: null, internal: 'on_with_countdown', flow: 'water_valve_smart_open_with_timer' },
        // WHY(P3436 / Z2M neo.ts NAS-WV03B2): the a9ojznj8 couples carry on_with_countdown on DP101.
        ...this.neoTimerDp === 101 ? { 101: { capability: null, internal: 'on_with_countdown', flow: 'water_valve_smart_open_with_timer' } } : {},
      };
    }
    // WHY(P2864): Zemismart 214C - DP map from Z2M TS0601_water_valve + Zemismart 214c.py (see above).
    // DP2/3 (month/day totals, 8-byte frames), DP4 report period, DP5 fault bitmask, DP16 meter id and
    // DP18 reverse flow stay internal: none of them is a valve state or an alarm_water leak signal.
    if (this.isZemismart214c) {
      return {
        ...parentMappings,
        1: { capability: 'meter_water', divisor: 1000 },
        2: { capability: null, internal: 'month_consumption' },
        3: { capability: null, internal: 'daily_consumption' },
        4: { capability: null, internal: 'report_period' },
        5: { capability: null, internal: 'faults' },
        13: { capability: 'onoff', transform: isTuyaTrue },
        14: { capability: null, setting: 'auto_clean' },
        16: { capability: null, internal: 'meter_id' },
        18: { capability: null, internal: 'reverse_water_consumed' },
        21: { capability: null, internal: 'flow_rate' },
        22: { capability: 'measure_temperature', divisor: 100 },
        // raw x10 = mV (Z2M multiplyBy10, ZHA /100 = V); 3.6 V lithium cell, linear 2.8-3.4 V heuristic
        26: { capability: 'measure_battery', transform: (v) => {
          const mv = Number(v) * 10;
          if (!Number.isFinite(mv)) {return null;}
          return Math.max(0, Math.min(100, Math.round(((mv - 2800) / 600) * 100)));
        } },
      };
    }
    if (this.isGardenTimer) {
      return {
        ...parentMappings,
        1: { capability: 'onoff', transform: isTuyaTrue },
        5: { capability: 'meter_water', divisor: 1000 },
        7: { capability: 'measure_battery', transform: (v) => {
          if (v > 100) {return Math.min(100, Math.round(((v - 2000) / 1000) * 100));} // raw mV conversion fallback
          return v;
        }},
        101: { capability: 'meter_water', divisor: 1000 },
      };
    }
    // WHY(P2468 / Z2M FK_V02): DP1 switch, DP101 threshold%, DP9 timer seconds
    if (this.isFrankeverFkV02) {
      return {
        ...parentMappings,
        1: { capability: 'onoff', transform: isTuyaTrue },
        // Z2M countdown (0-43200 s). Diag 56949320 reported 0. Setting on the same line so P3135 C does not grow.
        9: { capability: null, internal: 'countdown_seconds', setting: 'countdown' },
        // Z2M power_off_state (diag 56949320 reported 2 = memory). Setting (0 close, 1 open, 2 memory).
        27: { capability: null, internal: 'power_off_state', setting: 'power_off_state', settingTransform: powerOffStateFromDp },
        // Z2M set_valve_position (0-100). Target opening; TX uses this DP, never DP1, when the user sets valve_position.
        101: { capability: null, internal: 'target_valve_position', setting: 'target_valve_position' },
        // Forum #2270 + Gmail diag 56949320: DP102 is the actual position, 0 closed and 100 open.
        // Homey valve_position is 0-1 (SDK 12.2), so scale down. Read on status query; no DP1 command.
        102: { capability: 'valve_position', transform: tuyaPercentToValvePositionFromDp },
      };
    }
    // WHY(P2464 / Z2M FK-BV05): DP1 switch, DP2 threshold%, DP3 position, DP5/6 litres, DP22 temp
    if (this.isFrankeverFkBv05) {
      return {
        ...parentMappings,
        1: { capability: 'onoff', transform: isTuyaTrue },
        2: { capability: null, internal: 'threshold_pct' },
        3: { capability: null, internal: 'position_pct' },
        5: { capability: 'meter_water', divisor: 10 },
        6: { capability: 'meter_water', divisor: 1 },
        22: { capability: 'measure_temperature', smartDivisor: true },
        13: { capability: 'alarm_water', transform: isTuyaTrue },
      };
    }
    return {
      ...parentMappings,
      1: { capability: 'onoff', transform: isTuyaTrue },
      2: { capability: null, internal: 'month_consumption' },
      3: { capability: null, internal: 'daily_consumption' },
      5: { capability: 'meter_water', divisor: 1000 },
      6: { capability: null, internal: 'month_consumption' },
      7: { capability: null, internal: 'daily_consumption' },
      9: { capability: null, internal: 'flow_rate' },
      10: { capability: 'measure_temperature', smartDivisor: true },
      11: { capability: 'measure_battery', transform: (v) => { 
        if (v > 3000) {return 100;}
        if (v < 2700) {return 0;}
        return Math.round(((v - 2700) / 300) * 100);
      }},
      12: { capability: 'alarm_water', transform: isTuyaTrue },
      15: { capability: null, setting: 'auto_clean' },
      21: { capability: null, internal: 'flow_rate' },
    };
  }

  async onNodeInit({ zclNode }) {
    await this._safeInvoke(async () => {
      // WHY(P2473 / FrankEver Gmail): same Unknown trap as Joep/Moes - force EF00
      // before UnifiedPlugBase hybrid prefers hollow genOnOff.
      if (this.isFrankeverValve) {
        forcePureTuyaDp(this, { force: true });
        this.log('[WATER-VALVE] P2473 FrankEver EF00-only - pure Tuya DP (no ZCL OnOff)');
      } else if (this.isNeoSprinkler) {
        // WHY(P3037): NEO / Nous L14 interview is EF00-only on EP1 (forum 140352#2268), no genOnOff
        forcePureTuyaDp(this, { force: true });
        this.log('[WATER-VALVE] P3037 NEO sprinkler EF00-only - pure Tuya DP (valve = DP1)');
      } else if (this.isGiexQt06) {
        // WHY(P3520): GiEX QT06_2 is a Tuya DP valve (zhc tuyaBase), valve = DP2
        forcePureTuyaDp(this, { force: true });
        this.log('[WATER-VALVE] P3520 GiEX QT06_2 EF00-only - pure Tuya DP (valve = DP2)');
      } else if (this.isZemismart214c) {
        // WHY(P2864): 214C interview is EF00-only too ([0,4,5,61184] + 0xED00), no genOnOff to talk to
        forcePureTuyaDp(this, { force: true });
        this.log('[WATER-VALVE] P2864 Zemismart 214C EF00-only - pure Tuya DP (valve = DP13)');
      }
      // P3040b: before the base init, so SmartBatteryManager sees a battery device (no new strip)
      if (this.isBatteryValve) {await this._restoreBatteryValve();}
      await super.onNodeInit({ zclNode });
      await this._ensureValvePosition();
      try {
        const mgr = this.tuyaEF00Manager || this._tuyaEF00Manager;
        if ((this.isFrankeverValve || this.isNeoSprinkler || this.isZemismart214c || this.isGiexQt06) && mgr && zclNode && typeof mgr.initialize === 'function') {
          await mgr.initialize(zclNode);
          this.log('[WATER-VALVE] P3434b EF00-only TuyaEF00Manager.initialize armed');
        }
        if (this.isFrankeverFkV02) {await this.refreshValveStatus();}
      } catch (e) {
        this.log('[WATER-VALVE] P2473 EF00 initialize soft:', e.message);
      }
      await this.initVirtualButtons();
      // Ensure capabilities exist
      if (!this.hasCapability('meter_water')) {await this.addCapability('meter_water').catch (() => { });}
      if (!this.hasCapability('measure_temperature')) {await this.addCapability('measure_temperature').catch(() => { });}
      if (!this.hasCapability('alarm_water')) {await this.addCapability('alarm_water').catch(() => {});}
      if (this.hasCapability('alarm_motion')) {await this.removeCapability('alarm_motion').catch(() => {});}
      this.log(`[WATER-VALVE] [OK] v9.7.3 Ready (${this.isNeoSprinkler ? 'NEO-SPRINKLER' : this.isFrankeverFkBv05 ? 'FRANKEVER-FK-BV05' : this.isFrankeverFkV02 ? 'FRANKEVER-FK-V02' : this.isGardenTimer ? 'GARDEN' : 'METERED'})`);
    }, 'onNodeInit');
  }

  /**
   * WHY(P2473): FrankEver TX must use max EF00/raw cascade - never ZCL OnOff(6).
   */
  async _setOnOff(value) {
    if (this.isGiexQt06) {
      // P3520: the GiEX valve state is DP2 (DP1 would switch the irrigation mode)
      this.log(`[WATER-VALVE] P3520 GiEX QT06_2 valve TX DP2=${value}`);
      await sendEf00DpMaxFallback(this, 2, Boolean(value), 'bool');
      return true;
    }
    if (this.isZemismart214c) {
      // WHY(P2864): the valve is DP13 on the 214C; DP1 is the (read-only) water meter total.
      this.log(`[WATER-VALVE] P2864 Zemismart 214C valve TX DP13=${value}`);
      await sendEf00DpMaxFallback(this, 13, Boolean(value), 'bool');
      return true;
    }
    if (this.isFrankeverValve || this.isNeoSprinkler) {
      this.log(`[WATER-VALVE] EF00 max TX DP1 onoff=${value} (${this.isNeoSprinkler ? "P3037 NEO" : "P2473 FrankEver"})`);
      await sendEf00DpMaxFallback(this, 1, Boolean(value), 'bool');
      return true;
    }
    if (typeof super._setOnOff === 'function') {
      return super._setOnOff(value);
    }
    return false;
  }

  /**
   * Action card helper called from driver
   */
  async setValve(value) {
    const target = isTuyaTrue(value);
    this.log('[WATER-VALVE] setValve called with:', target);
    await this._setOnOff(target);
    await this.safeSetCapabilityValue('onoff', target).catch(() => {});
    return true;
  }

  /** WHY(P3436 / Z2M neo.ts): NAS-WV03B2 (a9ojznj8) uses DP101 for on_with_countdown, the other NEO couples DP109. */
  get neoTimerDp() {
    const mfr = this.getSetting('zb_manufacturer_name') || this.getData?.()?.manufacturerName || '';
    return NEO_DP101_TIMER_MFRS.some((m) => containsCI(mfr, m)) ? 101 : 109;
  }

  /**
   * WHY(P3436 / forum 140352#2268 + Z2M neo.ts on_with_countdown, 1-240 min): "Open valve for N minutes".
   * NEO: one write of DP109 (DP101 on NAS-WV03B2) opens and starts the device countdown; if that write
   * fails, fall back to DP5 countdown + DP1 open. FrankEver FK_V02: DP9 countdown (seconds) + DP1.
   * Other valves have no documented countdown DP: open now and close from the app after N minutes.
   */
  async openWithTimer(minutes) {
    const n = Math.round(Number(minutes));
    if (!Number.isFinite(n) || n < 1) {throw new Error('Duration must be at least 1 minute');}
    const min = Math.min(240, n);
    this._clearValveTimer();
    if (this.isNeoSprinkler) {
      const dp = this.neoTimerDp;
      try {
        await sendEf00DpMaxFallback(this, dp, min, 'value');
        this.log(`[WATER-VALVE] P3436 NEO open with timer DP${dp}=${min} min`);
        await this.safeSetCapabilityValue('onoff', true).catch(() => {});
        return true;
      } catch (err) {
        this.log(`[WATER-VALVE] P3436 NEO DP${dp} timer write failed (${err.message}), fallback DP5 + DP1`);
      }
      await sendEf00DpMaxFallback(this, 5, min, 'value').catch(() => {});
      return this.setValve(true);
    }
    if (this.isFrankeverFkV02) {
      await sendEf00DpMaxFallback(this, 9, min * 60, 'value').catch(() => {});
      return this.setValve(true);
    }
    await this.setValve(true);
    this._valveTimer = this.homey.setTimeout(() => {
      this._valveTimer = null;
      this.setValve(false).catch((e) => this.error(`[WATER-VALVE] timer close failed: ${e.message}`));
    }, min * 60000);
    return true;
  }

  _clearValveTimer() {
    if (this._valveTimer) {
      try { this.homey.clearTimeout(this._valveTimer); } catch (_e) { /* soft */ }
      this._valveTimer = null;
    }
  }

  /** WHY(P3436 / Z2M neo.ts DP104 lockUnlock, LOCK = true): child lock action for NEO sprinkler timers. */
  async setChildLock(locked) {
    if (!this.isNeoSprinkler) {throw new Error('Child lock is not supported on this valve');}
    await sendEf00DpMaxFallback(this, 104, Boolean(locked), 'bool');
    return true;
  }

  // EF00 0x01 "reporting" normally stops at the plug's direct _handleDP.
  // Use the same manager and dpReport listener as 0x02, including RX dedup.
  _processTuyaPayload(data) {
    const mgr = this.tuyaEF00Manager;
    if (this.isFrankeverFkV02 && data?.dp != null && this._tuyaListeners?.legacyManager
      && typeof mgr?.handleDatapoint === 'function') {
      return mgr.handleDatapoint(data).catch(() => this.error('[WATER-VALVE] FK_V02 RX failed'));
    }
    return super._processTuyaPayload(data);
  }

  /**
   * WHY(P3436): NEO read-only DPs (DP3 status, DP6 countdown left, DP19 fault bitmap) become flow triggers.
   * Several RX paths can deliver the same frame, so a trigger fires only when the value changes.
   */
  _handleDP(dpId, rawValue) {
    // The node can gain its identity without a settings update. Keep the
    // first position report until the capability exists, even during a burst.
    const setup = Number(dpId) === 102 && this._ensureValvePosition();
    if (setup) {
      return setup.then(() => {
        if (!this._destroyed && this.isFrankeverFkV02 && this.hasCapability('valve_position')) {
          super._handleDP(dpId, rawValue);
        }
      }).catch(() => this.error('[WATER-VALVE] FK_V02 position update failed'));
    }
    const res = super._handleDP(dpId, rawValue);
    try {
      if (this.isNeoSprinkler) {this._neoReportFlow(Number(dpId), rawValue);}
    } catch (_e) { /* soft */ }
    return res;
  }

  _neoReportFlow(dpId, rawValue) {
    if (dpId !== 3 && dpId !== 6 && dpId !== 19) {return;}
    let v = rawValue;
    if (Buffer.isBuffer(v)) {v = v.length ? v.readUIntBE(0, Math.min(v.length, 6)) : NaN;}
    v = Number(v);
    if (!Number.isFinite(v)) {return;}
    const last = this._neoLastReport || (this._neoLastReport = {});
    if (last[dpId] === v) {return;}
    last[dpId] = v;
    if (dpId === 3) {
      this._safeTriggerFlow('water_valve_smart_sprinkler_status_changed', { status: NEO_STATUS[v] || `unknown_${v}` }, { dpId, v });
    } else if (dpId === 6) {
      this._safeTriggerFlow('water_valve_smart_countdown_left_changed', { minutes: v }, { dpId, v });
    } else if (v !== 0) {
      this._safeTriggerFlow('water_valve_smart_fault_reported', { fault_code: v }, { dpId, v });
    }
  }

  /**
   * WHY(P3362 / forum 140352#2270): query reported DPs without sending an open/close (DP1) command.
   */
  async refreshValveStatus() {
    await this._ensureValvePosition();
    const mgr = this.tuyaEF00Manager || this._tuyaEF00Manager;
    if (mgr && typeof mgr.requestAllDPs === 'function') {
      const sent = await mgr.requestAllDPs({ readOnly: true, awake: true });
      return sent === true;
    }
    this.log('[WATER-VALVE] refreshValveStatus skipped: no Tuya EF00 manager');
    return false;
  }

  async _onZigbeeIdentityResolved(updates) {
    await super._onZigbeeIdentityResolved(updates);
    await this._ensureValvePosition();
  }

  // Share an in-flight registration. A failed attempt can retry on the
  // next identity update, status query or position report.
  _ensureValvePosition() {
    if (this._destroyed || this._valvePositionListener || !this.isFrankeverFkV02) {return;}
    if (!this._valvePositionSetup) {
      this._valvePositionSetup = this._registerValvePositionListener()
        .catch(() => this.error('[WATER-VALVE] FK_V02 valve_position registration failed'))
        .finally(() => { this._valvePositionSetup = null; });
    }
    return this._valvePositionSetup;
  }

  async _registerValvePositionListener() {
    if (!this.hasCapability('valve_position')) {await this.addCapability('valve_position');}
    if (this._destroyed || !this.isFrankeverFkV02) {return;}
    await this.registerCapabilityListener('valve_position', async (value) => {
      const pct = valvePositionToTuyaPercent(value);
      if (pct == null) {return;}
      // WHY(P3362 / Z2M FK_V02): DP101 is set_valve_position. Do not send DP1 open/close for a percent set.
      this.log(`[WATER-VALVE] valve_position set ${value} -> DP101=${pct}`);
      await sendEf00DpMaxFallback(this, 101, pct, 'value');
    });
    this._valvePositionListener = true;
  }

  /**
   * WHY(P3362 / #2270 diag): PhysicalButtonMixin fired app-level `button_pressed` on onoff
   * (`invalid_flow_card_id`). This driver already has water_valve_smart_opened / _closed.
   */
  _triggerAppLevelButtonFlows() {
    return Promise.resolve();
  }

  async onMaintenanceAction(action) {
    const id = (action && action.id) || action;
    if (id === 'refresh_status') {
      return this.refreshValveStatus();
    }
    if (typeof super.onMaintenanceAction === 'function') {
      return super.onMaintenanceAction(action);
    }
  }

  /**
   * v9.8.0: DEFENSIVE - Safe flow card trigger with null checks
   * Prevents "getDeviceTriggerCard is not a function" runtime errors
   */
  async safeSetCapabilityValue(capability, value) {
    const oldValue = this.getCapabilityValue(capability);
    const res = await super.safeSetCapabilityValue(capability, value);

    if (oldValue !== value) {
      if (capability === 'onoff') {
        const triggerId = value ? 'water_valve_smart_opened' : 'water_valve_smart_closed';
        this.log(`[WATER-VALVE] onoff: ${oldValue} -> ${value}, flow: ${triggerId}`);
        this._safeTriggerFlow(triggerId, {}, { capability, oldValue, value });
      } else if (capability === 'alarm_water') {
        const triggerId = value ? 'water_valve_smart_leak_detected' : 'water_valve_smart_leak_cleared';
        this.log(`[WATER-VALVE] alarm_water: ${oldValue} -> ${value}, flow: ${triggerId}`);
        this._safeTriggerFlow(triggerId, {}, { capability, oldValue, value });
      } else if (capability === 'measure_battery') {
        this.log(`[WATER-VALVE] Battery: ${oldValue} -> ${value}`);
        const lowThreshold = this.getSetting('battery_low_threshold') || 20;
        if (typeof value === 'number' && value < lowThreshold && (oldValue === null || oldValue >= lowThreshold)) {
          this.log(`[WATER-VALVE] [WARN] Low battery (${value}%), triggering alert`);
          this._safeTriggerFlow('water_valve_smart_battery_low', {}, { capability, value, threshold: lowThreshold });
        }
      } else if (capability === 'measure_temperature') {
        this.log(`[WATER-VALVE] Temperature: ${oldValue} -> ${value}`);
        this._safeTriggerFlow('water_valve_smart_temperature_changed', { temperature: value }, { capability, oldValue, value });
        if (typeof value === 'number' && value < 4) {
          this.log(`[WATER-VALVE] [COLD] Frost warning (${value}°C)`);
          this._safeTriggerFlow('water_valve_smart_frost_warning', {}, { capability, value });
        }
      } else if (capability === 'meter_water') {
        this.log(`[WATER-VALVE] Water consumed: ${oldValue} -> ${value}`);
        this._safeTriggerFlow('water_valve_smart_water_consumed', { liters: value }, { capability, oldValue, value });
      }
    }
    return res;
  }

  /**
   * v9.8.0: DEFENSIVE - Safe flow card trigger helper
   * Guards against missing homey.flow or triggerCard
   */
  _safeTriggerFlow(triggerId, tokens = {}, debug = {}) {
    try {
      if (!this.homey?.flow) {
        this.log(`[WATER-VALVE] [WARN] Cannot trigger flow '${triggerId}': homey.flow unavailable`);
        return Promise.resolve();
      }
      const triggerCard = this.homey.flow.getDeviceTriggerCard(triggerId);
      if (typeof triggerCard?.trigger !== 'function') {
        this.log(`[WATER-VALVE] [WARN] Flow '${triggerId}' trigger method unavailable`);
        return Promise.resolve();
      }
      return triggerCard.trigger(this, tokens, {}).catch(err => {
        this.error(`[WATER-VALVE] Flow '${triggerId}' failed: ${err.message} ctx=${JSON.stringify(debug)}`);
      });
    } catch (err) {
      this.error(`[WATER-VALVE] _safeTriggerFlow('${triggerId}') exception: ${err.message}`);
      return Promise.resolve();
    }
  }

  /**
   * Diag 56949320: DP1 is the valve state, not a wall-switch button. Update lastState
   * and onoff, but do not fire physical button flows.
   */
  _handleTuyaDPReport(gang, value) {
    const state = this._physicalButtonState && this._physicalButtonState[gang];
    if (state) {
      state.lastState = value;
    }
    if (gang === 1 && typeof this.hasCapability === 'function' && this.hasCapability('onoff')) {
      if (this.getCapabilityValue('onoff') !== value && typeof this.safeSetCapabilityValue === 'function') {
        this.safeSetCapabilityValue('onoff', value);
      }
    }
  }

  async onSettings(args) {
    if (typeof super.onSettings === 'function') {
      await super.onSettings(args);
    }
    if (!this.isFrankeverFkV02) {
      return;
    }
    const newSettings = (args && args.newSettings) || {};
    const changedKeys = (args && args.changedKeys) || [];
    for (const key of changedKeys) {
      if (key === 'power_off_state') {
        const n = powerOffStateToDp(newSettings[key]);
        if (n != null) {
          await sendEf00DpMaxFallback(this, 27, n, 'enum');
        }
      } else if (key === 'target_valve_position') {
        const pct = Number(newSettings[key]);
        if (Number.isFinite(pct)) {
          await sendEf00DpMaxFallback(this, 101, pct, 'value');
        }
      } else if (key === 'countdown') {
        const sec = Number(newSettings[key]);
        if (Number.isFinite(sec)) {
          await sendEf00DpMaxFallback(this, 9, sec, 'value');
        }
      }
    }
  }

  async onEndDeviceAnnounce() {
    if (typeof super.onEndDeviceAnnounce === 'function') {
      await super.onEndDeviceAnnounce().catch(() => {});
    }
    // P3434b (Z2M neo.ts queryOnDeviceAnnounce / forum #2268): query sleepy 4xAA NEO sprinkler on wake.
    if (this.isNeoSprinkler) {
      await this.refreshValveStatus().catch(() => {});
    }
  }

  onDeleted() {
    this._clearValveTimer();
    super.onDeleted();
    this.log('Device deleted, cleaning up');
  }
}

module.exports = WaterValveSmartDevice;
return module.exports;
});

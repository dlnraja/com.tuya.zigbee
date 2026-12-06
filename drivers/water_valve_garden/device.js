'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const VirtualButtonMixin = require('../../lib/mixins/VirtualButtonMixin');
const UnifiedPlugBase = require('../../lib/devices/UnifiedPlugBase');
const PhysicalButtonMixin = require('../../lib/mixins/PhysicalButtonMixin');
const { forcePureTuyaDp, sendEf00DpMaxFallback } = require('../../lib/zigbee/Ef00OnlyInterview');
// WHY(P3520 / zhc giex.ts QT06_2 + lib/legacy.ts dataPoints.giexWaterValve): GiEX QT06_2 / GX02 irrigation
// valves. DP1 is the irrigation MODE (duration/capacity), the valve STATE is DP2, battery % DP108, last
// irrigation litres DP111, target DP104, cycle times/interval DP103/DP105, start/end/duration text
// DP101/DP102/DP114, DP106 ignored (zhc: not a valid temperature). The generic map read DP1 as the valve
// and wrote on/off to DP1 (= switched the mode). Exact zhc QT06_2 couples only.
const GIEX_QT06_2_MFRS = ['_tze200_a7sghmms', '_tze204_a7sghmms', '_tze200_7ytb3h8u', '_tze204_7ytb3h8u', '_tze284_7ytb3h8u'];
function isGiexTrue(value) {
  return value === true || value === 1 || value === '1' || (typeof value === 'string' && value.toLowerCase() === 'true');
}


/**
 * +==============================================================================+
 * |      WATER VALVE GARDEN - v9.7.3 UNIVERSAL                                   |
 * +==============================================================================+
 * |  Standardized via Unified Architecture:                                       |
 * |  - PhysicalButtonMixin (tuya/v9.7.3) for button sync & dedup                 |
 * |  - BatteryMixin (tuya/v9.6.0) for standard battery monitoring                |
 * |  - UnifiedPlugBase for core relay logic and Tuya DP/ZCL hybrid support       |
 * +==============================================================================+
 */
class WaterValveGardenDevice extends PhysicalButtonMixin(VirtualButtonMixin(UnifiedPlugBase)) {
  
  get plugCapabilities() { return ['onoff', 'measure_battery']; }

  /** P3520: exact GiEX QT06_2 couple (zhc giex.ts), lower-case equality, no substring match. */
  get isGiexQt06() {
    if (this._giexCached !== undefined) {return this._giexCached;}
    const mfr = String(this.getSetting('zb_manufacturer_name') || this.getData?.()?.manufacturerName || '').trim().toLowerCase();
    this._giexCached = GIEX_QT06_2_MFRS.includes(mfr);
    return this._giexCached;
  }

  async onNodeInit({ zclNode }) {
    await this._safeInvoke(async () => { // v9.7.3: Initialization is orchestrated by the mixin hierarchy.
      // Handles battery reporting, physical button detection, and relay logic.
      if (this.isGiexQt06) {
        // WHY(P3520): GiEX QT06_2 is a Tuya DP valve (zhc tuyaBase), valve = DP2
        forcePureTuyaDp(this, { force: true });
        this.log('[VALVE-GARDEN] P3520 GiEX QT06_2 EF00-only - pure Tuya DP (valve = DP2)');
      }
      await super.onNodeInit({ zclNode  });
      await this.initVirtualButtons();
      this.log('[VALVE-GARDEN] [OK] v9.7.3 Universal initialization complete');
    }, 'onNodeInit');
  }

  /** P3520: GiEX QT06_2 valve TX goes to DP2; every other garden valve keeps the base path. */
  async _setOnOff(value) {
    if (this.isGiexQt06) {
      // P3520: the GiEX valve state is DP2 (DP1 would switch the irrigation mode)
      this.log(`[WATER-VALVE] P3520 GiEX QT06_2 valve TX DP2=${value}`);
      await sendEf00DpMaxFallback(this, 2, Boolean(value), 'bool');
      return true;
    }
    if (typeof super._setOnOff === 'function') {return super._setOnOff(value);}
    return false;
  }

  // v9.7.3: Custom DP mappings for specialized garden valve functions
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
    return {
      ...parentMappings,
      1: { capability: 'onoff', transform: (v) => v === 1 || v === true },
      2: { capability: null, internal: 'work_state' },
      7: { capability: 'measure_battery', transform: (v) => {
        if (v > 100) {return Math.min(100, Math.round(((v - 2000) / 1000) * 100));} // raw mV conversion fallback
        return v;
      }},
      11: { capability: 'countdown_remaining' },
      15: { capability: 'measure_battery', transform: (v) => {
        if (v > 100) {return Math.min(100, Math.round(((v - 2000) / 1000) * 100));} // raw mV conversion fallback
        return v;
      }}
    };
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
        const triggerId = value ? 'water_valve_garden_opened' : 'water_valve_garden_closed';
        this.log(`[VALVE-GARDEN] onoff: ${oldValue} -> ${value}, flow: ${triggerId}`);
        this._safeTriggerFlow(triggerId, {}, { capability, oldValue, value });
      } else if (capability === 'measure_battery') {
        this.log(`[VALVE-GARDEN] Battery: ${oldValue} -> ${value}`);
        const lowThreshold = this.getSetting('battery_low_threshold') || 20;
        if (typeof value === 'number' && value < lowThreshold && (oldValue === null || oldValue >= lowThreshold)) {
          this.log(`[VALVE-GARDEN] [WARN] Low battery (${value}%), triggering alert`);
          this._safeTriggerFlow('water_valve_garden_battery_low', {}, { capability, value, threshold: lowThreshold });
        }
      }
    }
    return res;
  }

  /**
   * v9.8.0: DEFENSIVE - Safe flow card trigger helper
   * Guards against missing homey.flow or triggerCard
   */
  _safeTriggerFlow(triggerId, tokens = {}) { // 3rd arg (debug context) accepted by callers, unused
    try {
      if (!this.homey?.flow) {
        this.log(`[VALVE-GARDEN] [WARN] Cannot trigger flow '${triggerId}': homey.flow unavailable`);
        return Promise.resolve();
      }
      const triggerCard = this.homey.flow.getDeviceTriggerCard(triggerId);
      if (typeof triggerCard?.trigger !== 'function') {
        this.log(`[VALVE-GARDEN] [WARN] Flow '${triggerId}' trigger method unavailable`);
        return Promise.resolve();
      }
      return triggerCard.trigger(this, tokens, {}).catch(err => {
        this.error(`[VALVE-GARDEN] Flow '${triggerId}' failed: ${err.message}`);
      });
    } catch (err) {
      this.error(`[VALVE-GARDEN] _safeTriggerFlow('${triggerId}') exception: ${err.message}`);
      return Promise.resolve();
    }
  }

  /**
   * Handle internal state updates from UnifiedPlugBase
   */
  _handleInternalState(key, value) {
    if (key === 'countdown') {
      this.log(`[VALVE-GARDEN] [TIME] Irrigation countdown active: ${value} seconds`);
      this.emit('irrigation_countdown', value);
    } else if (key === 'work_state') {
      this.log(`[VALVE-GARDEN] [CFG] Valve work state: ${value}`);
      this.emit('valve_work_state', value);
    }
  }

  onDeleted() {
    super.onDeleted();
    this.log('Device deleted, cleaning up');
  }
}

module.exports = WaterValveGardenDevice;
return module.exports;
});

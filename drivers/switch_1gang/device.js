'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const UnifiedSwitchBase = require('../../lib/devices/UnifiedSwitchBase');
const { setupSonoffEwelink, handleSonoffEwlSettings } = require('../../lib/mixins/SonoffEwelinkMixin');
const {
  isHobeianZg301z,
  healHobeianZg301z,
  forceSwitchTypeState,
  clearOnTimeCountdown,
  setHobeianCountdown,
} = require('../../lib/tuya/HobeianZg301zHeal');
const {
  shouldSkipElectricalReporting,
  buildCalmElectricalReportingConfigs,
  configureReportingSoft,
} = require('../../lib/zigbee/MeshFloodCalm');
const { sendEf00DpMaxFallback } = require('../../lib/zigbee/Ef00OnlyInterview');

// WHY(P3521 / zhc moes.ts SFL02-Z-1 "Star feather smart switch 1 gang", whitelabel Nova Digital TPZ-1):
// the relay state is DP24 (state_l1), DP1 only reports the static scene_1 action, DP18 is the
// switch/scene mode, DP30 countdown, DP36 backlight, DP37 indicator, DP38 power-on behaviour,
// DP103 induction, DP104 vibration. The generic gang map read DP1 as the relay and sent on/off to DP1,
// and the energy map read the DP18 mode as watts. Exact zhc SFL02-Z-1 couples only (P3218 moved them here).
const MOES_SFL02_MFRS = ['_tze200_stvgmdjz', '_tze284_stvgmdjz', '_tze200_ydkqbmpt', '_tze200_z3u99qxt'];
function isMoesSfl02(device) {
  try {
    const mfr = String(device.getSetting?.('zb_manufacturer_name') || device.getData?.()?.manufacturerName || '').trim().toLowerCase();
    return MOES_SFL02_MFRS.includes(mfr);
  } catch (_e) { return false; }
}

/**
 * 1-GANG SWITCH - v5.5.940 + P2632/P2662/P2663 HOBEIAN ZG-301Z
 *
 * Uses UnifiedSwitchBase (DP + ZCL).
 * NOTE: BSEED -> wall_switch_1gang_1way.
 * P2632: HOBEIAN+ZG-301Z kitchen light auto-off ~5s -> clear onTime + force switch_type=state.
 * P2663: heal BEFORE reporting; calm electrical intervals (mesh flood).
 */
class Switch1GangDevice extends UnifiedSwitchBase {

  get gangCount() { return 1; }

  /**
   * WHY(P2665): HOBEIAN ZG-301Z exposes unused 0xEF00 - never queryAll / EF00 TX.
   */
  getDeviceProfile() {
    const base = (typeof super.getDeviceProfile === 'function' && super.getDeviceProfile()) || {};
    if (isHobeianZg301z(this)) {
      return Object.assign({}, base, {
        noEf00Tx: true,
        noEf00: true,
        mainsPowered: true,
        skipBatteryReporting: true,
        protocol: 'zcl_onoff',
        // WHY(P2704): Bastien kitchen/salon lights - Homey UI + Flow must TX without pace lag
        snappyTx: true,
        snappyRelayFlow: true,
        debounceMs: 80,
        crossPathDedupMs: 120,
        appCommandWindow: 350,
      });
    }
    return base;
  }

  get sceneMode() { return this.getSetting('scene_mode') || 'auto'; }

  async setSceneMode(mode) {
    this.log('[SCENE] Setting scene mode to:', mode);
    await this.setSettings({ scene_mode: mode }).catch(() => {});
  }

  /**
   * EXTEND parent dpMappings with energy monitoring DPs
   * (skipped at runtime for HOBEIAN ZG-301Z - no electrical clusters)
   */
  get dpMappings() {
    const parentMappings = Object.getPrototypeOf(Object.getPrototypeOf(this)).dpMappings || {};
    if (isHobeianZg301z(this)) {
      return { ...parentMappings };
    }
    if (isMoesSfl02(this)) {
      // P3521: own map, no generic spread (generic DP1 = relay and DP18 = watts are the bug); scene, mode,
      // countdown, backlight, indicator and power-on DPs stay unmapped (logged, never a capability).
      return {
        24: { capability: 'onoff', transform: (v) => v === 1 || v === true },
      };
    }
    return {
      ...parentMappings,
      17: { capability: 'measure_current', smartDivisor: true, unit: 'A' },
      18: { capability: 'measure_power', smartDivisor: true, unit: 'W' },
      19: { capability: 'measure_voltage', smartDivisor: true, unit: 'V' },
      20: { capability: 'meter_power', smartDivisor: true, unit: 'kWh' }
    };
  }

  async onNodeInit({ zclNode }) {
    // WHY(P2663): resolve HOBEIAN + disable leftover electrical reports BEFORE any
    // configureAttributeReporting - blank pid on 1.0.34 flooded the mesh (~4k msgs).
    try {
      await healHobeianZg301z(this, zclNode);
    } catch (e) {
      this.log('[P2632] heal soft-fail:', e.message);
    }

    const hobeian301 = isHobeianZg301z(this) || shouldSkipElectricalReporting(this);

    if (!hobeian301) {
      try {
        const ok = await configureReportingSoft(
          this,
          buildCalmElectricalReportingConfigs({ withBattery: true, withJitter: true }),
        );
        if (ok) {this.log('[P2663] calm electrical reporting configured (jittered)');}
      } catch (err) {
        this.log('Attribute reporting config failed (device may not support it):', err.message);
      }
    } else {
      this.log('[P2663] skip electrical reporting (HOBEIAN / no electrical cluster)');
    }

    await super.onNodeInit({ zclNode });
    await this.initPhysicalButtonDetection(zclNode);
    await this.initVirtualButtons();
    await setupSonoffEwelink(this, zclNode);

    // Re-heal after super (settings/mfr may have been filled by base)
    try {
      await healHobeianZg301z(this, zclNode);
    } catch (e) {
      this.log('[P2632] post-super heal soft-fail:', e.message);
    }

    this.log('[SWITCH-1G] ready' + (hobeian301 ? ' (P2632/P2663 HOBEIAN ZG-301Z mesh-calm)' : ''));
  }

  /** P3521: Moes SFL02-Z-1 relay TX is DP24 (DP1 is the scene action); every other switch keeps the base cascade. */
  async _setGangOnOff(gang, value) {
    if (gang === 1 && isMoesSfl02(this)) {
      if (typeof this.markAppCommand === 'function') {this.markAppCommand(gang, value);}
      this.log(`[SWITCH-1G] P3521 Moes SFL02 relay TX DP24=${Boolean(value)}`);
      await sendEf00DpMaxFallback(this, 24, Boolean(value), 'bool');
      return;
    }
    return super._setGangOnOff(gang, value);
  }

  /**
   * WHY(P2670): HOBEIAN ZG-301Z countdown is ZCL - never EF00 DP7 (noEf00Tx).
   */
  async setCountdown(gang, seconds) {
    if (isHobeianZg301z(this)) {
      return setHobeianCountdown(this, seconds);
    }
    return super.setCountdown(gang, seconds);
  }

  async onSettings({ oldSettings, newSettings, changedKeys }) {
    await super.onSettings({ oldSettings, newSettings, changedKeys });
    for (const k of changedKeys) {
      await handleSonoffEwlSettings(this, k, newSettings[k]);
      if (k === 'switch_mode' && isHobeianZg301z(this)) {
        // WHY(P3592): explicit user choice survives the boot heal (Z2M/ZHA switch_type is user-selectable)
        await this.setStoreValue('p3592_switch_type_user', newSettings[k] || 'state').catch(() => {});
        await forceSwitchTypeState(this, newSettings[k] || 'state');
        await clearOnTimeCountdown(this);
      }
      if (k === 'countdown_seconds' && isHobeianZg301z(this)) {
        await setHobeianCountdown(this, newSettings[k]);
      }
      if (k === 'hobeian_mesh_calm' && newSettings[k]) {
        await healHobeianZg301z(this, this.zclNode).catch(() => {});
        await this.setSettings({ hobeian_mesh_calm: false }).catch(() => {});
      }
      if (k === 'clear_countdown' && newSettings[k]) {
        await clearOnTimeCountdown(this);
        await this.setSettings({ clear_countdown: false, countdown_seconds: 0 }).catch(() => {});
      }
    }
  }


  async onDeleted() {
    this._destroyed = true;
    await super.onDeleted();
    this.log('Device deleted, cleaning up');
  }
}

module.exports = Switch1GangDevice;
return module.exports;
});

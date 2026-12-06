'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const UnifiedSwitchBase = require('../../lib/devices/UnifiedSwitchBase');
const { setupSonoffEwelink, handleSonoffEwlSettings } = require('../../lib/mixins/SonoffEwelinkMixin');
const { sendEf00DpMaxFallback } = require('../../lib/zigbee/Ef00OnlyInterview');

// WHY(P3521 / zhc moes.ts SFL02-Z-1 "Star feather smart switch 1 gang", whitelabel Nova Digital TPZ-1):
// the relay state is DP24 (state_l1), DP1 only reports the static scene_1 action, DP18 is the
// switch/scene mode, DP30 countdown, DP36 backlight, DP37 indicator, DP38 power-on behaviour,
// DP103 induction, DP104 vibration. The generic gang map read DP1 as the relay and sent on/off to DP1,
// and the energy map read the DP18 mode as watts. Exact zhc SFL02-Z-1 couples only (P3218 moves them here).
const MOES_SFL02_MFRS = ['_tze200_stvgmdjz', '_tze284_stvgmdjz', '_tze200_ydkqbmpt', '_tze200_z3u99qxt'];
function isMoesSfl02(device) {
  try {
    const mfr = String(device.getSetting?.('zb_manufacturer_name') || device.getData?.()?.manufacturerName || '').trim().toLowerCase();
    return MOES_SFL02_MFRS.includes(mfr);
  } catch (_e) { return false; }
}

/**
 * 
 *       1-GANG SWITCH - v5.5.940 SIMPLIFIED (PR #118 rollback)                 
 * 
 *   Uses UnifiedSwitchBase which provides:                                       
 *   - dpMappings for DP 1-8 (gang switches) + DP 14-15 (settings)              
 *   - _setupTuyaDPMode() + _setupZCLMode()                                      
 *   - _registerCapabilityListeners() for all gangs                              
 *   - ProtocolAutoOptimizer for automatic detection                             
 *                                                                                
 *   NOTE: BSEED devices should use wall_switch_1gang_1way driver instead       
 *   (PR #118 by packetninja/Attilla)
 *   v10.3.0 FIX (B10/P2395): no Physical/Virtual double-wrap - already on TuyaZigbeeDevice.
 * 
 */
class Switch1GangDevice extends UnifiedSwitchBase {

  get gangCount() { return 1; }

  get sceneMode() { return this.getSetting('scene_mode') || 'auto'; }

  async setSceneMode(mode) {
    this.log('[SCENE] Setting scene mode to:', mode);
    await this.setSettings({ scene_mode: mode }).catch(() => {});
  }

  /**
   * EXTEND parent dpMappings with energy monitoring DPs
   */
  get dpMappings() {
    const parentMappings = Object.getPrototypeOf(Object.getPrototypeOf(this)).dpMappings || {};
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
    // --- Attribute Reporting Configuration (auto-generated) ---
    try {
      const reportingConfigs = [
        {
          cluster: 'haElectricalMeasurement',
          attributeName: 'activePower',
          minInterval: 10,
          maxInterval: 300,
          minChange: 5,
        },
        {
          cluster: 'haElectricalMeasurement',
          attributeName: 'rmsVoltage',
          minInterval: 30,
          maxInterval: 600,
          minChange: 1,
        },
        {
          cluster: 'haElectricalMeasurement',
          attributeName: 'rmsCurrent',
          minInterval: 30,
          maxInterval: 600,
          minChange: 10,
        }
      ];
      const powerSource = typeof this.getSetting === 'function' ? this.getSetting('power_source') : 'auto';
      if (!this.mainsPowered || powerSource === 'battery') {
        reportingConfigs.unshift({
          cluster: 'genPowerCfg',
          attributeName: 'batteryPercentageRemaining',
          minInterval: 3600,
          maxInterval: 43200,
          minChange: 2,
        });
      }
      await this.configureAttributeReporting(reportingConfigs);
      this.log('Attribute reporting configured successfully');
    } catch (err) {
      this.log('Attribute reporting config failed (device may not support it):', err.message);
    }

    // v5.8.95: Removed redundant _markAppCommand + broken _handleTuyaDatapoint wrapper.
    // UnifiedSwitchBase._setGangOnOff() now calls PhysicalButtonMixin.markAppCommand() centrally.
    await super.onNodeInit({ zclNode });
    // v8.4.2: SINGLE call to initPhysicalButtonDetection (was called twice causing double-initialization crash)
    await this.initPhysicalButtonDetection(zclNode);
    await this.initVirtualButtons();
    await setupSonoffEwelink(this, zclNode);
    this.log('[SWITCH-1G] v5.11.106 - Bidirectional physical+virtual button detection ready');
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

  async onSettings({ oldSettings, newSettings, changedKeys }) {
    await super.onSettings({ oldSettings, newSettings, changedKeys });
    for (const k of changedKeys) {
      await handleSonoffEwlSettings(this, k, newSettings[k]);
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

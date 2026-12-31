'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const UnifiedSwitchBase = require('../../lib/devices/UnifiedSwitchBase');
const VirtualButtonMixin = require('../../lib/mixins/VirtualButtonMixin');
const PhysicalButtonMixin = require('../../lib/mixins/PhysicalButtonMixin');
const { setupSonoffEwelink, handleSonoffEwlSettings } = require('../../lib/mixins/SonoffEwelinkMixin');
const SleepyInit = require('../../lib/utils/SleepyDeviceInit');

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
 * 
 */
class Switch1GangDevice extends PhysicalButtonMixin(VirtualButtonMixin(UnifiedSwitchBase)) {

  _isHobeianTwoChannel() {
    return require('../../lib/zigbee/HobeianTwoChannelSwitch').matches(this);
  }

  get gangCount() { return this._isHobeianTwoChannel() ? 2 : 1; }

  get sceneMode() { return this.getSetting('scene_mode') || 'auto'; }

  async setSceneMode(mode) {
    this.log('[SCENE] Setting scene mode to:', mode);
    await this.setSettings({ scene_mode: mode }).catch(() => {});
  }

  /**
   * EXTEND parent dpMappings with energy monitoring DPs
   */
  get dpMappings() {
    // WHY(forum #2402): ZG-302ZM uses DP1 for presence and DP101/102 for relays;
    // the single-channel ZG-302ZL in this driver uses a different layout.
    if (this._isHobeianTwoChannel()) {
      return {
        1: { capability: 'alarm_motion', type: 'bool' },
        101: { capability: 'onoff', type: 'bool' },
        102: { capability: 'onoff.gang2', type: 'bool' }
      };
    }
    const parentMappings = Object.getPrototypeOf(Object.getPrototypeOf(this)).dpMappings || {};
    return {
      ...parentMappings,
      17: { capability: 'measure_current', smartDivisor: true, unit: 'A' },
      18: { capability: 'measure_power', smartDivisor: true, unit: 'W' },
      19: { capability: 'measure_voltage', smartDivisor: true, unit: 'V' },
      20: { capability: 'meter_power', smartDivisor: true, unit: 'kWh' },
      // WHY(P3711 / forum #2381): HOBEIAN ZG-302ZL/ZG-302ZM-1CH (_TZE200_khzbklyh) DP101 = presence (Z2M hobeian.ts)
      101: { capability: 'alarm_motion', type: 'bool' }
    };
  }

  _handleDP(dpId, value) {
    if (this._isHobeianTwoChannel()) {
      return require('../../lib/zigbee/HobeianTwoChannelSwitch').receiveDp(this, dpId, value);
    }
    return super._handleDP(dpId, value);
  }

  _setupTuyaDPPhysicalDetection(zclNode, gang) {
    // WHY: DP1/DP2 are presence/sensitivity on this couple, not physical relay states.
    if (this._isHobeianTwoChannel()) {return;}
    return super._setupTuyaDPPhysicalDetection(zclNode, gang);
  }

  async _setGangOnOff(gang, value) {
    if (this._isHobeianTwoChannel()) {
      return require('../../lib/zigbee/HobeianTwoChannelSwitch').send(this, gang, value);
    }
    return super._setGangOnOff(gang, value);
  }

  async onNodeInit({ zclNode }) {
    if (this._isHobeianTwoChannel()) {
      // WHY: the reported end device can sleep (receiveWhenIdle=false); avoid extra reporting setup.
      this.zclNode = zclNode;
      await super.onNodeInit({ zclNode });
      await this.initPhysicalButtonDetection(zclNode);
      await this.initVirtualButtons();
      await require('../../lib/zigbee/HobeianTwoChannelSwitch').setup(this, zclNode);
      return;
    }
    // v9.0.251 (P60): Fire-and-forget for sleepy EndDevices
    const reportingPayload = [
        {
          cluster: 'genPowerCfg',
          attributeName: 'batteryPercentageRemaining',
          minInterval: 3600,
          maxInterval: 43200,
          minChange: 2,
        },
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
    SleepyInit.fireAndForget(this,
      this.configureAttributeReporting(reportingPayload),
      { name: 'configureAttributeReporting', timeoutMs: SleepyInit.ZCL_TIMEOUT_MS }
    ).then((res) => {
      if (res && res !== 'timeout') {this.log('Attribute reporting configured successfully');}
    });

    // v5.8.95: Removed redundant _markAppCommand + broken _handleTuyaDatapoint wrapper.
    // UnifiedSwitchBase._setGangOnOff() now calls PhysicalButtonMixin.markAppCommand() centrally.
    await super.onNodeInit({ zclNode });
    await this.initPhysicalButtonDetection(zclNode);
    await this.initVirtualButtons();
    await setupSonoffEwelink(this, zclNode);
    this._setupMotionIasFallback(zclNode);
    this.log('[SWITCH-1G] v5.11.106 - Bidirectional physical+virtual button detection ready');
  }

  /**
   * WHY(P3711 / forum #2381 HOBEIAN ZG-302ZM-1CH _TZE200_khzbklyh):
   * Device advertises EP1 input clusters [0, 3, 4, 5, 6, 10, 32, 1280] (no 61184).
   * Wire ZCL IAS Zone (0x0500 / 1280), Occupancy Sensing (0x0406 / 1030), and raw
   * 0x0500 handleFrame fallback in parallel with EF00 DP101 so alarm_motion always fires.
   */
  _applyMotionState(rawVal, source) {
    let motion = false;
    if (typeof rawVal === 'object' && rawVal !== null) {
      if (rawVal.alarm1 !== undefined) {
        motion = Boolean(rawVal.alarm1);
      } else if (rawVal.occupied !== undefined) {
        motion = Boolean(rawVal.occupied);
      } else if (rawVal.value !== undefined) {
        motion = Boolean(rawVal.value);
      } else if (rawVal.bitmap !== undefined) {
        motion = (Number(rawVal.bitmap) & 1) !== 0;
      }
    } else if (typeof rawVal === 'number') {
      motion = (rawVal & 1) !== 0;
    } else {
      motion = Boolean(rawVal);
    }
    if (typeof this.hasCapability === 'function' && !this.hasCapability('alarm_motion')) {
      return;
    }
    if (typeof this.safeSetCapabilityValue === 'function') {
      this.safeSetCapabilityValue('alarm_motion', motion, { source: source || 'iasZone' }).catch(() => { /* ignore */ });
    }
  }

  _setupMotionIasFallback(zclNode) {
    if (this._motionIasWired) { return; }
    this._motionIasWired = true;
    const ep1 = zclNode && zclNode.endpoints && zclNode.endpoints[1];
    if (!ep1) { return; }

    const iasCl = ep1.clusters && (ep1.clusters.iasZone || ep1.clusters.ssIasZone);
    if (iasCl) {
      if (typeof iasCl.bind === 'function') {
        iasCl.bind().catch(() => { /* ignore */ });
      }
      if (typeof iasCl.zoneEnrollResponse === 'function') {
        iasCl.zoneEnrollResponse({ enrollResponseCode: 0, zoneId: 10 }).catch(() => { /* ignore */ });
      }
      const prevEnroll = iasCl.onZoneEnrollRequest;
      iasCl.onZoneEnrollRequest = (payload) => {
        if (typeof prevEnroll === 'function') {
          try { prevEnroll(payload); } catch (_e) { /* ignore */ }
        }
        if (typeof iasCl.zoneEnrollResponse === 'function') {
          iasCl.zoneEnrollResponse({ enrollResponseCode: 0, zoneId: 10 }).catch(() => { /* ignore */ });
        }
      };
      const prevNotif = iasCl.onZoneStatusChangeNotification;
      iasCl.onZoneStatusChangeNotification = (payload) => {
        if (typeof prevNotif === 'function') {
          try { prevNotif(payload); } catch (_e) { /* ignore */ }
        }
        const st = payload && payload.zoneStatus !== undefined
          ? payload.zoneStatus
          : payload && payload.payload && payload.payload.zoneStatus !== undefined ? payload.payload.zoneStatus : payload;
        this._applyMotionState(st, 'iasZone');
      };
      if (typeof iasCl.on === 'function') {
        iasCl.on('attr.zoneStatus', (val) => this._applyMotionState(val, 'iasZone_attr'));
        iasCl.on('zoneStatusChangeNotification', (payload) => {
          const st = payload && payload.zoneStatus !== undefined ? payload.zoneStatus : payload;
          this._applyMotionState(st, 'iasZone_event');
        });
      }
    }

    const occCl = ep1.clusters && (ep1.clusters.occupancySensing || ep1.clusters.msOccupancySensing);
    if (occCl) {
      if (typeof occCl.bind === 'function') {
        occCl.bind().catch(() => { /* ignore */ });
      }
      if (typeof occCl.on === 'function') {
        occCl.on('attr.occupancy', (val) => this._applyMotionState(val, 'occupancy'));
      }
    }

    if (typeof ep1.handleFrame === 'function' && !ep1._p3711MotionWrapped) {
      const prevHandleFrame = ep1.handleFrame.bind(ep1);
      ep1._p3711MotionWrapped = true;
      ep1.handleFrame = (clusterId, frame, meta) => {
        try {
          if (Number(clusterId) === 1280 && frame && frame.length >= 5 && frame[2] === 0x00) {
            const status = frame[3] | (frame[4] << 8);
            this._applyMotionState((status & 1) !== 0, 'iasZone_raw');
          }
        } catch (_e) { /* ignore */ }
        return prevHandleFrame(clusterId, frame, meta);
      };
    }
  }

  async onSettings({ oldSettings, newSettings, changedKeys }) {
    await super.onSettings({ oldSettings, newSettings, changedKeys });
    for (const k of changedKeys) {
      await handleSonoffEwlSettings(this, k, newSettings[k]);
    }
  }


  onUninit() {
    if (this._hobeianWired) {require('../../lib/zigbee/HobeianTwoChannelSwitch').cleanup(this);}
    if (typeof super.onUninit === 'function') {return super.onUninit();}
  }

  async onDeleted() {
    this._destroyed = true;
    if (this._hobeianWired) {require('../../lib/zigbee/HobeianTwoChannelSwitch').cleanup(this);}
    await super.onDeleted();
    this.log('Device deleted, cleaning up');
  }
}

module.exports = Switch1GangDevice;
return module.exports;
});

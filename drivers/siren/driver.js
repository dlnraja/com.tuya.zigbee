'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class TuyaSirenDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('TuyaSirenDriver v5.11.28 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('siren_is_sounding');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device || !args.device.getCapabilityValue) {return false;}
          return args.device.getCapabilityValue('alarm_generic') === true || args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition siren_is_sounding: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('siren_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device || !args.device.getCapabilityValue) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition siren_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('siren_motion_active');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device || !args.device.getCapabilityValue) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition siren_motion_active: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('siren_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device || args.device._isInitializing) {return false;}
          // WHY P2466: route through safeSet -> _setOnOff -> IAS WD startWarning (Cleverio SA100)
          if (typeof args.device.safeSetCapabilityValue === 'function') {
            await args.device.safeSetCapabilityValue('onoff', true).catch(() => {});
          } else if (typeof args.device._setOnOff === 'function') {
            await args.device._setOnOff(true).catch(() => {});
          } else {
            await args.device.setCapabilityValue('onoff', true).catch(() => {});
          }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action siren_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('siren_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device || args.device._isInitializing) {return false;}
          if (typeof args.device.safeSetCapabilityValue === 'function') {
            await args.device.safeSetCapabilityValue('onoff', false).catch(() => {});
          } else if (typeof args.device._setOnOff === 'function') {
            await args.device._setOnOff(false).catch(() => {});
          } else {
            await args.device.setCapabilityValue('onoff', false).catch(() => {});
          }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action siren_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('siren_set_volume');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device || args.device._isInitializing) {return false;}
          if (typeof args.device.sendAlarmVolume === 'function') {
            await args.device.sendAlarmVolume(args.volume);
          } else if (typeof args.device._sendTuyaDP === 'function') {
            const vol = typeof args.volume === 'string'
              ? { low: 0, medium: 1, high: 2 }[args.volume.toLowerCase()] ?? Number(args.volume) ?? 1
              : Number(args.volume) || 0;
            const validVol = Math.max(0, Math.min(2, isNaN(vol) ? 1 : vol));
            await args.device._sendTuyaDP(5, validVol, 'enum').catch(() => {});
            await args.device._sendTuyaDP(116, validVol, 'enum').catch(() => {});
          }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action siren_set_volume: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('siren_set_duration');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device || args.device._isInitializing) {return false;}
          const duration = args.duration_seconds ?? args.duration ?? 30;
          if (typeof args.device._sendTuyaDP === 'function') { await args.device._sendTuyaDP(7, duration, 'value').catch(() => {}); }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action siren_set_duration: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('siren_set_melody');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device || args.device._isInitializing) {return false;}
          if (typeof args.device._sendTuyaDP === 'function') { await args.device._sendTuyaDP(21, parseInt(args.melody , 10) || 0, 'enum').catch(() => {}); }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action siren_set_melody: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('siren_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device || args.device._isInitializing || !args.device.getCapabilityValue) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action siren_toggle: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = TuyaSirenDriver;

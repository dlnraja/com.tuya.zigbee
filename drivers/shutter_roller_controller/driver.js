'use strict';

const { safeMultiply, safeParse } = require('../../lib/utils/tuyaUtils.js');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');
const { ZigBeeDriver } = require('homey-zigbeedriver');

class RollerShutterControllerDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('RollerShutterControllerDriver v5.5.575 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('shutter_roller_controller_is_open');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('alarm_contact') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition shutter_roller_controller_is_open: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('shutter_roller_controller_position_above');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const val = Number(args.device.getCapabilityValue('windowcoverings_set'));
          const threshold = Number(args.position ?? args.threshold ?? 0);
          return Number.isFinite(val) && val > threshold;
      });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition shutter_roller_controller_position_above: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('shutter_roller_controller_is_moving');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition shutter_roller_controller_is_moving: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('shutter_roller_controller_open');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device.triggerCapabilityListener?.('windowcoverings_set', 1).catch(() => {});
          await args.device.safeSetCapabilityValue?.('windowcoverings_set', 1).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action shutter_roller_controller_open: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('shutter_roller_controller_close');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device.triggerCapabilityListener?.('windowcoverings_set', 0).catch(() => {});
          await args.device.safeSetCapabilityValue?.('windowcoverings_set', 0).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action shutter_roller_controller_close: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('shutter_roller_controller_stop');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device.triggerCapabilityListener?.('windowcoverings_state', 'idle').catch(() => {});
          await args.device.safeSetCapabilityValue?.('windowcoverings_state', 'idle').catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action shutter_roller_controller_stop: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('shutter_roller_controller_set_position');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'windowcoverings_set', args.position || args.value || 0).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action shutter_roller_controller_set_position: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('shutter_roller_controller_set_brightness');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'dim', (() => { const n = Number(args.brightness || args.value || 1); return Number.isFinite(n) ? Math.max(0, Math.min(1, n > 1 ? n / 100 : n)) : 0; })()).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action shutter_roller_controller_set_brightness: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = RollerShutterControllerDriver;

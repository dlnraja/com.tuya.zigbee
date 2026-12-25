'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class MiniSwitchDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('MiniSwitchDriver v5.5.579 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('module_mini_switch_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition module_mini_switch_is_on: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('module_mini_switch_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action module_mini_switch_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('module_mini_switch_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action module_mini_switch_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('module_mini_switch_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action module_mini_switch_toggle: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = MiniSwitchDriver;

'use strict';
const { safeFlowCard } = require('../../lib/flow/FlowCardPresence'); // P3068: undeclared legacy ids -> logged-once no-op
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

const { safeMultiply } = require('../../lib/utils/tuyaUtils.js');
const { ZigBeeDriver } = require('homey-zigbeedriver');

class PlugSmartDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('PlugSmartDriver v5.5.570 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    // CONDITIONS
    try {
      const card = safeFlowCard(this.homey, 'getConditionCard', 'plug_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition plug_smart_is_on: ${err.message}`); } }

    // ACTIONS
    try {
      const card = safeFlowCard(this.homey, 'getActionCard', 'plug_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device['setCapabilityValue']('onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_smart_turn_on: ${err.message}`); } }

    try {
      const card = safeFlowCard(this.homey, 'getActionCard', 'plug_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device['setCapabilityValue']('onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_smart_turn_off: ${err.message}`); } }

    try {
      const card = safeFlowCard(this.homey, 'getActionCard', 'plug_on_delay');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device['setCapabilityValue']('onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_smart_turn_on_delay: ${err.message}`); } }

    try {
      const card = safeFlowCard(this.homey, 'getActionCard', 'plug_off_delay');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device['setCapabilityValue']('onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_smart_turn_off_delay: ${err.message}`); } }

    try {
      const card = safeFlowCard(this.homey, 'getActionCard', 'plug_indicator');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          this.log('[FLOW] Action plug_smart_set_indicator triggered for', args.device.getName());
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_smart_set_indicator: ${err.message}`); } }

    try {
      const card = safeFlowCard(this.homey, 'getActionCard', 'plug_power_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device['setCapabilityValue']('onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_smart_set_power_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('set_power_on_behavior');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const validValues = ['off', 'on', 'previous'];
          const behavior = validValues.includes(args.behavior) ? args.behavior : 'previous';
          await setActuatorCapability(args.device, 'power_on_behavior', behavior).catch(() => {});
          this.log('[FLOW] Action set_power_on_behavior triggered:', behavior);
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action set_power_on_behavior: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = PlugSmartDriver;

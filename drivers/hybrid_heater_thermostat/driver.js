'use strict';
const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class HybridHeaterThermostatDriver extends ZigBeeDriver {
  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('HybridHeaterThermostatDriver initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    try {
      const card = this.homey.flow.getActionCard('hybrid_heater_thermostat_set_mode');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const mode = args.mode || args.value;
          await setActuatorCapability(args.device, 'thermostat_mode', mode).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action set_mode: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hybrid_heater_thermostat_set_temperature');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const temp = args.temperature || args.value;
          await setActuatorCapability(args.device, 'target_temperature', temp).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action set_temperature: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('hybrid_heater_thermostat_mode_is');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('thermostat_mode') === args.mode;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition mode_is: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = HybridHeaterThermostatDriver;

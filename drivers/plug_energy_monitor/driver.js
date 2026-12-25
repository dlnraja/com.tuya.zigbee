'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class PlugEnergyMonitorDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('PlugEnergyMonitorDriver v5.5.572 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('plug_energy_monitor_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition plug_energy_monitor_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('plug_energy_monitor_power_above');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const val = args.device.getCapabilityValue('measure_co2') || 0;
          return val > (args.threshold || 400);
      });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition plug_energy_monitor_power_above: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('plug_energy_monitor_energy_above');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const val = args.device.getCapabilityValue('measure_co2') || 0;
          return val > (args.threshold || 400);
      });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition plug_energy_monitor_energy_above: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('plug_energy_monitor_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_energy_monitor_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('plug_energy_monitor_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_energy_monitor_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('plug_energy_monitor_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_energy_monitor_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('plug_energy_monitor_reset_meter');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          this.log('[FLOW] Action plug_energy_monitor_reset_meter triggered for', args.device.getName());
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action plug_energy_monitor_reset_meter: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = PlugEnergyMonitorDriver;

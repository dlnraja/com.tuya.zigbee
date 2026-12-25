'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class HvacAirConditionerDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('HvacAirConditionerDriver v5.5.576 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    try { this.homey.flow.getDeviceTriggerCard('hvac_air_conditioner_air_conditioner_turned_on'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_air_conditioner_air_conditioner_turned_off'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_air_conditioner_air_conditioner_target_temperature_changed'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_air_conditioner_air_conditioner_measure_temperature_changed'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_air_conditioner_turned_on'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_air_conditioner_turned_off'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_air_conditioner_temp_changed'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_air_conditioner_battery_low'); } catch (e) {}

    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('hvac_air_conditioner_air_conditioner_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition hvac_air_conditioner_air_conditioner_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('hvac_air_conditioner_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition hvac_air_conditioner_is_on: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('hvac_air_conditioner_air_conditioner_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_air_conditioner_air_conditioner_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_air_conditioner_air_conditioner_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_air_conditioner_air_conditioner_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_air_conditioner_air_conditioner_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_air_conditioner_air_conditioner_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_air_conditioner_air_conditioner_set_target_temperature');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'target_temperature', args.temperature || args.value).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_air_conditioner_air_conditioner_set_target_temperature: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_air_conditioner_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_air_conditioner_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_air_conditioner_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_air_conditioner_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_air_conditioner_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_air_conditioner_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_air_conditioner_set_temperature');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'target_temperature', args.temperature || args.value).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_air_conditioner_set_temperature: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = HvacAirConditionerDriver;

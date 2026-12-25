'use strict';
const { safeFlowCard } = require('../../lib/flow/FlowCardPresence'); // P3068: undeclared legacy ids -> logged-once no-op
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

const { ZigBeeDriver } = require('homey-zigbeedriver');

class HvacDehumidifierDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('HvacDehumidifierDriver v5.5.576 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    try { safeFlowCard(this.homey, 'getDeviceTriggerCard', 'hvac_dehumidifier_dehumidifier_turned_on'); } catch (e) {}
    try { safeFlowCard(this.homey, 'getDeviceTriggerCard', 'hvac_dehumidifier_dehumidifier_turned_off'); } catch (e) {}
    try { safeFlowCard(this.homey, 'getDeviceTriggerCard', 'hvac_dehumidifier_dehumidifier_measure_humidity_changed'); } catch (e) {}
    try { safeFlowCard(this.homey, 'getDeviceTriggerCard', 'hvac_dehumidifier_dehumidifier_measure_temperature_changed'); } catch (e) {}
    try { safeFlowCard(this.homey, 'getDeviceTriggerCard', 'hvac_dehumidifier_dehumidifier_measure_power_changed'); } catch (e) {}
    try { safeFlowCard(this.homey, 'getDeviceTriggerCard', 'hvac_dehumidifier_dehumidifier_alarm_water_true'); } catch (e) {}
    try { safeFlowCard(this.homey, 'getDeviceTriggerCard', 'hvac_dehumidifier_dehumidifier_alarm_water_false'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_dehumidifier_turned_on'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_dehumidifier_turned_off'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_dehumidifier_humidity_changed'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_dehumidifier_temp_changed'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_dehumidifier_power_changed'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_dehumidifier_water_alarm'); } catch (e) {}
    try { this.homey.flow.getDeviceTriggerCard('hvac_dehumidifier_battery_low'); } catch (e) {}

    // CONDITIONS
    try {
      const card = safeFlowCard(this.homey, 'getConditionCard', 'hvac_dehumidifier_dehumidifier_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition hvac_dehumidifier_dehumidifier_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('hvac_dehumidifier_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition hvac_dehumidifier_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('hvac_dehumidifier_water_detected');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('alarm_gas') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition hvac_dehumidifier_water_detected: ${err.message}`); } }

    // ACTIONS
    try {
      const card = safeFlowCard(this.homey, 'getActionCard', 'hvac_dehumidifier_dehumidifier_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device['setCapabilityValue']('onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_dehumidifier_dehumidifier_turn_on: ${err.message}`); } }

    try {
      const card = safeFlowCard(this.homey, 'getActionCard', 'hvac_dehumidifier_dehumidifier_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device['setCapabilityValue']('onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_dehumidifier_dehumidifier_turn_off: ${err.message}`); } }

    try {
      const card = safeFlowCard(this.homey, 'getActionCard', 'hvac_dehumidifier_dehumidifier_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await args.device['setCapabilityValue']('onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_dehumidifier_dehumidifier_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_dehumidifier_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_dehumidifier_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_dehumidifier_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_dehumidifier_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_dehumidifier_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_dehumidifier_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hvac_dehumidifier_set_temperature');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'target_temperature', args.temperature || args.value).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action hvac_dehumidifier_set_temperature: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = HvacDehumidifierDriver;

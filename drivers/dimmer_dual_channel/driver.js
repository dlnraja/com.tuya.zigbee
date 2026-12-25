'use strict';

const { safeMultiply, safeParse } = require('../../lib/utils/tuyaUtils.js');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');
const { ZigBeeDriver } = require('homey-zigbeedriver');

class DimmerDualChannelDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('DimmerDualChannelDriver v5.5.578 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS

    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('dimmer_dual_channel_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition dimmer_dual_channel_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('dimmer_dual_channel_dim_above');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const val = args.device.getCapabilityValue('measure_co2') || 0;
          return val > (args.threshold || 400);
      });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition dimmer_dual_channel_dim_above: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('dimmer_dual_channel_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action dimmer_dual_channel_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('dimmer_dual_channel_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action dimmer_dual_channel_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('dimmer_dual_channel_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action dimmer_dual_channel_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('dimmer_dual_channel_set_dim');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'dim', (() => { const n = Number(args.level ?? args.brightness ?? args.value); return Number.isFinite(n) ? Math.max(0, Math.min(1, n > 1 ? n / 100 : n)) : 0; })()).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action dimmer_dual_channel_set_dim: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('dimmer_dual_channel_dim_up');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          // #113: real effect through the device's own capability listener when one matches.
          return require('../../lib/flow/PlaceholderActionWiring').run(this, 'dimmer_dual_channel_dim_up', args);
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action dimmer_dual_channel_dim_up: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('dimmer_dual_channel_dim_down');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          // #113: real effect through the device's own capability listener when one matches.
          return require('../../lib/flow/PlaceholderActionWiring').run(this, 'dimmer_dual_channel_dim_down', args);
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action dimmer_dual_channel_dim_down: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('dimmer_dual_channel_set_brightness');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'dim', (() => { const n = Number(args.brightness || args.value || 1); return Number.isFinite(n) ? Math.max(0, Math.min(1, n > 1 ? n / 100 : n)) : 0; })()).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action dimmer_dual_channel_set_brightness: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = DimmerDualChannelDriver;

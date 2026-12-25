'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class SmartBulbRgbDriver extends ZigBeeDriver {
  getDeviceById(id) {
    try {
      return super.getDeviceById(id);
    } catch (err) {
      this.error(`[CRASH-PREVENTION] Could not get device by id: ${id} - ${err.message}`);
      return null;
    }
  }

  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('SmartBulbRgbDriver v5.5.574 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    const _triggerIds = ["bulb_rgb_rgbw_bulb_rgb_smart_bulb_rgb_turned_on","bulb_rgb_rgbw_bulb_rgb_smart_bulb_rgb_turned_off","bulb_rgb_rgbw_bulb_rgb_smart_bulb_rgb_dim_changed","bulb_rgb_rgbw_bulb_rgb_turned_on","bulb_rgb_rgbw_bulb_rgb_turned_off","bulb_rgb_rgbw_bulb_rgb_battery_low"];
    for (const _tid of _triggerIds) {
      try {
        const _card = this._getFlowCard(_tid, "trigger");
        if (_card) {
          _card.registerRunListener(async (args) => {
            if (!args.device) {return;}
            args.device.emit("flow:" + _tid, args);
          });
        }
      } catch (_err) { this.error("Trigger " + _tid + ": " + _err.message); }
    }
    // END TRIGGERS
    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('bulb_rgb_rgbw_bulb_rgb_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition bulb_rgb_rgbw_bulb_rgb_smart_bulb_rgb_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('bulb_rgb_rgbw_bulb_rgb_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition bulb_rgb_rgbw_bulb_rgb_is_on: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('bulb_rgb_rgbw_bulb_rgb_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action bulb_rgb_rgbw_bulb_rgb_smart_bulb_rgb_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('bulb_rgb_rgbw_bulb_rgb_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action bulb_rgb_rgbw_bulb_rgb_smart_bulb_rgb_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('bulb_rgb_rgbw_bulb_rgb_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action bulb_rgb_rgbw_bulb_rgb_smart_bulb_rgb_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('bulb_rgb_rgbw_bulb_rgb_set_dim');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'dim', args.brightness || args.value || 1).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action bulb_rgb_rgbw_bulb_rgb_smart_bulb_rgb_set_dim: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('bulb_rgb_rgbw_bulb_rgb_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action bulb_rgb_rgbw_bulb_rgb_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('bulb_rgb_rgbw_bulb_rgb_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action bulb_rgb_rgbw_bulb_rgb_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('bulb_rgb_rgbw_bulb_rgb_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action bulb_rgb_rgbw_bulb_rgb_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('bulb_rgb_rgbw_bulb_rgb_set_brightness');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'dim', (() => { const n = Number(args.brightness || args.value || 1); return Number.isFinite(n) ? Math.max(0, Math.min(1, n > 1 ? n / 100 : n)) : 0; })()).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action bulb_rgb_rgbw_bulb_rgb_set_brightness: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = SmartBulbRgbDriver;


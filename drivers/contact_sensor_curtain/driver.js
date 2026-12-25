'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class TuyaZigbeeDriver extends ZigBeeDriver {
  getDeviceById(id) {
    try {
      return super.getDeviceById(id);
    } catch (err) {
      this.error(`[CRASH-PREVENTION] Could not get device by id: ${id} - ${err.message}`);
      return null;
    }
  }

  async onInit() {
    // Sleepy device: Use Passive Mode (SLEEPY_TUYA_56_YEARS_BUG.md)
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('curtain_motor driver v5.5.571 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    const _triggerIds = ["contact_sensor_curtain_button_pressed","contact_sensor_curtain_curtain_motor_windowcoverings_set_changed","contact_sensor_curtain_curtain_motor_dim_changed","contact_sensor_curtain_curtain_motor_battery_low","contact_sensor_curtain_curtain_motor_physical_on","contact_sensor_curtain_curtain_motor_physical_off","contact_sensor_curtain_curtain_motor_physical_single","contact_sensor_curtain_curtain_motor_lux_changed"];
    for (const _tid of _triggerIds) {
      try {
        const _card = this._getFlowCard(_tid, "trigger");
        if (_card) {
          _card.registerRunListener(async (args) => {
            if (!args.device) {return;}
            args.device.emit(`flow:${  _tid}`, args);
          });
        }
      } catch (_err) { this.error(`Trigger ${  _tid  }: ${  _err.message}`); }
    }
    // END TRIGGERS
    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_set_windowcover_9c716');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'windowcoverings_set', args.position || args.value || 0).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_set_windowcoverings_set: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_windowcoverings_open');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          // #113: real effect through the device's own capability listener when one matches.
          return require('../../lib/flow/PlaceholderActionWiring').run(this, 'contact_sensor_curtain_motor_windowcoverings_open', args);
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_windowcoverings_open: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_windowcoverings_close');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          // #113: real effect through the device's own capability listener when one matches.
          return require('../../lib/flow/PlaceholderActionWiring').run(this, 'contact_sensor_curtain_motor_windowcoverings_close', args);
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_windowcoverings_close: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_set_dim');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'dim', args.brightness || args.value || 1).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_set_dim: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_stop');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          // #113: real effect through the device's own capability listener when one matches.
          return require('../../lib/flow/PlaceholderActionWiring').run(this, 'contact_sensor_curtain_motor_stop', args);
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_stop: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_set_favorite');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          // #113: real effect through the device's own capability listener when one matches.
          return require('../../lib/flow/PlaceholderActionWiring').run(this, 'contact_sensor_curtain_motor_set_favorite', args);
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_set_favorite: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_set_brightness');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'dim', (() => { const n = Number(args.brightness || args.value || 1); return Number.isFinite(n) ? Math.max(0, Math.min(1, n > 1 ? n / 100 : n)) : 0; })()).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_set_brightness: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_set_position');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'windowcoverings_set', args.position || args.value || 0).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_set_position: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_open');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          // #113: real effect through the device's own capability listener when one matches.
          return require('../../lib/flow/PlaceholderActionWiring').run(this, 'contact_sensor_curtain_motor_open', args);
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_open: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('contact_sensor_curtain_motor_close');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          // #113: real effect through the device's own capability listener when one matches.
          return require('../../lib/flow/PlaceholderActionWiring').run(this, 'contact_sensor_curtain_motor_close', args);
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action contact_sensor_curtain_curtain_motor_close: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = TuyaZigbeeDriver;


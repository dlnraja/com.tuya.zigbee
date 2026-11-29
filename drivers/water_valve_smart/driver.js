'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');

class WaterValveSmartDriver extends ZigBeeDriver {
  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('WaterValveSmart driver v7.4.11 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    const safeRegister = (id, fn) => {
      try {
        const card = this.homey.flow.getActionCard(id);
        if (card) {card.registerRunListener(fn);}
      } catch (err) {
        if (this.developerDebugMode) {this.error(`Flow card ${id} error: ${err.message}`);}
      }
    };

    safeRegister('water_valve_smart_open', async (args) => {
      if (!args.device) {return false;}
      await args.device.setValve?.('open').catch(() => {});
      return true;
    });
    safeRegister('water_valve_smart_close', async (args) => {
      if (!args.device) {return false;}
      await args.device.setValve?.('close').catch(() => {});
      return true;
    });
    safeRegister('water_valve_smart_toggle', async (args) => {
      if (!args.device) {return false;}
      await args.device.setValve?.('toggle').catch(() => {});
      return true;
    });
    safeRegister('water_valve_smart_set_valve', async (args) => {
      if (!args.device) {return false;}
      await args.device.setValve?.(args.value).catch(() => {});
      return true;
    });

    // P3436 (forum 140352#2268, Z2M neo.ts): NEO DP109/DP101 on_with_countdown and DP104 child lock.
    safeRegister('water_valve_smart_open_with_timer', async (args) => {
      if (!args.device) {return false;}
      return args.device.openWithTimer(args.minutes);
    });
    safeRegister('water_valve_smart_set_child_lock', async (args) => {
      if (!args.device) {return false;}
      return args.device.setChildLock(args.state === 'lock');
    });

    // P3438 (forum 140352#2270, Arve FK_V02 diag 56949320): read-only status request. The
    // `maintenanceActions` manifest key is not an SDK feature (stripped at publish, P3342), so the
    // refresh_status entry was never reachable; a flow action is.
    safeRegister('water_valve_smart_refresh_status', async (args) => {
      if (!args.device || typeof args.device.refreshValveStatus !== 'function') {return false;}
      return args.device.refreshValveStatus();
    });

    this.log('[FLOW] WaterValveSmart flow cards registered');
  }

  async onPairListDevices() {
    return [];
  }
}

module.exports = WaterValveSmartDriver;

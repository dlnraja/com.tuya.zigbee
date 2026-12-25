'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class TuyaZigbeeDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('curtain_motor driver v5.5.571 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('curtain_motor_set_windowcoverings_set');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'windowcoverings_set', args.position || args.value || 0).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_set_windowcoverings_set: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('curtain_motor_windowcoverings_open');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          this.log('[FLOW] Action curtain_motor_windowcoverings_open triggered for', args.device.getName());
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_windowcoverings_open: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('curtain_motor_windowcoverings_close');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          this.log('[FLOW] Action curtain_motor_windowcoverings_close triggered for', args.device.getName());
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_windowcoverings_close: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('curtain_motor_set_dim');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'dim', args.brightness || args.value || 1).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_set_dim: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('curtain_motor_stop');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          this.log('[FLOW] Action curtain_motor_stop triggered for', args.device.getName());
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_stop: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('curtain_motor_set_favorite');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          this.log('[FLOW] Action curtain_motor_set_favorite triggered for', args.device.getName());
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_set_favorite: ${err.message}`); } }

    // v9.0.400 (fork ErnieV, Quoya M515EGBZTN): limites haute/basse via DP16
    // (border datapoint). 0=upper, 1=lower, 4=remove both. Real DP send.
    const registerLimitAction = (id, dpValue) => {
      try {
        const card = this.homey.flow.getActionCard(id);
        if (card) {
          card.registerRunListener(async (args) => {
            if (!args.device) {return false;}
            if (typeof args.device._sendTuyaDP === 'function') {
              await args.device._sendTuyaDP(16, dpValue, 'enum');
              this.log(`[FLOW] ${id}: DP16=${dpValue} sent`);
              return true;
            }
            return false;
          });
        }
      } catch (err) { if (this.developerDebugMode) { this.error(`Action ${id}: ${err.message}`); } }
    };
    registerLimitAction('curtain_motor_set_upper_limit', 0);
    registerLimitAction('curtain_motor_set_lower_limit', 1);
    registerLimitAction('curtain_motor_remove_limits', 4);

    try {
      const card = this.homey.flow.getActionCard('curtain_motor_set_brightness');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'dim', (() => { const n = Number(args.brightness || args.value || 1); return Number.isFinite(n) ? Math.max(0, Math.min(1, n > 1 ? n / 100 : n)) : 0; })()).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_set_brightness: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('curtain_motor_set_position');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'windowcoverings_set', args.position || args.value || 0).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_set_position: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('curtain_motor_open');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          this.log('[FLOW] Action curtain_motor_open triggered for', args.device.getName());
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_open: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('curtain_motor_close');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          // Generic action handler
          this.log('[FLOW] Action curtain_motor_close triggered for', args.device.getName());
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action curtain_motor_close: ${err.message}`); } }

    // P2799: open/close/stop/favorite cards above were log-only; wire them to the
    // device capability listeners (lazy require, never blocks init).
    try {
      const { wireCoverActions } = require('../../lib/covers/CoverFlowActions');
      wireCoverActions(this, {
        open: [
          'curtain_motor_windowcoverings_open',
          'curtain_motor_open'
        ],
        close: [
          'curtain_motor_windowcoverings_close',
          'curtain_motor_close'
        ],
        stop: [
          'curtain_motor_stop'
        ],
        favorite: [
          'curtain_motor_set_favorite'
        ]
      });
    } catch (err) { this.error('[FLOW] cover action wiring failed:', err.message); }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = TuyaZigbeeDriver;

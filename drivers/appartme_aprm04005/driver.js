'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');

// P3548 exact-pair driver (_TZE284_fziifcxj | TS0601). No existing driver carried this datapoint layout.
// Flow wiring (P3065/P2449): the two window triggers are the P2747 emitter
// candidate ids (<driver>_<cap>_changed), so BaseUnifiedDevice fires them when
// DP15/DP14 paint window_open / window_detection. Conditions and the
// set_window_detection action are registered here (TRV pattern).
class AppartmeAprm04005Driver extends ZigBeeDriver {
  async onInit() {
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // ACTION: Set window detection (DP14, writable bool via the profile listener).
    try {
      const windowCard = this.homey.flow.getActionCard('appartme_aprm04005_set_window_detection');
      if (windowCard) {
        windowCard.registerRunListener(async (args) => {
          if (!args.device) { return false; }
          const enabled = args.mode === 'on';
          if (typeof args.device.triggerCapabilityListener === 'function') {
            await args.device.triggerCapabilityListener('window_detection', enabled);
            return true;
          }
          return false;
        });
      }
    } catch (err) {
      this.error('Flow card set_window_detection error:', err.message);
    }

    // CONDITION: Window is open (DP15 state).
    try {
      const openCond = this.homey.flow.getConditionCard('appartme_aprm04005_window_open_status');
      if (openCond) {
        openCond.registerRunListener(async (args) => {
          if (!args.device) { return false; }
          return args.device.getCapabilityValue('window_open') === true;
        });
      }
    } catch (err) {
      this.error('Flow card window_open_status condition error:', err.message);
    }

    // CONDITION: Window detection is on (DP14).
    try {
      const detectionCond = this.homey.flow.getConditionCard('appartme_aprm04005_window_detection_is_on');
      if (detectionCond) {
        detectionCond.registerRunListener(async (args) => {
          if (!args.device) { return false; }
          return args.device.getCapabilityValue('window_detection') === true;
        });
      }
    } catch (err) {
      this.error('Flow card window_detection_is_on condition error:', err.message);
    }
  }
}

module.exports = AppartmeAprm04005Driver;

'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');

/** P3594 NodOn SIN-4-FP-21 pilot-wire module: flow cards for the custom pilot_wire_mode capability. */
class PilotWireNodOnDriver extends ZigBeeDriver {
  async onInit() {
    await super.onInit();
    if (this._cards) {return;}
    this._cards = true;
    const get = (kind, id) => { try { return this.homey.flow[kind](id); } catch (e) { this.error(id + ': ' + e.message); return null; } };
    this._modeChanged = get('getDeviceTriggerCard', 'pilot_wire_nodon_mode_changed');
    const isCard = get('getConditionCard', 'pilot_wire_nodon_mode_is');
    if (isCard) {isCard.registerRunListener(async ({ device, mode }) => device.getCapabilityValue('pilot_wire_mode') === mode);}
    const setCard = get('getActionCard', 'pilot_wire_nodon_set_mode');
    if (setCard) {setCard.registerRunListener(async ({ device, mode }) => device.setPilotWireMode(mode));}
    const resetCard = get('getActionCard', 'pilot_wire_nodon_reset_meter');
    if (resetCard) {resetCard.registerRunListener(async ({ device }) => device.resetMeter());}
  }

  triggerModeChanged(device, mode, previous) {
    if (!this._modeChanged) {return;}
    this._modeChanged.trigger(device, { mode, previous: previous || '' }, {}).catch((e) => this.error('mode trigger:', e.message));
  }
}

module.exports = PilotWireNodOnDriver;

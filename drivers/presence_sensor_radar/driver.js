'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');

/**
 * v5.5.580: CRITICAL FIX - Flow card run listeners were missing
 */
class PresenceSensorRadarDriver extends ZigBeeDriver {

  // WHY(P3384): official Z2M couple for Moes ZHT-S01 (wall thermostat) was listed
  // on this radar driver by casing expansion. Keep the same device id (no re-pair)
  // by instantiating the wall thermostat class for this exact couple only.
  onMapDeviceClass(device) {
    try {
      const { isZhtS01Couple } = require('../../lib/thermostats/ZhtS01Map');
      const data = device && typeof device.getData === 'function' ? device.getData() : (device && device.data) || {};
      const mfr = (device && device.manufacturerName) || data.manufacturerName || data.manufacturer || '';
      const pid = data.productId || data.modelId || 'TS0601';
      if (isZhtS01Couple(mfr, pid)) {
        return require('../wall_thermostat/device');
      }
    } catch (_e) { /* keep radar class */ }
    return require('./device');
  }

  async onInit() {
    this.log('PresenceSensorRadarDriver v5.5.580 initialized');
    this._registerFlowCards();
  }

  // WHY(P3547): the exact-pair presence_sensor_radar_zg205za driver reuses this
  // class but must register ITS OWN cards (Homey binds flow cards per driver; a
  // re-export never inherits the other driver's cards). `prefix` is the card id
  // prefix, `only` an optional Set of card suffixes to register (the ZG-205Z/A
  // profile can only fire a subset: no zones, no temperature/humidity, no
  // movement classification, no distance value, non-split motion). Defaults keep
  // the historic full presence_sensor_radar set: no behaviour change here.
  // Card ids stay LITERAL for the default driver: the P2524/P2526/P2534/P2589/
  // P2826 locks grep them, and the dead-flow-autowire builder (P2803) treats
  // template suffixes as handled for EVERY driver, so `${p}_...` ids here
  // would silently unmap other drivers' motion/presence cards. Subclass ids
  // are derived by _prefixedCardId.
  _registerFlowCards(prefix = 'presence_sensor_radar', only = null) {
    const want = (suffix) => !only || only.has(suffix);
    const idFor = (defaultId) => this._prefixedCardId(defaultId, prefix);
    // WHY(P2526 / VicHY 74e5cae7): register ALL compose conditions - motion_active was
    // declared but never wired; users confuse native motion WHEN vs custom presence WHEN.
    // WHY(P2534 / #2240): warm trigger cards so getDeviceTriggerCard().trigger works after tip.
    // WHY(P2826 / VicHY #2255): warm EVERY declared WHEN card so Advanced Flows
    // does not drop/reload cards that Homey never saw getDeviceTriggerCard on.
    for (const id of [
      'presence_sensor_radar_presence_detected',
      'presence_sensor_radar_presence_cleared',
      'presence_sensor_radar_motion_detected',
      'presence_sensor_radar_motion_cleared',
      'presence_sensor_radar_illuminance_changed',
      'presence_sensor_radar_distance_changed',
      'presence_sensor_radar_zone1_presence',
      'presence_sensor_radar_zone2_presence',
      'presence_sensor_radar_zone3_presence',
      'presence_sensor_radar_movement_classificatio_ee75a',
      'presence_sensor_radar_temperature_changed',
      'presence_sensor_radar_humidity_changed',
    ]) {
      if (!want(id.slice('presence_sensor_radar_'.length))) {continue;}
      try {
        this.homey.flow.getDeviceTriggerCard(idFor(id));
      } catch (_e) { /* soft - compose may omit zone cards */ }
    }
    const conditionCards = [
      {
        // WHY(P2524): condition must accept alarm_human OR alarm_motion (presence==motion)
        id: 'presence_sensor_radar_is_present',
        suffix: 'is_present',
        fn: async (args) => {
          const d = args.device;
          return d.getCapabilityValue('alarm_motion') === true
            || d.getCapabilityValue('alarm_human') === true;
        }
      },
      {
        id: 'presence_sensor_radar_motion_active',
        suffix: 'motion_active',
        fn: async (args) => {
          const d = args.device;
          return d.getCapabilityValue('alarm_motion') === true
            || d.getCapabilityValue('alarm_human') === true;
        }
      },
      {
        id: 'presence_sensor_radar_illuminance_above',
        suffix: 'illuminance_above',
        fn: async (args) => {
          const lux = args.device.getCapabilityValue('measure_luminance') || 0;
          return lux > (args.lux || 100);
        }
      },
      {
        id: 'presence_sensor_radar_distance_within',
        suffix: 'distance_within',
        fn: async (args) => {
          const distance = args.device.getCapabilityValue('measure_luminance.distance') || 0;
          return distance <= (args.distance || 300);
        }
      },
      {
        id: 'presence_sensor_radar_zone_active',
        suffix: 'zone_active',
        fn: async (args) => {
          const z = String(args.zone || '1');
          const cap = `alarm_motion.zone${z}`;
          return args.device.getCapabilityValue(cap) === true;
        }
      },
      {
        id: 'presence_sensor_radar_movement_is',
        suffix: 'movement_is',
        fn: async (args) => {
          const wanted = String(args.classification || 'none');
          const got = String(args.device.getCapabilityValue('measure_motion.classification') || 'none');
          return got === wanted;
        }
      }
    ];

    for (const { id, suffix, fn } of conditionCards) {
      if (!want(suffix)) {continue;}
      try {
        const card = this.homey.flow.getConditionCard(idFor(id));
        if (card) {
          card.registerRunListener(async (args) => {
            if (!args.device) {return false;}
            return fn(args);
          });
          this.log(`[FLOW] Condition ${idFor(id)} registered`);
        }
      } catch (err) {
        if (this.developerDebugMode) { this.error(`[FLOW] Condition ${idFor(id)} registration error: ${err.message}`); }
      }
    }

    // WHY(P2589): Flow action - clear stuck Occupied without unplug (same Contre quoi as ZHA refresh)
    if (want('clear_presence')) {
      try {
        const clearCard = this.homey.flow.getActionCard(idFor('presence_sensor_radar_clear_presence'));
        if (clearCard) {
          clearCard.registerRunListener(async (args) => {
            const d = args.device;
            if (!d) {return false;}
            if (typeof d.forceClearPresence === 'function') {
              await d.forceClearPresence();
            } else if (typeof d.clearStuckPresence === 'function') {
              await d.clearStuckPresence({ source: 'flow' });
            } else {
              return false;
            }
            return true;
          });
          this.log(`[FLOW] Action ${idFor('presence_sensor_radar_clear_presence')} registered`);
        }
      } catch (err) {
        if (this.developerDebugMode) {
          this.error(`[FLOW] clear_presence registration error: ${err.message}`);
        }
      }
    }

    this.log('[FLOW] Presence sensor radar flow cards registered');
  }

  // WHY(P3547): re-prefix a default literal card id for a subclass driver
  // (zg205za). Default prefix: identity, no behaviour change here.
  _prefixedCardId(defaultId, prefix) {
    return prefix === 'presence_sensor_radar'
      ? defaultId
      : defaultId.replace('presence_sensor_radar_', `${prefix}_`);
  }
}

module.exports = PresenceSensorRadarDriver;

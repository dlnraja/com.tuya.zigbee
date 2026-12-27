'use strict';

const AltControlCards = require('../altcontrol/AltControlCards');
const { deviceIdOf } = AltControlCards;

/**
 * UniversalFlowCardLoader - v5.5.597
 * Fixes forum posts 1015/1016: Dynamic FlowCard listeners for sub-capabilities
 */

class UniversalFlowCardLoader {
  constructor(homey) {
    this.homey = homey;
    this.log = (...args) => {
      try {
        if (!homey || homey.isDestroyed) {return;}
        homey.app?.log?.('[FLOW-LOADER]', ...args);
      } catch (e) {
        return;
      }
    };
    this._registered = { triggers: new Set(), conditions: new Set(), actions: new Set() };
  }

  _safeHandler(handler, name, defaultVal = false) {
    return async (args, state) => {
      try {
        if (!args?.device?.getCapabilityValue) {return defaultVal;}
        return await handler(args, state);
      } catch (e) {
        this.log(`[FLOW-LOADER] ${name}: run listener error: ${e.message}`);
        return defaultVal;
      }
    };
  }

  async initialize() {
    this.log('Initializing v5.5.597...');
    await this._registerGenericDPCards();
    await this._registerTypedDpCards();
    await this._registerSubCapabilityCards();
    // WHY(P2449): fleet-wire declared brightness/scene/rotate cards left dead in compose
    try {
      const { autoWireDeclaredFlowCards } = require('./DeclaredFlowCardAutoWire');
      autoWireDeclaredFlowCards(this.homey, { log: (...a) => this.log(...a) });
    } catch (e) {
      this.log('P2449 auto-wire error:', e.message);
    }
    // WHY(P2635): fleet-wire switch/actuator Then/And cards (gang on/off/toggle)
    try {
      const { autoWireSwitchActuatorFlows } = require('./SwitchActuatorFlowAutoWire');
      autoWireSwitchActuatorFlows(this.homey, { log: (...a) => this.log(...a) });
    } catch (e) {
      this.log('P2635 switch auto-wire error:', e.message);
    }
    // WHY(P2803): title-mapped conditions that had no run listener (Bastien flow audit, generic)
    try {
      const { registerDeadConditions } = require('./DeadFlowAutoWire');
      registerDeadConditions(this.homey, { log: (...a) => this.log(...a) });
    } catch (e) {
      this.log('P2803 dead-condition wire error:', e.message);
    }
    // WHY(P3077 batch 6): "Power exceeds threshold" cards compare the flow's own threshold arg; registered
    // after autoWireDeclaredFlowCards so it replaces the generic pass-through run listener
    try {
      const { registerDeadTriggerArgs } = require('./DeadFlowAutoWire');
      registerDeadTriggerArgs(this.homey, { log: (...a) => this.log(...a) });
    } catch (e) {
      this.log('P3077 threshold-trigger wire error:', e.message);
    }
    // WHY(P2802): TaHoma-style cover extras (position+tilt, Identify), paced by P2801 queue
    try {
      const { registerCoverTahomaCards } = require('../covers/CoverTahomaActions');
      registerCoverTahomaCards(this.homey, { log: (...a) => this.log(...a) });
    } catch (e) {
      this.log('P2802 cover cards error:', e.message);
    }
    // WHY(P3030): "is moving" condition + "movement finished" trigger (TaHoma-style, topic 35206)
    try {
      const { registerCoverMotionCards } = require('../covers/CoverMotionTracker');
      registerCoverMotionCards(this.homey, { log: (...a) => this.log(...a) });
    } catch (e) {
      this.log('P3030 cover motion cards error:', e.message);
    }
    // WHY(P3380 / forum 21313 #296): universal escape hatches (any-device DP send/trigger/condition,
    // raw ZCL, user DP->capability map, opt-in Tuya cloud scene). Additive, own module.
    try {
      this._alt = new AltControlCards(this.homey, { log: (...a) => this.log(...a) });
      this._alt.register();
    } catch (e) {
      this.log('P3380 alt-control cards error:', e.message);
    }
    this.log(`[OK] Done: ${this._registered.triggers.size}T/${this._registered.conditions.size}C/${this._registered.actions.size}A`);
  }

  async _registerGenericDPCards() {
    // DP Trigger
    try {
      // WHY(#560 log "invalid_flow_card_id"): tuya_dp_received is an APP trigger with a device arg
      // (flow.triggers), not a driver device trigger. Use the app card and match the device in the listener.
      const dpRunListener = async (args, state) => {
        if (args.device && state?.deviceId && deviceIdOf(args.device) !== state.deviceId) {return false;}
        if (!state?.deviceId && args.device?.isFrankeverFkV02) {return false;}
        return args.dp === 0 || args.dp === (state && state.dp);
      };
      // WHY(#560): register on every reachable view of the card (device + app); the first that fires wins
      for (const mode of ['device', 'app']) {
        const card = this._dpReceivedCard(mode);
        if (card && typeof card.registerRunListener === 'function') {
          card.registerRunListener(dpRunListener);
          this._registered.triggers.add('tuya_dp_received');
        }
      }
    } catch (e) { this.log('tuya_dp_received error:', e.message); }

    // DP Condition
    try {
      const card = this.homey.flow.getConditionCard('tuya_dp_equals');
      if (card) {
        card.registerRunListener(this._safeHandler(async (args) => {
          const dpVals = args.device.getStoreValue?.('lastDPValues') || {};
          return String(dpVals[args.dp]) === String(args.value);
        }, 'tuya_dp_equals'));
        this._registered.conditions.add('tuya_dp_equals');
      }
    } catch (e) { this.log('tuya_dp_equals error:', e.message); }

    // DP Action
    try {
      const card = this.homey.flow.getActionCard('tuya_dp_send');
      if (card) {
        card.registerRunListener(this._safeHandler(async (args) => {
          // v9.0.387 SEC: validation défense en profondeur - DP entier 1-255,
          // valeur contrainte (bool / nombre 32-bit signé / chaîne <= 255 chars).
          // Tout le reste est rejeté : pas d'objets, pas de payloads géants.
          const dp = Number(args.dp);
          if (!Number.isInteger(dp) || dp < 1 || dp > 255) {
            this.log(`[FLOW-LOADER] tuya_dp_send: DP invalide (${args.dp})`);
            return false;
          }
          let value;
          const raw = args.value;
          if (raw === 'true' || raw === true) {value = true;}
          else if (raw === 'false' || raw === false) {value = false;}
          else if (typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) <= 2147483647) {value = Math.round(raw);}
          else if (typeof raw === 'string') {
            const num = Number(raw);
            if (raw.trim() !== '' && Number.isFinite(num) && Math.abs(num) <= 2147483647) {
              value = Math.round(num);
            } else if (raw.length <= 255) {
              value = raw;
            } else {
              this.log(`[FLOW-LOADER] tuya_dp_send: chaîne trop longue (${raw.length} > 255)`);
              return false;
            }
          } else {
            this.log(`[FLOW-LOADER] tuya_dp_send: type de valeur refusé (${typeof raw})`);
            return false;
          }

          const d = args.device;
          if (d.sendDP) {return await d.sendDP(dp, value), true;}
          if (d._sendTuyaDP) {return await d._sendTuyaDP(dp, value), true;}
          if (d.tuyaEF00Manager?.sendDP) {return await d.tuyaEF00Manager.sendDP(dp, value), true;}
          if (typeof d._setDP === 'function') {return await d._setDP(dp, value), true;}
          if (typeof d.setDP === 'function') {return await d.setDP(dp, value), true;}
          return false;
        }, 'tuya_dp_send'));
        this._registered.actions.add('tuya_dp_send');
      }
    } catch (e) { this.log('tuya_dp_send error:', e.message); }
  }

  async _registerTypedDpCards() {
    // v9.0.387 SEC: tuya_dp_send_typed - handler avec validation par type
    try {
      const card = this.homey.flow.getActionCard('tuya_dp_send_typed');
      if (card) {
        card.registerRunListener(this._safeHandler(async (args) => {
          const dp = Number(args.dp);
          if (!Number.isInteger(dp) || dp < 1 || dp > 255) {return false;}
          const type = args.dp_type;
          const raw = String(args.value ?? '');
          let value;

          switch (type) {
          case 'bool':
            if (!/^(true|false|0|1)$/i.test(raw)) {return false;}
            value = /^(true|1)$/i.test(raw);
            break;
          case 'value': {
            const n = Number(raw);
            if (!Number.isFinite(n) || Math.abs(n) > 2147483647) {return false;}
            value = Math.round(n);
            break;
          }
          case 'enum': {
            const n = Number(raw);
            if (!Number.isInteger(n) || n < 0 || n > 255) {return false;}
            value = n;
            break;
          }
          case 'string':
            if (raw.length > 255) {return false;}
            value = raw;
            break;
          case 'raw':
            if (!/^([0-9a-fA-F]{2}){1,64}$/.test(raw.replace(/\s+/g, ''))) {return false;}
            value = Buffer.from(raw.replace(/\s+/g, ''), 'hex');
            break;
          case 'bitmap': {
            const n = Number(raw);
            if (!Number.isInteger(n) || n < 0 || n > 4294967295) {return false;}
            value = n;
            break;
          }
          default:
            this.log(`[FLOW-LOADER] tuya_dp_send_typed: type refusé (${type})`);
            return false;
          }

          const d = args.device;
          if (typeof d.sendTuyaDP === 'function') {return await d.sendTuyaDP(dp, value, type), true;}
          if (d.sendDP) {return await d.sendDP(dp, value), true;}
          if (d._sendTuyaDP) {return await d._sendTuyaDP(dp, value), true;}
          if (d.tuyaEF00Manager?.sendDP) {return await d.tuyaEF00Manager.sendDP(dp, value), true;}
          if (typeof d.setDP === 'function') {return await d.setDP(dp, value), true;}
          return false;
        }, 'tuya_dp_send_typed'));
        this._registered.actions.add('tuya_dp_send_typed');
      }
    } catch (e) { this.log('tuya_dp_send_typed error:', e.message); }

    // Condition: last known DP type matches (from tuya_dp_received store)
    try {
      const card = this.homey.flow.getConditionCard('tuya_dp_type_is');
      if (card) {
        card.registerRunListener(this._safeHandler(async (args) => {
          const dp = Number(args.dp);
          const want = args.dp_type?.id || args.dp_type;
          if (!Number.isInteger(dp) || !want) {return false;}
          const types = args.device.getStoreValue?.('lastDPTypes') || {};
          const got = types[String(dp)] || types[dp];
          return got === want;
        }, 'tuya_dp_type_is'));
        this._registered.conditions.add('tuya_dp_type_is');
      }
    } catch (e) { this.log('tuya_dp_type_is error:', e.message); }
  }

  async _registerSubCapabilityCards() {
    // Universal sub-capability trigger
    try {
      const card = this.homey.flow.getDeviceTriggerCard('sub_capability_changed');
      if (card) {
        card.registerRunListener(async (args, state) => 
          !args.capability || args.capability === state.capability
        );
        this._registered.triggers.add('sub_capability_changed');
      }
    } catch (e) { this.log('sub_capability_changed error:', e.message); }

    // Universal sub-capability condition
    try {
      const card = this.homey.flow.getConditionCard('sub_capability_is');
      if (card) {
        card.registerRunListener(this._safeHandler(async (args) => {
          const rawCap = args.capability?.id || args.capability;
          if (!rawCap || typeof rawCap !== 'string') {return false;}
          const deviceCaps = typeof args.device.getCapabilities === 'function' ? args.device.getCapabilities() : [];
          const cap = deviceCaps.find(c => c.toLowerCase() === rawCap.toLowerCase()) || rawCap;
          const val = args.device.getCapabilityValue(cap);
          return val === args.value || val === true;
        }, 'sub_capability_is'));
        this._registered.conditions.add('sub_capability_is');
      }
    } catch (e) { this.log('sub_capability_is error:', e.message); }

    // Universal sub-capability action
    try {
      const card = this.homey.flow.getActionCard('sub_capability_set');
      if (card) {
        card.registerRunListener(this._safeHandler(async (args) => {
          // v5.11.16 SEC: Validate capability exists on device before setting (caseless + object safe)
          const rawCap = args.capability?.id || args.capability;
          if (!rawCap || typeof rawCap !== 'string') {return false;}
          const deviceCaps = typeof args.device.getCapabilities === 'function' ? args.device.getCapabilities() : [];
          const cap = deviceCaps.find(c => c.toLowerCase() === rawCap.toLowerCase())
            || (args.device.hasCapability(rawCap) ? rawCap : null);
          if (!cap) {
            return false;
          }
          this.log(`[FLOW] sub_capability_set called for ${cap} = ${args.value}`);
          if (typeof args.device.triggerCapabilityListener === 'function') {
            await args.device.triggerCapabilityListener(cap, args.value);
          } else if (typeof args.device.setCapabilityValue === 'function') {
            await args.device.setCapabilityValue(cap, args.value).catch(() => {});
          } else if (typeof args.device.tx === 'function') {
            await args.device.tx({ capability: cap, value: args.value });
          }
          return true;
        }, 'sub_capability_set'));
        this._registered.actions.add('sub_capability_set');
      }
    } catch (e) { this.log('sub_capability_set error:', e.message); }

    // Universal dim sub-capability action (dim.channel2, dim.valve_1 ...): Homey generates no cards for sub-capabilities.
    try {
      const card = this.homey.flow.getActionCard('sub_dim_set');
      if (card) {
        card.registerRunListener(this._safeHandler(async (args) => {
          const rawCap = args.capability?.id || args.capability;
          if (!rawCap || typeof rawCap !== 'string' || !/^dim\./i.test(rawCap.trim())) {return false;}
          const deviceCaps = typeof args.device.getCapabilities === 'function' ? args.device.getCapabilities() : [];
          const cap = deviceCaps.find(c => c.toLowerCase() === rawCap.trim().toLowerCase());
          if (!cap) {return false;}
          const value = Math.max(0, Math.min(1, Number(args.value)));
          if (!Number.isFinite(value)) {return false;}
          if (typeof args.device.triggerCapabilityListener === 'function') {
            await args.device.triggerCapabilityListener(cap, value);
          } else if (typeof args.device.setCapabilityValue === 'function') {
            await args.device.setCapabilityValue(cap, value).catch(() => {});
          }
          return true;
        }, 'sub_dim_set'));
        this._registered.actions.add('sub_dim_set');
      }
    } catch (e) { this.log('sub_dim_set error:', e.message); }

    // Universal sub-capability toggle (LOADER_MANAGED - must register here)
    try {
      const card = this.homey.flow.getActionCard('sub_capability_toggle');
      if (card) {
        card.registerRunListener(this._safeHandler(async (args) => {
          const rawCap = args.capability?.id || args.capability;
          if (!rawCap || typeof rawCap !== 'string') {return false;}
          const deviceCaps = typeof args.device.getCapabilities === 'function' ? args.device.getCapabilities() : [];
          const cap = deviceCaps.find(c => c.toLowerCase() === rawCap.toLowerCase())
            || (args.device.hasCapability(rawCap) ? rawCap : null);
          if (!cap) {
            return false;
          }
          const cur = args.device.getCapabilityValue(cap);
          const next = !cur;
          this.log(`[FLOW] sub_capability_toggle ${cap}: ${cur} -> ${next}`);
          if (typeof args.device.triggerCapabilityListener === 'function') {
            await args.device.triggerCapabilityListener(cap, next);
          } else if (typeof args.device.safeSetCapabilityValue === 'function') {
            await args.device.safeSetCapabilityValue(cap, next).catch(() => {});
          } else if (typeof args.device.setCapabilityValue === 'function') {
            await args.device.setCapabilityValue(cap, next).catch(() => {});
          } else if (typeof args.device.tx === 'function') {
            await args.device.tx({ capability: cap, value: next });
          }
          return true;
        }, 'sub_capability_toggle'));
        this._registered.actions.add('sub_capability_toggle');
      }
    } catch (e) { this.log('sub_capability_toggle error:', e.message); }

    // v5.9.15: Fallback Multi-Gang specific cards (Issue #170) with 5-tier cascade
    try {
      const turnOnCard = this.homey.flow.getActionCard('switch_multi_gang_turn_on');
      if (turnOnCard) {
        turnOnCard.registerRunListener(this._safeHandler(async (args) => {
          const gangNum = parseInt(args.gang?.id || args.gang) || 1;
          const capName = `onoff.${gangNum}`;
          this.log(`[FLOW] switch_multi_gang_turn_on for gang ${gangNum}`);
          if (typeof args.device._setGangOnOff === 'function') {
            await args.device._setGangOnOff(gangNum, true);
            return true;
          }
          if (typeof args.device.setGangOnOff === 'function') {
            await args.device.setGangOnOff(gangNum, true);
            return true;
          }
          if (args.device.hasCapability && args.device.hasCapability(capName)) {
            if (typeof args.device.triggerCapabilityListener === 'function') {
              await args.device.triggerCapabilityListener(capName, true);
              return true;
            }
            await args.device.setCapabilityValue(capName, true).catch(() => {});
            return true;
          }
          if (gangNum === 1 && args.device.hasCapability && args.device.hasCapability('onoff')) {
            if (typeof args.device.triggerCapabilityListener === 'function') {
              await args.device.triggerCapabilityListener('onoff', true);
              return true;
            }
            await args.device.setCapabilityValue('onoff', true).catch(() => {});
            return true;
          }
          if (typeof args.device.tx === 'function') {
            const r = await args.device.tx({ capability: capName, value: true });
            if (r?.ok) {return true;}
          }
          return false;
        }, 'switch_multi_gang_turn_on'));
      }
      
      const turnOffCard = this.homey.flow.getActionCard('switch_multi_gang_turn_off');
      if (turnOffCard) {
        turnOffCard.registerRunListener(this._safeHandler(async (args) => {
          const gangNum = parseInt(args.gang?.id || args.gang) || 1;
          const capName = `onoff.${gangNum}`;
          this.log(`[FLOW] switch_multi_gang_turn_off for gang ${gangNum}`);
          if (typeof args.device._setGangOnOff === 'function') {
            await args.device._setGangOnOff(gangNum, false);
            return true;
          }
          if (typeof args.device.setGangOnOff === 'function') {
            await args.device.setGangOnOff(gangNum, false);
            return true;
          }
          if (args.device.hasCapability && args.device.hasCapability(capName)) {
            if (typeof args.device.triggerCapabilityListener === 'function') {
              await args.device.triggerCapabilityListener(capName, false);
              return true;
            }
            await args.device.setCapabilityValue(capName, false).catch(() => {});
            return true;
          }
          if (gangNum === 1 && args.device.hasCapability && args.device.hasCapability('onoff')) {
            if (typeof args.device.triggerCapabilityListener === 'function') {
              await args.device.triggerCapabilityListener('onoff', false);
              return true;
            }
            await args.device.setCapabilityValue('onoff', false).catch(() => {});
            return true;
          }
          if (typeof args.device.tx === 'function') {
            const r = await args.device.tx({ capability: capName, value: false });
            if (r?.ok) {return true;}
          }
          return false;
        }, 'switch_multi_gang_turn_off'));
      }
    } catch (e) { this.log('switch_multi_gang_turn error:', e.message); }
  }

  // Called by device to trigger sub-capability flow
  // WHY(P2659/Bastien 4c0d232b): compose tokens declare value as string - Homey rejects boolean.
  async triggerSubCapabilityChanged(device, capability, value) {
    try {
      const card = this.homey.flow.getDeviceTriggerCard('sub_capability_changed');
      if (card) {
        await card.trigger(device, {
          capability: String(capability ?? ''),
          value: value == null ? '' : String(value),
        }, {});
      }
    } catch (e) { this.log('triggerSubCapabilityChanged error:', e.message); }
  }

  _dpReceivedCard(mode) {
    // WHY(#560 / P2816): the app card can be reached as a device trigger OR an app trigger depending on the
    // Homey build; the old cache retried the SAME failing lookup on every DP (invalid_flow_card_id spam).
    // `mode` = 'device' | 'app'. Without it, return the mode that last worked (or device first).
    if (!mode) {
      if (this._dpModeOk) { mode = this._dpModeOk; }
      else { mode = this._dpModeFailed && this._dpModeFailed.has('device') ? 'app' : 'device'; }
    }
    this._dpCards = this._dpCards || {};
    if (this._dpCards[mode] !== undefined) { return this._dpCards[mode]; }
    let card = null;
    try {
      if (mode === 'device') {
        card = this.homey.flow.getDeviceTriggerCard('tuya_dp_received');
        if (card) { card._isDeviceCard = true; }
      } else {
        card = this.homey.flow.getTriggerCard('tuya_dp_received');
      }
    } catch (_e) { card = null; }
    if (card && card.__flowGuardNoop) { card = null; }
    this._dpCards[mode] = card;
    return card;
  }

  async _fireDPReceivedCard(device, dp, value) {
    if (this._dpTriggerDead) { return; }
    // P3649: rate-limit rapid numeric/analog DP streams (e.g. 3-4 Hz dB updates) to avoid
    // saturating Homey Flow IPC; first frame and discrete/boolean changes fire immediately.
    if (typeof value === 'number' && device && !isValveFeedback(device, dp)) {
      if (!this._p3649FlowTriggerAt) { this._p3649FlowTriggerAt = new WeakMap(); }
      let dpMap = this._p3649FlowTriggerAt.get(device);
      if (!dpMap) { dpMap = Object.create(null); this._p3649FlowTriggerAt.set(device, dpMap); }
      const now = Date.now();
      const k = String(dp);
      const last = dpMap[k];
      if (last !== undefined && now - last < DP_FLOW_THROTTLE_MS) { return; }
      dpMap[k] = now;
    }
    const deviceId = deviceIdOf(device);
    const failed = this._dpModeFailed || (this._dpModeFailed = new Set());
    const order = this._dpModeOk ? [this._dpModeOk] : ['device', 'app'].filter((m) => !failed.has(m));
    for (const mode of order) {
      const card = this._dpReceivedCard(mode);
      if (!card) { failed.add(mode); continue; }
      try {
        if (card._isDeviceCard) { await card.trigger(device, { dp, value: String(value) }, { dp, value, deviceId }); }
        else { await card.trigger({ dp, value: String(value) }, { dp, value, deviceId }); }
        this._dpModeOk = mode;
        return;
      } catch (e) {
        if (/invalid_flow_card_id|invalid flow card/i.test(String((e && e.message) || e))) {
          // WHY(#560): remember the dead path (log once) and try the other one on the same DP
          failed.add(mode);
          this._dpModeOk = null;
          this.log(`[FLOW-LOADER] tuya_dp_received via ${mode} card unavailable (${e.message}); trying alternative`);
          continue;
        }
        throw e;
      }
    }
    if (failed.has('device') && failed.has('app')) {
      this._dpTriggerDead = true;
      this.log('[FLOW-LOADER] tuya_dp_received flow trigger unavailable on this Homey build; skipping quietly (DP values are still stored)');
    }
  }

  // Called by device to trigger DP received flow
  async triggerDPReceived(device, dp, value, dpType = null) {
    try {
      try {
        await this._fireDPReceivedCard(device, dp, value);
      } catch (e) {
        this.log('triggerDPReceived trigger error:', e.message);
      }
      // P3380: user DP map + any-device trigger (only fires when a flow watches this device)
      if (this._alt) { this._alt.onDp(device, dp, value, dpType).catch(() => {}); }
      // Store for condition checks (must run even when the trigger fails)
      // Store for condition checks
      // WHY(P3075/t613u, Bastien OOM 17-18/10): every frame rewrote the whole device store twice
      // (Homey serialises the full store on each setStoreValue). Bursts (ZG-301Z repeats) now
      // write only when the DP value or type really changed. Same stored data, fewer writes.
      const vals = device.getStoreValue?.('lastDPValues') || {};
      if (!sameDpValue(vals[dp], value)) {
        vals[dp] = value;
        // P3649: throttle numeric/analog lastDPValues disk writes (>=60s per device+dp)
        // while keeping discrete/boolean changes immediate (P3075 compatible).
        let shouldPersist = true;
        if (typeof value === 'number' && device && !isValveFeedback(device, dp)) {
          if (!this._p3649LastDpStoreAt) { this._p3649LastDpStoreAt = new WeakMap(); }
          let dpMap = this._p3649LastDpStoreAt.get(device);
          if (!dpMap) { dpMap = Object.create(null); this._p3649LastDpStoreAt.set(device, dpMap); }
          const now = Date.now();
          const k = String(dp);
          const last = dpMap[k];
          if (last !== undefined && now - last < DP_STORE_THROTTLE_MS) {
            shouldPersist = false;
          } else {
            dpMap[k] = now;
          }
        }
        if (shouldPersist) {
          await device.setStoreValue?.('lastDPValues', vals);
        }
      }

      let type = dpType;
      if (!type) {
        if (typeof value === 'boolean') {type = 'bool';}
        else if (typeof value === 'number') {type = 'value';}
        else if (Buffer.isBuffer(value)) {type = 'raw';}
        else if (typeof value === 'string') {type = 'string';}
      }
      if (type) {
        const types = device.getStoreValue?.('lastDPTypes') || {};
        if (types[String(dp)] !== type) {
          types[String(dp)] = type;
          await device.setStoreValue?.('lastDPTypes', types);
        }
      }
    } catch (e) {
      this.log('triggerDPReceived error:', e.message);
    }
  }
}

// P3649: rate-limit windows for high-frequency numeric/analog DP streams.
const DP_FLOW_THROTTLE_MS = 3000;
const DP_STORE_THROTTLE_MS = 60000;

// Discrete changes from this valve must reach Flow and storage even when
// the motor moves faster than the generic analog sample windows.
function isValveFeedback(device, dp) {
  return device?.isFrankeverFkV02 === true
    && [1, 27, 101, 102].includes(Number(dp));
}

// P3075: true when a stored last-DP value already equals the incoming one (primitives, Buffers).
function sameDpValue(a, b) {
  if (a === b) {return true;}
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) {return a.equals(b);}
  return false;
}

module.exports = UniversalFlowCardLoader;
module.exports.sameDpValue = sameDpValue;

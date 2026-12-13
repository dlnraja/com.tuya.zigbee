'use strict';

/**
 * P2632 - HOBEIAN ZG-301Z wall module heal (Bastien kitchen light)
 *
 * Symptom: light turns off ~5s after ON without a second click.
 * Z2M WHD02 / ZG-301Z: tuyaOnOff({ switchType: true, onOffCountdown: true })
 *   - countdown uses genOnOff onWithTimedOff (onTime seconds)
 *   - switch_type momentary = pulse then off
 *
 * Contre quoi: leftover onTime=5 or switchMode=momentary keeps auto-off.
 */

const { containsCI } = require('../utils/CaseInsensitiveMatcher');
const { calmHobeianMesh } = require('../zigbee/MeshFloodCalm');

function isHobeianZg301z(device) {
  try {
    const mfr = String(
      device.getSetting?.('zb_manufacturer_name')
      || device.getData?.()?.manufacturerName
      || device.getStoreValue?.('zb_manufacturer_name')
      || '',
    );
    let pid = String(
      device.getSetting?.('zb_model_id')
      || device.getData?.()?.productId
      || device.getData?.()?.modelId
      || device.getStoreValue?.('zb_model_id')
      || '',
    );
    if (containsCI(mfr, 'HOBEIAN') && /^ZG-301Z$/i.test(pid)) {return true;}
    // WHY(P2662 / Bastien live mesh): Homey Advanced Settings + API often leave
    // zb_model_id blank while Zigbee tools show HOBEIAN+ZG-301Z. P2632 heal then
    // never ran -> phantom measure_power + Energy UI noise. On switch_1gang + HOBEIAN
    // + empty pid, soft-assume ZG-301Z (Bastien fleet: all HOBEIAN 1-gang = ZG-301Z).
    if (containsCI(mfr, 'HOBEIAN') && !String(pid).trim()) {
      const drv = String(device.driver?.id || '');
      if (drv === 'switch_1gang' || /:switch_1gang$/i.test(drv)) {return true;}
    }
    return false;
  } catch (_e) {
    return false;
  }
}

/** Strict HOBEIAN + ZG-301Z couple from the interview/settings (no soft-assume). */
function isExactHobeianZg301z(device) {
  try {
    const mfr = String(device.getSetting?.('zb_manufacturer_name') || device.getData?.()?.manufacturerName || '');
    const pid = String(device.getSetting?.('zb_model_id') || device.getData?.()?.productId || device.getData?.()?.modelId || '');
    return /^HOBEIAN$/i.test(mfr.trim()) && /^ZG-301Z$/i.test(pid.trim());
  } catch (_e) {
    return false;
  }
}

async function clearOnTimeCountdown(device) {
  const ep = device.zclNode?.endpoints?.[1];
  const onOff = ep?.clusters?.onOff || ep?.clusters?.genOnOff || ep?.clusters?.[6];
  if (!onOff) {return false;}
  try {
    if (typeof onOff.writeAttributes === 'function') {
      await onOff.writeAttributes({ onTime: 0 }).catch(() => {});
    }
    if (typeof onOff.writeAttributesRaw === 'function') {
      await onOff.writeAttributesRaw([{ id: 0x4001, value: 0 }]).catch(() => {}); // onTime
    }
    device.log?.('[P2632] cleared genOnOff onTime/countdown');
    return true;
  } catch (e) {
    device.log?.(`[P2632] clear onTime soft-fail: ${e.message}`);
    return false;
  }
}

/** Z2M switch_type: toggle=0, state=1, momentary=2 */
function switchTypeToCode(mode) {
  const m = String(mode || 'state').toLowerCase();
  if (m === 'toggle') {return 0;}
  if (m === 'momentary') {return 2;}
  return 1; // state (recommended for lighting)
}

/**
 * WHY(P3592): Z2M/ZHA let the user choose toggle|state|momentary; the boot heal forced 'state' every start and
 * overwrote that choice. Keep P2632 (state for lighting) as the default and for any non-explicit value; an
 * explicit user choice (switch_mode changed in Settings or the flow card -> store p3592_switch_type_user) wins.
 */
function preferredSwitchType(device) {
  const valid = ['toggle', 'state', 'momentary'];
  try {
    const user = String(device.getStoreValue?.('p3592_switch_type_user') || '').toLowerCase();
    if (valid.includes(user)) {return user;}
  } catch (_e) { /* soft */ }
  try {
    const s = String(device.getSetting?.('switch_mode') || '').toLowerCase();
    if (s === 'toggle') {return 'toggle';}
  } catch (_e) { /* soft */ }
  return 'state';
}

/**
 * Force switch type (Z2M exposes toggle|state|momentary).
 * Paths: E001.switchMode, OnOff 0x8004, manuSpecificTuya3.switchType
 */
async function forceSwitchTypeState(device, mode = 'state') {
  const wanted = switchTypeToCode(mode);
  const label = wanted === 0 ? 'toggle' : wanted === 2 ? 'momentary' : 'state';
  let ok = false;

  // WHY(P3592): Z2M ZG-301Z switch_type = manuSpecificTuya3 0xE001 / 0xD030 (zhc lib/tuya.ts cluster definition
  // switchType ID 0xd030; ZHA zhaquirks/tuya TuyaZBExternalSwitchTypeCluster external_switch_type 0xD030).
  // The old order wrote 0xD020 (switchMode) and genOnOff 0x8004 first and then a writeAttributes({switchType})
  // that zigbee-clusters rejects (not a declared name of tuyaE001) while ok was set to true anyway, so 0xD030
  // was never written by the heal. 0xD030 first; the legacy paths stay as fallbacks only when it is refused.
  try {
    if (typeof device._writeE001Attribute === 'function') {
      ok = await device._writeE001Attribute('externalSwitchType', wanted) || ok;
    }
  } catch (_e) { /* soft */ }

  if (!ok) {
    try {
      const ep = device.zclNode?.endpoints?.[1];
      const tuya3 = ep?.clusters?.tuyaE001 || ep?.clusters?.manuSpecificTuya3 || ep?.clusters?.[0xE001];
      if (tuya3 && typeof tuya3.writeAttributes === 'function') {
        await tuya3.writeAttributes({ externalSwitchType: wanted });
        ok = true;
      }
    } catch (_e) { /* soft: undeclared name or device refusal */ }
  }

  if (!ok) {
    try {
      if (typeof device._writeE001Attribute === 'function') {
        ok = await device._writeE001Attribute('switchMode', wanted) || ok;
      }
    } catch (_e) { /* soft */ }
    try {
      if (typeof device._writeOnOffAttribute === 'function') {
        ok = await device._writeOnOffAttribute('switchMode', wanted) || ok;
      }
    } catch (_e) { /* soft */ }
  }

  try {
    if (device.getSetting?.('switch_mode') !== label) {
      await device.setSettings?.({ switch_mode: label }).catch(() => {});
    }
  } catch (_e) { /* soft */ }

  device.log?.(`[P2632/P2670] force switch_type=${label} (ok=${ok})`);
  return ok;
}

/**
 * WHY(P2670 / Z2M ZG-301Z): countdown is ZCL onWithTimedOff / onTime - NOT EF00.
 * Contre quoi: leftover EF00 setCountdown on noEf00Tx HOBEIAN floods mesh + no effect.
 */
async function setHobeianCountdown(device, seconds) {
  const sec = Math.max(0, Math.min(43200, Math.round(Number(seconds) || 0)));
  const ep = device.zclNode?.endpoints?.[1];
  const onOff = ep?.clusters?.onOff || ep?.clusters?.genOnOff || ep?.clusters?.[6];
  if (!onOff) {return false;}
  try {
    if (sec <= 0) {
      await clearOnTimeCountdown(device);
      device.log?.('[P2670] countdown cleared (0s)');
      return true;
    }
    // WHY(P3592): Tuya uses onWithTimedOff in a non-standard way: onTime is in SECONDS (0..43200) and
    // offWaitTime = onTime (zhc lib/tuya.ts tz.on_off_countdown, ZG-301Z = tuyaOnOff({onOffCountdown: true})).
    // The old first try sent sec*10 (ZCL 1/10 s) with an undeclared ctrlBits arg -> 10x countdown or throw.
    if (typeof onOff.onWithTimedOff === 'function') {
      await onOff.onWithTimedOff({
        onOffControl: 0,
        onTime: sec,
        offWaitTime: sec,
      }).catch(async () => {
        await onOff.onWithTimedOff({ onOffControl: 0, onTime: sec, offWaitTime: 0 }).catch(() => {});
      });
    } else if (typeof onOff.writeAttributes === 'function') {
      await onOff.writeAttributes({ onTime: sec }).catch(() => {});
    }
    device.log?.(`[P2670] countdown set ${sec}s via ZCL`);
    return true;
  } catch (e) {
    device.log?.(`[P2670] countdown soft-fail: ${e.message}`);
    return false;
  }
}

async function stripPhantomPowerCaps(device) {
  for (const cap of ['measure_power', 'meter_power', 'measure_voltage', 'measure_current']) {
    try {
      if (device.hasCapability?.(cap)) {
        await device.removeCapability(cap).catch(() => {});
        device.log?.(`[P2632] stripped phantom ${cap}`);
      }
    } catch (_e) { /* soft */ }
  }
}

/**
 * Call after onNodeInit for HOBEIAN+ZG-301Z.
 */
async function healHobeianZg301z(device, zclNode) {
  if (!isHobeianZg301z(device)) {return false;}
  device._hobeianZg301z = true;
  device.log?.('[P2632/P2662/P2663] HOBEIAN ZG-301Z heal - clear countdown + force switch_type=state + mesh calm');

  // WHY(P3369b): ZG-301Z reads ZCL Time (0x000A, LocalTime) from the coordinator at
  // boot and gets no answer (Bastien DIAG-DEV zcl_unk=1/0xA/c0:0700 x4-5 per relay).
  // zigbee-herdsman answers genTime reads; bind the existing passive time server so the
  // relay stops re-asking. Exact couple only (not the blank-pid soft-assume); no TX.
  try {
    if (isExactHobeianZg301z(device)) {
      const { bindTimeServer } = require('../zigbee/TimeServerBoundCluster');
      if (bindTimeServer(device)) {device.log?.('[P3369b] ZCL time server bound (genTime reads answered)');}
    }
  } catch (_e) { /* optional */ }

  // WHY(P2662): persist missing pid so next boots / diags show ZG-301Z (not blank "-")
  try {
    const curPid = String(device.getSetting?.('zb_model_id') || '').trim();
    if (!curPid) {
      await device.setSettings?.({ zb_model_id: 'ZG-301Z' }).catch(() => {});
      await device.setStoreValue?.('zb_model_id', 'ZG-301Z').catch(() => {});
      device.log?.('[P2662] soft-filled zb_model_id=ZG-301Z (was blank on Homey settings)');
    }
  } catch (_e) { /* soft */ }

  await stripPhantomPowerCaps(device);

  // WHY(P2667 / Bastien diags): class=socket + phantom Energy -> WRONG_CLASS_SOCKET warnings.
  // Z2M exposes ZG-301Z as wall switch / lighting module (no metering). Prefer light class.
  try {
    const cls = String(device.getClass?.() || '');
    if (cls === 'socket' && typeof device.setClass === 'function') {
      await device.setClass('light').catch(() => {});
      device.log?.('[P2667] setClass(light) - HOBEIAN ZG-301Z is a lighting switch, not a metered socket');
    }
  } catch (_e) { /* soft */ }

  // WHY(P2668 / Z2M ZG-301Z): exposes NO power/current/voltage - only switch/countdown/switch_type.
  // Prefer fleet IntelligentEnergyAdapter (P2672) so all non-metered mains share one path.
  try {
    const IntelligentEnergyAdapter = require('../energy/IntelligentEnergyAdapter');
    await IntelligentEnergyAdapter.apply(device, { force: true });
  } catch (_e) {
    try {
      if (typeof device.setEnergy === 'function') {
        await device.setEnergy({
          approximation: { usageConstant: 0.3 },
        }).catch(() => {});
        device.log?.('[P2668] setEnergy(approximation) - Z2M: no metering on ZG-301Z');
      }
    } catch (_e2) { /* soft */ }
  }

  // WHY(P2663): tip 1.0.34 left aggressive electrical reporting - overwrite even if caps linger
  try {
    await calmHobeianMesh(device);
  } catch (e) {
    device.log?.(`[P2663] mesh calm soft-fail: ${e.message}`);
  }
  await forceSwitchTypeState(device, preferredSwitchType(device));
  await clearOnTimeCountdown(device);

  // Plain ON cancels onWithTimedOff (Z2M note) - ONLY if countdown leftover detected.
  // WHY(P2665): previous heal always called onOff.on() for every lit switch at boot ->
  // 8x HOBEIAN stampeded the mesh (~5k TX in Developer Tools).
  try {
    const ep = zclNode?.endpoints?.[1] || device.zclNode?.endpoints?.[1];
    const onOff = ep?.clusters?.onOff || ep?.clusters?.genOnOff;
    const cur = device.getCapabilityValue?.('onoff');
    let hasCountdown = false;
    if (onOff && typeof onOff.readAttributes === 'function') {
      const attrs = await onOff.readAttributes(['onTime']).catch(() => null);
      const ot = attrs?.onTime;
      hasCountdown = Number(ot) > 0;
    }
    if (hasCountdown && cur === true && onOff && typeof onOff.on === 'function') {
      await onOff.on().catch(() => {});
      await clearOnTimeCountdown(device);
      device.log?.('[P2665] ON nudge only (onTime leftover cleared)');
    }
  } catch (_e) { /* soft */ }

  // Wrap TX: after every ON, clear leftover timed-off
  if (!device._p2632OnOffWrapped && typeof device._setGangOnOff === 'function') {
    const orig = device._setGangOnOff.bind(device);
    device._setGangOnOff = async (gang, value) => {
      await orig(gang, value);
      if (value) {await clearOnTimeCountdown(device);}
    };
    device._p2632OnOffWrapped = true;
  }

  return true;
}

module.exports = {
  preferredSwitchType,
  isExactHobeianZg301z,
  isHobeianZg301z,
  clearOnTimeCountdown,
  forceSwitchTypeState,
  setHobeianCountdown,
  switchTypeToCode,
  stripPhantomPowerCaps,
  healHobeianZg301z,
};

'use strict';

/**
 * HOBEIAN ZG-302ZM two-channel switch (_TZE200_ahpcyzth / TS0601).
 * Forum Marcos_Babalawo https://community.homey.app/t/140352/2402: EP1 and EP2
 * expose standard OnOff, EP1 exposes IAS Zone, no EF00 advertised.
 * Encoded datapoints (alternative firmware): Koenkk/zigbee-herdsman-converters
 * src/devices/hobeian.ts and wonjj6768/smartthings-zigbee-edge-drivers
 * source/src/contracts/families/ef00/presence/switch.lua.
 * No polling or reporting configuration: the reported device is an end device
 * with receiveWhenIdle=false.
 */

function safe(fn) {
  try { return fn(); } catch (_e) { return undefined; }
}
function str(...values) {
  for (const v of values) {
    if (typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'unknown') {return v.trim().toLowerCase();}
  }
  return '';
}
function matches(device) {
  if (!device) {return false;}
  const data = safe(() => device.getData?.()) || {};
  const store = (k) => safe(() => device.getStoreValue?.(k));
  const setting = (k) => safe(() => device.getSetting?.(k));
  const basic = device.zclNode?.endpoints?.[1]?.clusters;
  const attrs = (basic?.basic || basic?.genBasic)?.attributes || {};
  // WHY: do not use the driver manifest fallback; it describes the first supported device.
  const mfr = str(data.manufacturerName, store('manufacturerName'), setting('zb_manufacturer_name'),
    setting('zb_manufacturerName'), store('zb_manufacturer_name'), device.zclNode?.manufacturerName,
    attrs.manufacturerName);
  const pid = str(data.productId, data.modelId, store('productId'), store('modelId'),
    setting('zb_product_id'), setting('zb_model_id'), device.zclNode?.modelId, attrs.modelId);
  if (mfr !== '_tze200_ahpcyzth') {return false;}
  if (pid !== 'ts0601' && pid !== 'zg-302zm') {
    const storedPid = str(setting('zb_product_id'), setting('zb_model_id'), store('productId'), store('modelId'));
    if (storedPid !== 'ts0601' && storedPid !== 'zg-302zm') {return false;}
  }
  return !data.subDeviceId && !safe(() => device.isSubDevice?.());
}

function decodeBool(v) {
  if (Buffer.isBuffer(v) || Array.isArray(v)) {
    if (v.length !== 1) {return null;}
    v = v[0];
  }
  if (v === true || v === 1 || v === '1' || v === 'ON' || v === 'on' || v === 'true') {return true;}
  if (v === false || v === 0 || v === '0' || v === 'OFF' || v === 'off' || v === 'false') {return false;}
  if (v && typeof v === 'object' && v.onOff !== undefined) {return decodeBool(v.onOff);}
  return null;
}
function capFor(gang) { return gang === 1 ? 'onoff' : `onoff.gang${gang}`; }
function cluster(node, ep, names) {
  const cs = node?.endpoints?.[ep]?.clusters || {};
  for (const n of names) {if (cs[n]) {return cs[n];}}
  return null;
}
function inversion(device) {
  if (safe(() => device.getSetting?.('invert_logic_manual'))) {return true;}
  const type = safe(() => device.getSetting?.('device_type')) || 'light';
  if (device.deviceTypeManager?.applyDeviceLogic) {
    return Boolean(safe(() => device.deviceTypeManager.applyDeviceLogic(false, type)));
  }
  return type === 'radiator';
}
function write(device, cap, value, source) {
  if (device._destroyed) {return;}
  if (typeof device.hasCapability === 'function' && !device.hasCapability(cap)) {
    return;
  }
  if (typeof device.getCapabilityValue === 'function' && safe(() => device.getCapabilityValue(cap)) === value) {return;}
  const p = typeof device.safeSetCapabilityValue === 'function'
    ? device.safeSetCapabilityValue(cap, value, { source })
    : device.setCapabilityValue?.(cap, value);
  Promise.resolve(p).catch((e) => device.log?.('[ZG-302ZM] update failed:', e?.message));
}
function motion(device, value, source) {
  write(device, 'alarm_motion', value, source);
  if (device.driver?.id === 'presence_sensor_radar') {write(device, 'alarm_human', value, source);}
}
function ias(device, payload) {
  let status = payload;
  if (payload && typeof payload === 'object') {
    if (payload.zoneStatus !== undefined) {status = payload.zoneStatus;}
    else if (payload.payload?.zoneStatus !== undefined) {status = payload.payload.zoneStatus;}
  }
  const obj = status;
  if (status && typeof status === 'object' && status.alarm1 !== undefined) {
    motion(device, Boolean(status.alarm1 || status.alarm2), 'iasZone');
  } else if (typeof status === 'number' && Number.isFinite(status)) {
    motion(device, (status & 3) !== 0, 'iasZone');
  }
  if (obj && typeof obj === 'object') {
    if (obj.tamper !== undefined) {write(device, 'alarm_tamper', Boolean(obj.tamper), 'iasZone');}
  } else if (typeof obj === 'number') {
    write(device, 'alarm_tamper', (obj & 4) !== 0, 'iasZone');
  }
}
function relay(device, gang, value, source) {
  const b = decodeBool(value);
  if (b === null) {return;}
  write(device, capFor(gang), inversion(device) ? !b : b, source);
}
function receiveDp(device, dp, value) {
  if (device._destroyed || value === null || value === undefined) {return;}
  const n = Number(dp);
  if (n === 1) {
    const b = decodeBool(value);
    if (b !== null) {motion(device, b, 'tuya-dp');}
  } else if (n === 101 || n === 102) {
    relay(device, n - 100, value, 'tuya-dp');
  }
}

async function send(device, gang, value) {
  gang = Number(gang);
  if (gang !== 1 && gang !== 2) {throw new Error(`Unsupported ZG-302ZM channel ${gang}`);}
  const physical = inversion(device) ? !value : !!value;
  if (typeof device.markAppCommand === 'function') {device.markAppCommand(gang, value);}
  const node = device.zclNode;
  const onoff = cluster(node, gang, ['onOff', 'genOnOff', 6, '6']);
  const tuya = cluster(node, 1, ['tuya', 'manuSpecificTuya', 61184, '61184']);
  const errors = [];

  const sendZcl = async () => {
    if (!onoff) {return false;}
    try {
      const fn = physical ? onoff.setOn : onoff.setOff;
      if (typeof fn === 'function') {
        const result = await fn.call(onoff);
        if (result !== false) {return true;}
      }
    } catch (e) { errors.push(e.message); }
    try {
      if (typeof onoff.command === 'function') {
        const result = await onoff.command(physical ? 'setOn' : 'setOff', {});
        if (result !== false) {return true;}
      }
    } catch (e) { errors.push(e.message); }
    return false;
  };
  const sendDp = async () => {
    // WHY: never send EF00 datapoints to firmware that only advertises standard ZCL.
    if (!tuya) {return false;}
    try {
      const { UniversalDPSender } = require('../tuya/UniversalDPSender');
      if (!device._hobeianDpSender) {device._hobeianDpSender = new UniversalDPSender(device);}
      return Boolean(await device._hobeianDpSender.sendTuyaDP(100 + gang, physical ? 1 : 0, 'bool'));
    } catch (e) {
      errors.push(e.message);
      return false;
    }
  };
  const ok = (onoff && await sendZcl()) || (tuya && await sendDp());
  if (!ok) {throw new Error(`ZG-302ZM channel ${gang} write failed${errors.length ? `: ${errors.join('; ')}` : ''}`);}
  write(device, capFor(gang), !!value, 'app');
  return true;
}

function listen(device, emitter, event, fn) {
  if (!emitter || typeof emitter.on !== 'function') {return;}
  emitter.on(event, fn);
  device._hobeianCleanup.push(() => {
    if (typeof emitter.removeListener === 'function') {emitter.removeListener(event, fn);}
    else if (typeof emitter.off === 'function') {emitter.off(event, fn);}
  });
}
function chain(device, obj, name, fn) {
  const previous = obj[name];
  const wrapped = function (...args) {
    let result;
    try {
      if (typeof previous === 'function') {result = previous.apply(this, args);}
    } finally {
      if (!device._destroyed) {fn(args[0]);}
    }
    return result;
  };
  obj[name] = wrapped;
  device._hobeianCleanup.push(() => {
    if (obj[name] === wrapped) {
      if (previous === undefined) {delete obj[name];} else {obj[name] = previous;}
    }
  });
}

async function setup(device, node, options = {}) {
  if (!node || !matches(device) || device._hobeianWired) {return;}
  device._hobeianWired = true;
  device._hobeianCleanup = [];
  device.zclNode = node;
  for (const cap of ['onoff', 'onoff.gang2', 'alarm_motion', 'alarm_tamper']) {
    if (!device.hasCapability(cap)) {
      try { await device.addCapability(cap); }
      catch (e) { device.log?.(`[ZG-302ZM] could not add ${cap}:`, e.message); }
    }
  }

  for (const gang of [1, 2]) {
    const c = cluster(node, gang, ['onOff', 'genOnOff', 6, '6']);
    if (c) {
      listen(device, c, 'attr.onOff', (v) => relay(device, gang, v, 'zcl'));
    }
  }
  const ep1 = node.endpoints?.[1];
  const zone = cluster(node, 1, ['iasZone', 'ssIasZone', 1280, '1280']);
  if (zone) {
    chain(device, zone, 'onZoneStatusChangeNotification', (p) => ias(device, p));
    listen(device, zone, 'zoneStatusChangeNotification', (p) => ias(device, p));
    listen(device, zone, 'attr.zoneStatus', (p) => ias(device, p));
  }
  const occ = cluster(node, 1, ['occupancySensing', 'msOccupancySensing', 1030, '1030']);
  if (occ) {
    listen(device, occ, 'attr.occupancy', (v) => {
      const raw = v && typeof v === 'object' ? v.occupied ?? v.value ?? ((Number(v.bitmap) & 1) !== 0) : v;
      const b = decodeBool(raw);
      if (b !== null) {motion(device, b, 'occupancy');}
    });
  }

  // Parallel passive raw fallback for each advertised endpoint.
  for (const gang of [1, 2]) {
    const ep = node.endpoints?.[gang];
    if (!ep || typeof ep.handleFrame !== 'function') {continue;}
    const previous = ep.handleFrame;
    const wrapped = function (clusterId, frame, ...rest) {
      try {
        if (!device._destroyed && Buffer.isBuffer(frame) && frame.length >= 3) {
          const fc = frame[0];
          const h = fc & 4 ? 4 : 2;
          const cmd = frame[h];
          const payload = frame.subarray(h + 1);
          const kind = fc & 3;
          if (Number(clusterId) === 1280 && gang === 1 && kind === 1 && cmd === 0 && payload.length >= 2) {
            ias(device, payload.readUInt16LE(0));
          } else if (Number(clusterId) === 6 && kind === 0) {
            let p = payload;
            if (cmd === 1) {
              // Read attributes response: attribute, status, type, value.
              p = p.length >= 5 && p[2] === 0 ? Buffer.from([p[0], p[1], p[3], p[4]]) : null;
            } else if (cmd !== 10) {p = null;}
            if (p && p.length >= 4 && p.readUInt16LE(0) === 0 && p[2] === 0x10) {
              relay(device, gang, p[3], 'zcl_raw');
            }
          } else if (Number(clusterId) === 61184 && gang === 1 && kind === 1 && (cmd === 1 || cmd === 2)) {
            let off = 2;
            while (off + 4 <= payload.length) {
              const dp = payload[off];
              const len = payload.readUInt16BE(off + 2);
              off += 4;
              if (off + len > payload.length) {break;}
              if (len === 1) {receiveDp(device, dp, payload[off]);}
              off += len;
            }
          }
        }
      } catch (e) { device.log?.('[ZG-302ZM] raw frame ignored:', e.message); }
      return previous.call(this, clusterId, frame, ...rest);
    };
    ep.handleFrame = wrapped;
    device._hobeianCleanup.push(() => {if (ep.handleFrame === wrapped) {ep.handleFrame = previous;}});
  }

  if (zone && ep1) {
    const enroll = () => {
      try {
        if (typeof zone.zoneEnrollResponse === 'function') {
          Promise.resolve(zone.zoneEnrollResponse({ enrollResponseCode: 0, zoneId: 10 })).catch(() => {});
        }
      } catch (_e) { /* passive reception remains available */ }
    };
    chain(device, zone, 'onZoneEnrollRequest', enroll);
  }

  register(device, options.replacePrimary === true);
}

function register(device, replacePrimary) {
  const registered = device._hobeianListeners || (device._hobeianListeners = new Set());
  for (const gang of [1, 2]) {
    const cap = capFor(gang);
    if (!device.hasCapability(cap) || registered.has(cap)) {continue;}
    try {
      if (replacePrimary && typeof device.unregisterCapabilityListener === 'function') {
        try { device.unregisterCapabilityListener(cap); } catch (_e) { /* not registered */ }
      }
      if (replacePrimary || gang === 2) {
        device.registerCapabilityListener(cap, (value) => send(device, gang, value));
      }
      registered.add(cap);
    } catch (e) {
      device.log?.(`[ZG-302ZM] ${cap} listener:`, e.message);
    }
  }
}

function cleanup(device) {
  if (device._hobeianCleanup) {
    for (const fn of device._hobeianCleanup.reverse()) {
      try { fn(); } catch (_e) { /* ignore */ }
    }
    device._hobeianCleanup = null;
  }
  device._hobeianWired = false;
}

module.exports = { matches, setup, cleanup, send, receiveDp, decodeBool, capFor };

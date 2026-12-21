'use strict';

// P3656: Week-51 upstream reliability helpers (pure Latin-1).
// Sources:
// - Koenkk/zigbee-herdsman-converters src/devices/moes.ts (BHT-002 / ME81H.16 _TZE284_ye5jkfsb)
// - Koenkk/zigbee-herdsman-converters src/lib/legacy.ts & src/lib/tuya.ts (_TZ3210_ncw88jfq / TS0201 0xFFE4)
// - ZHA #3097 / Z2M #33609 humidity overflow handling and MCU version persistence dedup.

function getDeviceMfr(device) {
  if (!device) { return ''; }
  return String(
    device.getManufacturerName?.()
    || device.getSetting?.('zb_manufacturer_name')
    || device.getData?.()?.manufacturerName
    || ''
  ).trim().toLowerCase();
}

function isMoesBht002Mfr(mfr) {
  const m = String(mfr || '').trim().toLowerCase();
  return m.includes('ye5jkfsb');
}

function shouldStoreInternalFloorTemp(mfr, dpId, value) {
  if (!isMoesBht002Mfr(mfr) || Number(dpId) !== 101) { return false; }
  const n = Number(value);
  return Number.isFinite(n) && n > -40 && n < 100;
}

function handleMoesBht002FloorDp(device, dpId, value) {
  const mfr = getDeviceMfr(device);
  if (!shouldStoreInternalFloorTemp(mfr, dpId, value)) { return false; }
  const t = Number(value);
  if (device._lastFloorTemp === t) { return true; }
  device._lastFloorTemp = t;
  const p = device.setStoreValue?.('floor_temperature', t);
  if (p && typeof p.catch === 'function') { p.catch(() => {}); }
  return true;
}

function sendDp18FireAndForget(device, value) {
  if (!device || typeof device._sendTuyaDP !== 'function') { return false; }
  const p = device._sendTuyaDP(18, value, 'value');
  if (p && typeof p.catch === 'function') { p.catch(() => {}); }
  return true;
}

function isNcw88jfqMfr(mfr) {
  const m = String(mfr || '').trim().toLowerCase();
  return m.includes('ncw88jfq');
}

async function readBasicFfe4Once(device, zclNode) {
  if (!device || !isNcw88jfqMfr(getDeviceMfr(device))) { return null; }
  const cached = device.getStoreValue?.('tuya_basic_ffe4');
  if (cached !== undefined && cached !== null) { return cached; }
  if (device._ffe4ReadAttempted) { return null; }
  device._ffe4ReadAttempted = true;
  const basic = zclNode?.endpoints?.[1]?.clusters?.basic;
  if (!basic || typeof basic.readAttributes !== 'function') { return null; }
  try {
    const attrs = await basic.readAttributes([0xFFE4]);
    const val = attrs ? attrs[0xFFE4] ?? attrs[65508] : undefined;
    if (val !== undefined && val !== null) {
      const n = Number(val);
      const p = device.setStoreValue?.('tuya_basic_ffe4', n);
      if (p && typeof p.catch === 'function') { p.catch(() => {}); }
      return n;
    }
  } catch (_e) { /* best-effort only */ }
  return null;
}

function correctNcw88jfqHumidity(rawMeasuredValue, ffe4Flag) {
  if (rawMeasuredValue === undefined || rawMeasuredValue === null) { return null; }
  if (Number(ffe4Flag) !== 1) { return rawMeasuredValue; }
  let raw = Number(rawMeasuredValue);
  if (!Number.isFinite(raw)) { return null; }
  // Overflow correction when firmware wraps around uint16 boundary (last digit 6)
  if (raw >= 0 && raw < 3500 && (raw % 10 === 6)) {
    raw += 6554;
  }
  const scaled = raw <= 1000 && raw > 0 ? raw * 10 : raw;
  return Math.max(0, Math.min(10000, scaled));
}

function shouldPersistMcuVersion(device, versionStr) {
  if (!device || !versionStr) { return false; }
  const v = String(versionStr);
  if (device._lastPersistedMcuVersion === v) { return false; }
  const stored = device.getStoreValue?.('mcu_version');
  if (stored === v) {
    device._lastPersistedMcuVersion = v;
    return false;
  }
  device._lastPersistedMcuVersion = v;
  return true;
}

module.exports = {
  getDeviceMfr,
  isMoesBht002Mfr,
  shouldStoreInternalFloorTemp,
  handleMoesBht002FloorDp,
  sendDp18FireAndForget,
  isNcw88jfqMfr,
  readBasicFfe4Once,
  correctNcw88jfqHumidity,
  shouldPersistMcuVersion,
};

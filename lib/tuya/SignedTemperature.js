'use strict';
/**
 * P3445 - Tuya temperature DPs that are really signed 16-bit tenths.
 * Some MCUs (ZT08 weather station, zhc b0a32b0 / 16cc40a, Z2M #33850, zhc #13971) send a VALUE DP whose low
 * 16 bits carry a signed temperature while the high 16 bits are 0x0000 or garbage (0xFFFF for "-0.0").
 * Read as unsigned that gives 6552.6 for -1.0 °C; read as int32 it gives -6553.6 near 0 °C. Both readings were
 * then dropped by the plausibility filter, so the sensor never showed a temperature below 0 °C.
 * Fix: keep only the low 16 bits, sign-extend, divide by 10.
 */
function signed16Tenths(raw) {
  let n = raw;
  if (Buffer.isBuffer(raw)) {
    if (raw.length >= 4) {n = raw.readUInt32BE(raw.length - 4);}
    else if (raw.length >= 2) {n = raw.readUInt16BE(raw.length - 2);}
    else if (raw.length === 1) {n = raw[0];}
    else {return null;}
  }
  n = Number(n);
  if (!Number.isFinite(n)) {return null;}
  return ((Math.trunc(n) << 16) >> 16) / 10;
}
module.exports = { signed16Tenths };

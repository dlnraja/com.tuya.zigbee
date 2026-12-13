'use strict';

/**
 * Numeric enum8 ZCL data type (wire type 0x30, one byte, read back as a number).
 *
 * WHY(P3579): several local clusters declared attributes with
 * "type: ZCLDataTypes.enum8" - that is the FACTORY function, not a data type,
 * so zigbee-clusters threw on every write ("toBuffer is not a function") and
 * every read of those attributes. TuyaE001Cluster (0xE001: power-on 0xD010,
 * switch type 0xD030) therefore never reached the device and the switch base
 * fell back to spraying 0x4003 + DP14 on pure-ZCL wall switches
 * (Gabriel Pedrosa Machado, HomeSuite / com.gpm.novadigital, PM 2026-12-13).
 * The wire type must stay enum8 (0x30): Tuya firmware checks the type byte and
 * silently ignores uint8 (0x20) writes (gpmachado/com.gpm.tuya docs/FINDINGS.md,
 * sniffer-confirmed, MIT).
 */

const { ZCLDataType } = require('zigbee-clusters');

function toBuf(buf, v, i) {
  const n = Number(v);
  buf.writeUInt8((Number.isFinite(n) ? n : 0) & 0xff, i);
  return 1;
}

function fromBuf(buf, i) {
  return buf.readUInt8(i);
}

const numericEnum8 = new ZCLDataType(48, 'enum8', 1, toBuf, fromBuf);

module.exports = { numericEnum8 };

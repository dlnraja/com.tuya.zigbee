'use strict';

/**
 * P3573 HOBEIAN ZG-204Z raw ZCL / EF00 fallback (sleepy PIR, incomplete Homey interview).
 *
 * WHY (Diagnostics Report 2026-12-13, v9.0.1695, forum 140352 ZG-204Z owner): Homey's stored
 * interview for this sensor only lists basic + tuya on EP1. No iasZone, no powerConfiguration.
 * zigbee-clusters therefore never creates the cluster objects, so:
 *   - P3562 (_setupRadarClusterBinding) bound 0 clusters and never wired the IAS callbacks,
 *   - ensureIasEnrolled found no iasZone -> no CIE write, no enroll response,
 *   - settings had no DP mapping (dpMap {}) -> sensitivity / keep time never reached the sensor.
 *
 * Sources (cross-checked):
 *   - Zigbee2MQTT zigbee-herdsman-converters src/devices/hobeian.ts (Koenkk, ZG-204Z): pure IAS PIR,
 *     ssIasZone zoneStatus alarm_1, sensitivity = ssIasZone currentZoneSensitivityLevel (0x0013,
 *     low/medium/high = 0/1/2), keep_time = ssIasZone attr 61441 (0xF001) type 0x20 uint8, 0/1/2 =
 *     30/60/120 s, no manufacturer code; battery genPowerCfg 0x0021 / 0x0020.
 *   - deCONZ devices/hobeian/hobeian_ZG-204Z_presence_sensor.json (dresden-elektronik, status Gold):
 *     simple descriptor in = 0x0000 0x0001 0x0500 0xEF00; presence = IAS zonestatus alarm1;
 *     sensitivity = Tuya DP2, duration = Tuya DP10 (0/1/2 = 30/60/120 s), battery 0x0021 / 2.
 *   - ZHA zhaquirks tuya/tuya_motion.py + Z2M hobeian.ts ZG-204ZL (sibling HOBEIAN PIR):
 *     DP1 occupancy (Z2M trueFalse0: 0 = occupied), DP4 battery %, DP9 sensitivity, DP10 keep time.
 *
 * Layers (each one can catch the frame; duplicates are harmless because the capability write
 * is idempotent and motion goes through the same holdoff):
 *   RX1 raw 0x0500: cmd 0x00 Zone Status Change Notification, global 0x0A report / 0x01 read rsp
 *       of zoneStatus 0x0002 (+ 0x0013 / 0xF001 echoes), cmd 0x01 Zone Enroll Request -> answer.
 *   RX2 raw 0x0406 occupancy, 0x0001 battery, 0x0400 illuminance.
 *   RX3 EF00 DP1 / DP4 (only when the sensor actually sends EF00 frames).
 *   TX  raw Write Attributes 0x0500 (CIE 0x0010, 0x0013, 0xF001) + Zone Enroll Response, and the
 *       deCONZ EF00 DP2 / DP10 writes - flushed when the sensor is awake (any RX), bounded retries.
 * The raw path only acts for a cluster that is ABSENT from the interview, so a ZG-204Z whose
 * interview is complete keeps the P3562 zigbee-clusters path untouched.
 *
 * Privacy: the coordinator IEEE is only read at runtime (IEEEAddressManager) and never logged.
 */

const CL = { POWER: 0x0001, ILLUM: 0x0400, OCC: 0x0406, IAS: 0x0500, TUYA: 0xEF00 };
const ATTR = { ZONE_STATUS: 0x0002, CIE: 0x0010, SENS: 0x0013, KEEP: 0xF001 };
const SDK_NAMES = {
  [CL.POWER]: ['powerConfiguration', 'genPowerCfg'],
  [CL.ILLUM]: ['illuminanceMeasurement', 'msIlluminanceMeasurement'],
  [CL.OCC]: ['occupancySensing', 'msOccupancySensing'],
  [CL.IAS]: ['iasZone', 'ssIasZone'],
};
const KEEP_SECONDS = [30, 60, 120];
const RAW_LOG_LIMIT = 8;
const MAX_TX_ATTEMPTS = 3;
const TX_MIN_GAP_MS = 60 * 1000;
const FAKE_IEEE_RE = /^(0{16}|00124b0000000000|f{16})$/i;

function isZg204z(cfg) {
  return !!cfg && cfg.configName === 'HOBEIAN_ZG204Z';
}

/** ZCL header: returns null when the frame is too short. */
function parseHeader(frame) {
  if (!frame || frame.length < 3) {return null;}
  const fc = frame[0];
  const mfr = (fc & 0x04) !== 0;
  const off = mfr ? 5 : 3;
  if (frame.length < off) {return null;}
  return {
    fc,
    clusterSpecific: (fc & 0x03) === 0x01,
    mfr,
    tsn: frame[mfr ? 3 : 1],
    cmd: frame[mfr ? 4 : 2],
    offset: off,
  };
}

const TYPE_LEN = {
  0x10: 1, 0x18: 1, 0x19: 2, 0x1A: 3, 0x1B: 4, 0x20: 1, 0x21: 2, 0x22: 3, 0x23: 4,
  0x28: 1, 0x29: 2, 0x2A: 3, 0x2B: 4, 0x30: 1, 0x31: 2, 0xF0: 8,
};

function readTyped(buf, off, type) {
  const len = TYPE_LEN[type];
  if (len === undefined || off + len > buf.length) {return null;}
  if (type === 0xF0) {return { value: null, len };}
  let v = buf.readUIntLE(off, len);
  if (type >= 0x28 && type <= 0x2B) {v = buf.readIntLE(off, len);}
  return { value: v, len };
}

/** Attribute records of a 0x0A report (isReadRsp=false) or a 0x01 read response (true). */
function parseAttrRecords(buf, off, isReadRsp) {
  const out = [];
  let p = off;
  while (p + 3 <= buf.length) {
    const attrId = buf.readUInt16LE(p); p += 2;
    if (isReadRsp) {
      const status = buf[p]; p += 1;
      if (status !== 0) {continue;}
    }
    if (p >= buf.length) {break;}
    const type = buf[p]; p += 1;
    const r = readTyped(buf, p, type);
    if (!r) {break;} // unknown type: stop, never guess the length
    out.push({ attrId, type, value: r.value });
    p += r.len;
  }
  return out;
}

function zoneMotion(zs) {
  return { motion: (zs & 0x03) !== 0, battery: (zs & 0x08) !== 0, tamper: (zs & 0x04) !== 0 };
}

function luxFromMeasured(v) {
  if (!Number.isFinite(v) || v <= 0 || v === 0xFFFF) {return null;}
  return Math.round(Math.pow(10, (v - 1) / 10000));
}

/** Tuya EF00 DP records after the 2-byte Tuya sequence. */
function parseTuyaDps(frame, hdr) {
  const out = [];
  if (!hdr || !hdr.clusterSpecific) {return out;}
  if (![0x01, 0x02, 0x05, 0x06].includes(hdr.cmd)) {return out;}
  let p = hdr.offset + 2;
  while (p + 4 <= frame.length) {
    const dp = frame[p];
    const type = frame[p + 1];
    const len = frame.readUInt16BE(p + 2);
    p += 4;
    if (p + len > frame.length) {break;}
    let value = null;
    if (len > 0 && len <= 4) {value = frame.readUIntBE(p, len);}
    out.push({ dp, type, value });
    p += len;
  }
  return out;
}

/**
 * Decode one raw frame into events. Pure function (tested directly).
 * @returns {Array<{kind:string, value?:*, source:string, tsn?:number}>}
 */
function decodeFrame(clusterId, frame) {
  const ev = [];
  const buf = Buffer.isBuffer(frame) ? frame : Buffer.from(frame || []);
  const hdr = parseHeader(buf);
  if (!hdr) {return ev;}
  if (clusterId === CL.IAS) {
    if (hdr.clusterSpecific && hdr.cmd === 0x00 && buf.length >= hdr.offset + 2) {
      const zs = buf.readUInt16LE(hdr.offset);
      ev.push({ kind: 'motion', value: zoneMotion(zs).motion, zs, source: 'ias-notify' });
      if (zoneMotion(zs).battery) {ev.push({ kind: 'battery_low', value: true, source: 'ias-notify' });}
    } else if (hdr.clusterSpecific && hdr.cmd === 0x01) {
      ev.push({ kind: 'enroll_request', source: 'ias-enroll', tsn: hdr.tsn });
    } else if (!hdr.clusterSpecific && (hdr.cmd === 0x0A || hdr.cmd === 0x01)) {
      for (const r of parseAttrRecords(buf, hdr.offset, hdr.cmd === 0x01)) {
        if (r.attrId === ATTR.ZONE_STATUS) {
          ev.push({ kind: 'motion', value: zoneMotion(r.value).motion, zs: r.value, source: 'ias-attr' });
        } else if (r.attrId === ATTR.SENS) {
          ev.push({ kind: 'sensitivity', value: r.value, source: 'ias-attr' });
        } else if (r.attrId === ATTR.KEEP) {
          ev.push({ kind: 'keep_time', value: r.value, source: 'ias-attr' });
        }
      }
    } else if (!hdr.clusterSpecific && hdr.cmd === 0x04) {
      ev.push({ kind: 'write_rsp', value: buf[hdr.offset], source: 'ias-write-rsp' });
    }
  } else if (!hdr.clusterSpecific && (hdr.cmd === 0x0A || hdr.cmd === 0x01)
    && (clusterId === CL.OCC || clusterId === CL.POWER || clusterId === CL.ILLUM)) {
    for (const r of parseAttrRecords(buf, hdr.offset, hdr.cmd === 0x01)) {
      if (clusterId === CL.OCC && r.attrId === 0x0000) {
        ev.push({ kind: 'motion', value: (r.value & 0x01) !== 0, source: 'occupancy' });
      } else if (clusterId === CL.POWER && r.attrId === 0x0021 && r.value !== 0xFF) {
        ev.push({ kind: 'battery_pct', value: Math.max(0, Math.min(100, Math.round(r.value / 2))), source: 'powercfg' });
      } else if (clusterId === CL.POWER && r.attrId === 0x0020 && r.value > 0 && r.value !== 0xFF) {
        ev.push({ kind: 'battery_mv', value: r.value * 100, source: 'powercfg' });
      } else if (clusterId === CL.ILLUM && r.attrId === 0x0000) {
        const lux = luxFromMeasured(r.value);
        if (lux !== null) {ev.push({ kind: 'lux', value: lux, source: 'illuminance' });}
      }
    }
  } else if (clusterId === CL.TUYA) {
    for (const d of parseTuyaDps(buf, hdr)) {
      if (d.dp === 1 && d.value !== null) {
        // WHY: Tuya PIR pir_state enum 0 = motion (Z2M ZG-204ZL trueFalse0); a bool DP is literal.
        if (d.type === 0x04) {ev.push({ kind: 'motion', value: d.value === 0, source: 'ef00-dp1' });}
        else if (d.type === 0x01) {ev.push({ kind: 'motion', value: d.value !== 0, source: 'ef00-dp1' });}
      } else if (d.dp === 4 && d.type === 0x02 && d.value !== null && d.value <= 100) {
        ev.push({ kind: 'battery_pct', value: d.value, source: 'ef00-dp4' });
      } else if ((d.dp === 2 || d.dp === 9) && d.value !== null && d.value <= 2) {
        ev.push({ kind: 'sensitivity', value: d.value, source: 'ef00-dp' + d.dp });
      } else if (d.dp === 10 && d.value !== null && d.value <= 2) {
        ev.push({ kind: 'keep_time', value: d.value, source: 'ef00-dp10' });
      }
    }
  }
  return ev;
}

// ---- TX builders -----------------------------------------------------------------------------

/** Zone Enroll Response (client -> server, cluster specific, disable default response). */
function buildEnrollResponse(tsn, zoneId = 0) {
  return Buffer.from([0x11, tsn & 0xFF, 0x00, 0x00, zoneId & 0xFF]);
}

/** Global Write Attributes (0x02). records: [{attrId, type, value(number|Buffer)}] */
function buildWriteAttributes(tsn, records) {
  const parts = [Buffer.from([0x00, tsn & 0xFF, 0x02])];
  for (const r of records) {
    const h = Buffer.alloc(3);
    h.writeUInt16LE(r.attrId, 0);
    h[2] = r.type;
    parts.push(h);
    if (Buffer.isBuffer(r.value)) {parts.push(r.value);}
    else {
      const len = TYPE_LEN[r.type] || 1;
      const b = Buffer.alloc(len);
      b.writeUIntLE(r.value >>> 0, 0, len);
      parts.push(b);
    }
  }
  return Buffer.concat(parts);
}

/** "00:12:4b:..." / "0x00124b..." -> 8-byte little-endian EUI64, or null when not trustworthy. */
function ieeeToLe(ieee) {
  const s = String(ieee || '').replace(/^0x/i, '').replace(/[:\-\s]/g, '');
  if (!/^[0-9a-f]{16}$/i.test(s) || FAKE_IEEE_RE.test(s)) {return null;}
  return Buffer.from(s, 'hex').reverse();
}

/** Tuya EF00 set-DP frame (cmd 0x00). type 0x02 value (4 bytes) or 0x04 enum (1 byte). */
function buildTuyaDp(tsn, seq, dp, type, value) {
  const len = type === 0x02 ? 4 : 1;
  const b = Buffer.alloc(3 + 2 + 4 + len);
  b[0] = 0x11; b[1] = tsn & 0xFF; b[2] = 0x00;
  b.writeUInt16BE(seq & 0xFFFF, 3);
  b[5] = dp; b[6] = type; b.writeUInt16BE(len, 7);
  b.writeUIntBE(value >>> 0, 9, len);
  return b;
}

// ---- settings mapping (no new manifest settings: the shared radar page lookalikes are reused) ---

/** radar_sensitivity / entry_sensitivity 0..9 -> 0 low / 1 medium / 2 high. */
function sensitivityLevel(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) {return null;}
  if (n <= 3) {return 0;}
  if (n <= 6) {return 1;}
  return 2;
}

/** departure_delay seconds -> keep time index 0/1/2 (30/60/120 s). */
function keepTimeIndex(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) {return null;}
  if (n <= 45) {return 0;}
  if (n <= 90) {return 1;}
  return 2;
}

// ---- runtime installer ---------------------------------------------------------------------

function clusterPresent(zclNode, clusterId) {
  const ep = zclNode && zclNode.endpoints && zclNode.endpoints[1];
  const c = ep && ep.clusters;
  if (!c) {return false;}
  // WHY(P3577): an injected instance (Zg204zClusterInject) is not proof of a real interview cluster;
  // keep the raw tap decoding in parallel (idempotent capability writes).
  return (SDK_NAMES[clusterId] || []).some((n) => !!c[n] && !c[n]._p3577Injected);
}

function getNode(device, zclNode) {
  return device.node || device._zigbeeNode || (zclNode && zclNode.node) || null;
}

class Zg204zRawFallback {
  constructor(device, zclNode) {
    this.device = device;
    this.zclNode = zclNode;
    this.node = getNode(device, zclNode);
    this.rawLogged = 0;
    this.tsn = Math.floor(Math.random() * 200) + 1;
    this.tuyaSeq = Math.floor(Math.random() * 60000);
    this.pending = new Map(); // key -> {build, attempts, last}
    this.efSeen = false;
    this.pctSeen = false;
    this.enrolled = false;
    this.missing = {
      ias: !clusterPresent(zclNode, CL.IAS),
      occ: !clusterPresent(zclNode, CL.OCC),
      power: !clusterPresent(zclNode, CL.POWER),
      illum: !clusterPresent(zclNode, CL.ILLUM),
    };
  }

  log(msg) {
    try { this.device.log('[ZG204Z] P3573 ' + msg); } catch (_e) { /* log only */ }
  }

  nextTsn() { this.tsn = (this.tsn + 1) & 0xFF; return this.tsn; }

  install() {
    if (!this.node) {
      this.log('no ZigBeeNode - raw fallback not armed');
      return false;
    }
    let wrap = null;
    try { wrap = require('../utils/BidirectionalButtonState').wrapHandleFrame; } catch (_e) { wrap = null; }
    if (typeof wrap !== 'function') {return false;}
    wrap(this.node, 'radar-p3573-zg204z', (args, next) => {
      try { this.onFrame(args[0], args[1], args[2]); } catch (e) { this.log('rx error ' + e.message); }
      return next(...args);
    });
    const m = this.missing;
    this.log('armed (interview missing: ias=' + m.ias + ' occ=' + m.occ + ' power=' + m.power + ' illum=' + m.illum + ')');
    if (m.ias) {
      // WHY: without the cluster object Homey never enrolled the zone; queue CIE + enroll for the next wake.
      this.queueEnrollment();
    }
    return true;
  }

  onFrame(endpointId, clusterId, frame) {
    const watched = clusterId === CL.IAS || clusterId === CL.OCC || clusterId === CL.POWER
      || clusterId === CL.ILLUM || clusterId === CL.TUYA;
    if (frame && this.rawLogged < RAW_LOG_LIMIT) {
      this.rawLogged++;
      const hdr = parseHeader(Buffer.isBuffer(frame) ? frame : Buffer.from(frame));
      this.log('raw RX cluster=0x' + Number(clusterId).toString(16).padStart(4, '0')
        + ' cmd=0x' + (hdr ? hdr.cmd.toString(16).padStart(2, '0') : '??')
        + ' ep=' + endpointId + ' len=' + frame.length);
    }
    // Any frame means the sleepy sensor is awake: flush queued writes now.
    this.flush(endpointId || 1);
    if (!watched) {return;}
    if (clusterId === CL.IAS && !this.missing.ias) {return;}
    if (clusterId === CL.OCC && !this.missing.occ) {return;}
    if (clusterId === CL.POWER && !this.missing.power) {return;}
    if (clusterId === CL.ILLUM && !this.missing.illum) {return;}
    if (clusterId === CL.TUYA) {this.efSeen = true;}
    for (const e of decodeFrame(clusterId, frame)) {this.apply(e, endpointId || 1);}
  }

  setCap(cap, v) {
    const d = this.device;
    try {
      if (typeof d.hasCapability === 'function' && !d.hasCapability(cap)) {return;}
      const fn = typeof d.safeSetCapabilityValue === 'function' ? d.safeSetCapabilityValue.bind(d) : d.setCapabilityValue.bind(d);
      const p = fn(cap, v);
      if (p && typeof p.catch === 'function') {p.catch(() => {});}
    } catch (_e) { /* never break RX */ }
  }

  apply(e, ep) {
    const d = this.device;
    switch (e.kind) {
      case 'motion':
        this.log('motion=' + e.value + ' via ' + e.source);
        if (e.source.startsWith('ias')) {this.enrolled = true; this.pending.delete('enroll');}
        if (typeof d._handleMotionWithHoldoff === 'function') {
          try { d._handleMotionWithHoldoff(!!e.value); } catch (_e) { this.setCap('alarm_motion', !!e.value); }
        } else {this.setCap('alarm_motion', !!e.value);}
        break;
      case 'enroll_request':
        // WHY(P3577): when the injected iasZone instance already answered (< 2 s), do not answer twice.
        if (d._p3577EnrollAnswered && Date.now() - d._p3577EnrollAnswered < 2000) {
          this.log('Zone Enroll Request already answered by the P3577 cluster path');
        } else {
          d._p3577EnrollAnswered = Date.now();
          this.log('Zone Enroll Request -> Enroll Response');
          this.send(ep, CL.IAS, buildEnrollResponse(e.tsn)).catch(() => {});
        }
        this.enrolled = true;
        this.pending.delete('enroll');
        break;
      case 'battery_pct':
        this.pctSeen = true;
        this.setCap('measure_battery', e.value);
        break;
      case 'battery_mv':
        if (!this.pctSeen) {
          // 3 V lithium coin: 2.1 V empty .. 3.0 V full (linear, only until a real % arrives)
          const pct = Math.max(0, Math.min(100, Math.round((e.value - 2100) / 9)));
          this.setCap('measure_battery', pct);
        }
        break;
      case 'battery_low':
        this.setCap('alarm_battery', true);
        break;
      case 'lux':
        this.setCap('measure_luminance', e.value);
        break;
      case 'sensitivity':
      case 'keep_time':
        this.log(e.kind + ' echo=' + e.value + ' via ' + e.source);
        if (this.pending.has(e.kind)) {
          const want = this.pending.get(e.kind).value;
          if (want === e.value) {this.pending.delete(e.kind); this.pending.delete(e.kind + '_ef');}
        }
        break;
      default:
        break;
    }
  }

  async send(ep, clusterId, buf) {
    if (!this.node || typeof this.node.sendFrame !== 'function') {throw new Error('no sendFrame');}
    return this.node.sendFrame(ep || 1, clusterId, buf);
  }

  queueEnrollment() {
    this.pending.set('enroll', {
      attempts: 0, last: 0,
      run: async (ep) => {
        let cie = null;
        try {
          const M = require('../managers/IEEEAddressManager');
          cie = ieeeToLe(await new M(this.device).getCoordinatorIeeeAddress());
        } catch (_e) { cie = null; }
        if (cie) {
          await this.send(ep, CL.IAS, buildWriteAttributes(this.nextTsn(), [{ attrId: ATTR.CIE, type: 0xF0, value: cie }]));
          this.log('CIE address written (raw 0x0500/0x0010)');
        } else {
          this.log('coordinator address unknown - CIE write skipped');
        }
        await this.send(ep, CL.IAS, buildEnrollResponse(this.nextTsn()));
        this.log('proactive Zone Enroll Response sent');
      },
    });
  }

  /** Queue user settings. sens 0..2, keep 0..2 (null = unchanged). */
  queueSettings({ sensitivity = null, keepTime = null } = {}) {
    const queued = [];
    if (sensitivity !== null) {
      this.pending.set('sensitivity', {
        value: sensitivity, attempts: 0, last: 0,
        run: (ep) => this.send(ep, CL.IAS, buildWriteAttributes(this.nextTsn(), [{ attrId: ATTR.SENS, type: 0x20, value: sensitivity }])),
      });
      // deCONZ ZG-204Z: DP2 (value type); Tuya enum form for sibling firmwares. Wrong type is ignored by the MCU.
      this.pending.set('sensitivity_ef', {
        value: sensitivity, attempts: 0, last: 0, efOnly: true,
        run: async (ep) => {
          await this.send(ep, CL.TUYA, buildTuyaDp(this.nextTsn(), ++this.tuyaSeq, 2, 0x02, sensitivity));
          await this.send(ep, CL.TUYA, buildTuyaDp(this.nextTsn(), ++this.tuyaSeq, 2, 0x04, sensitivity));
        },
      });
      queued.push('sensitivity=' + sensitivity);
    }
    if (keepTime !== null) {
      this.pending.set('keep_time', {
        value: keepTime, attempts: 0, last: 0,
        run: (ep) => this.send(ep, CL.IAS, buildWriteAttributes(this.nextTsn(), [{ attrId: ATTR.KEEP, type: 0x20, value: keepTime }])),
      });
      this.pending.set('keep_time_ef', {
        value: keepTime, attempts: 0, last: 0, efOnly: true,
        run: async (ep) => {
          await this.send(ep, CL.TUYA, buildTuyaDp(this.nextTsn(), ++this.tuyaSeq, 10, 0x02, keepTime));
          await this.send(ep, CL.TUYA, buildTuyaDp(this.nextTsn(), ++this.tuyaSeq, 10, 0x04, keepTime));
        },
      });
      queued.push('keep_time=' + KEEP_SECONDS[keepTime] + 's');
    }
    if (queued.length) {this.log('settings queued for next wake: ' + queued.join(' '));}
    return queued.length;
  }

  /** Try every pending write once (bounded attempts, min gap). */
  flush(ep = 1, force = false) {
    const now = Date.now();
    const jobs = [];
    for (const [key, job] of this.pending) {
      // WHY: EF00 TX only when the sensor proved it has an EF00 path or the interview lists 0xEF00.
      if (job.efOnly && !this.efSeen && !clusterPresentTuya(this.zclNode)) {continue;}
      if (!force && job.last && now - job.last < TX_MIN_GAP_MS) {continue;}
      if (job.attempts >= MAX_TX_ATTEMPTS) {this.pending.delete(key); continue;}
      job.attempts++;
      job.last = now;
      jobs.push(Promise.resolve().then(() => job.run(ep)).then(() => {
        if (key !== 'enroll') {this.log(key + ' write sent (attempt ' + job.attempts + ')');}
      }).catch((err) => this.log(key + ' write failed (attempt ' + job.attempts + '): ' + (err && err.message))));
    }
    return Promise.all(jobs);
  }
}

function clusterPresentTuya(zclNode) {
  const c = zclNode && zclNode.endpoints && zclNode.endpoints[1] && zclNode.endpoints[1].clusters;
  return !!(c && (c.tuya || c.manuSpecificTuya));
}

/**
 * Install on a ZG-204Z (exact config only). Returns the controller or null.
 */
function installZg204zRawFallback(device, zclNode, cfg) {
  if (!isZg204z(cfg)) {return null;}
  if (device._p3573Zg204z) {return device._p3573Zg204z;}
  const ctl = new Zg204zRawFallback(device, zclNode);
  if (!ctl.install()) {return null;}
  device._p3573Zg204z = ctl;
  return ctl;
}

/**
 * onSettings hook: map the shared radar lookalike settings onto the ZG-204Z writes.
 * Returns the number of writes queued (0 when nothing applies). Never throws.
 */
function handleZg204zSettings(device, cfg, changedKeys, newSettings) {
  try {
    if (!isZg204z(cfg)) {return 0;}
    const ctl = device._p3573Zg204z;
    if (!ctl) {return 0;}
    const keys = changedKeys || [];
    let sens = null;
    let keep = null;
    if (keys.includes('radar_sensitivity')) {sens = sensitivityLevel(newSettings.radar_sensitivity);}
    else if (keys.includes('entry_sensitivity')) {sens = sensitivityLevel(newSettings.entry_sensitivity);}
    if (keys.includes('departure_delay')) {keep = keepTimeIndex(newSettings.departure_delay);}
    const n = ctl.queueSettings({ sensitivity: sens, keepTime: keep });
    if (n) {ctl.flush(1, true);} // try now; the sleepy sensor gets it again on its next wake
    for (const k of keys) {
      if (k !== 'radar_sensitivity' && k !== 'entry_sensitivity' && k !== 'departure_delay') {
        ctl.log(k + ' saved (Homey-side setting, no device write needed)');
      }
    }
    return n;
  } catch (_e) {
    return 0;
  }
}

module.exports = {
  CL, ATTR, isZg204z, parseHeader, parseAttrRecords, parseTuyaDps, decodeFrame,
  buildEnrollResponse, buildWriteAttributes, buildTuyaDp, ieeeToLe,
  sensitivityLevel, keepTimeIndex, Zg204zRawFallback, installZg204zRawFallback, handleZg204zSettings,
};

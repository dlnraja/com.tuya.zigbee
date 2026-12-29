'use strict';

const { EventEmitter } = require('events');
const { boundedJson } = require('../utils/boundedJson'); // P3068: capped log JSON in frame/DP handlers
const { safeSetTimeout, safeClearTimeout, safeClearInterval } = require('../utils/safe-timers');
const TuyaDPParser = require('./TuyaDPParser');
const { getDeviceInfo } = require('../utils/DriverMappingLoader');
const { getTuyaProfile } = require('./TuyaProfiles');
const { getModelId, getManufacturer } = require('../helpers/DeviceDataHelper');
const LocalTuyaEntityHandler = require('./LocalTuyaEntityHandler');
const { logUnknownDP, autoMapUnknownDP } = require('../utils/UnknownDPLogger');
const DiagnosticLogger = require('../diagnostics/DiagnosticLogger');
const TuyaTimeSyncFormats = require('./TuyaTimeSyncFormats');
const IntelligentFrameAnalyzer = require('../zigbee/IntelligentFrameAnalyzer');
const { commitCapabilityCatch } = require('../layers/commitCapability');
const { isSleepyBattery, isNoAnswerError } = require('../zigbee/sleepyBattery');
const {
  noteReachabilityFailure, automatedTxCooling, clearAutomatedTxCooldown,
} = require('../reliability/ZigbeeResilience');

// v5.5.39: Import TuyaBoundCluster for receiving DP reports
let TuyaBoundCluster;
try {
  TuyaBoundCluster = require('../clusters/TuyaBoundCluster');
} catch (e) {
  TuyaBoundCluster = null;
}

// v5.3.62: Import adaptive data parser for universal data handling
let AdaptiveDataParser;
try {
  AdaptiveDataParser = require('../utils/AdaptiveDataParser');
} catch (e) {
  AdaptiveDataParser = null;
}

// Historical cross-ref (stable + Phoenix rules): SmartDivisor prevents
// AdaptiveDataParser /100 then dpMappings /10 double-division.
let smartParse;
try {
  ({ smartParse } = require('../managers/SmartDivisorManager'));
} catch (_e) {
  smartParse = null;
}


/**
 * TuyaEF00Manager - Manage Tuya EF00 cluster datapoints
 *
 * Based on official Tuya Developer documentation:
 * https://developer.tuya.com/en/docs/connect-subdevices-to-gateways
 * https://developer.tuya.com/en/docs/iot/custom-functions
 *
 * Handles:
 * - Time synchronization (DP 0x24, 0x67)
 * - Data Point (DP) parsing and encoding
 * - Automatic daily time sync
 * - Multi-Gang Switch standard (DP1-4, DP7-10, DP14-16, DP19, DP29-32)
 * - All DP types: Boolean, Value, String, Enum, Bitmap, Raw
 *
 * v5.5.382: COMPREHENSIVE TIME SYNC FORMATS
 * Supports all Tuya/Zigbee time synchronization formats:
 * - ZIGBEE_2000: Standard Zigbee (seconds since 2000-01-01)
 * - UNIX_1970: Unix epoch (seconds since 1970-01-01)
 * - TUYA_STANDARD: 7 bytes [YY, MM, DD, HH, MM, SS, Weekday]
 * - TUYA_MCU: 8-9 bytes with header for cluster 0xEF00 cmd 0x24
 * - TUYA_EXTENDED_TZ: 9 bytes with timezone offset
 * - TUYA_TIMESTAMP_8: 8 bytes [Local:4][UTC:4] for LCD climate sensors
 *
 * Integrates with:
 * - TuyaDPParser: Low-level DP encoding/decoding
 * -ProtocolManager: Intelligent Tuya DP vs Zigbee native routing
 * - TuyaMultiGangManager: Multi-gang switch features
 */

// v5.5.384: COMPREHENSIVE Time format constants - ALL POSSIBLE FORMATS
// Reference: Tuya MCU Protocol + Zigbee ZCL Cluster 0x000A + Community Research
const TIME_FORMATS = {
  // === EPOCH 2000 FORMATS (Zigbee ZCL Standard) ===
  ZIGBEE_2000: 'zigbee_2000',             // 4 bytes BE: seconds since 2000-01-01 UTC
  ZIGBEE_2000_LOCAL: 'zigbee_2000_local', // 4 bytes BE: seconds since 2000-01-01 LOCAL
  ZIGBEE_2000_LE: 'zigbee_2000_le',       // 4 bytes LE: seconds since 2000-01-01 UTC (some modules)

  // === EPOCH 1970 FORMATS (Unix Standard) ===
  UNIX_1970: 'unix_1970',                 // 4 bytes BE: seconds since 1970-01-01 UTC
  UNIX_1970_LOCAL: 'unix_1970_local',     // 4 bytes BE: seconds since 1970-01-01 LOCAL
  UNIX_1970_LE: 'unix_1970_le',           // 4 bytes LE: seconds since 1970-01-01 UTC
  UNIX_1970_MS: 'unix_1970_ms',           // 8 bytes BE: MILLIseconds since 1970 (data logging)

  // === 8-BYTE DUAL TIMESTAMP FORMATS ===
  TUYA_TIMESTAMP_8: 'tuya_timestamp',     // 8 bytes: [Local:4BE][UTC:4BE] epoch 2000
  TUYA_TIMESTAMP_8_UNIX: 'tuya_ts_unix',  // 8 bytes: [Local:4BE][UTC:4BE] epoch 1970

  // === DATE-STRING FORMATS (7-12 bytes) ===
  TUYA_STANDARD: 'tuya_standard',         // 7 bytes: [YY, MM, DD, HH, MM, SS, Weekday] LOCAL
  TUYA_UTC_STRING: 'tuya_utc_string',     // 7 bytes: [YY, MM, DD, HH, MM, SS, Weekday] UTC
  TUYA_MCU: 'tuya_mcu',                   // 9 bytes: [0x00, 0x08, YY, MM, DD, HH, MM, SS, Weekday]
  TUYA_SEQ_10: 'tuya_seq_10',             // 10 bytes: [Seq:2BE][UTC:4BE][Local:4BE] epoch 1970 (MCU v3.3+)
  TUYA_SEQ_10_E2K: 'tuya_seq_10_e2k',     // 10 bytes: [Seq:2BE][UTC:4BE][Local:4BE] epoch 2000
  TUYA_EXTENDED_TZ: 'tuya_extended',      // 9 bytes: [YY, MM, DD, HH, MM, SS, Weekday, TZ_MSB, TZ_LSB]
  TUYA_FULL_TZ: 'tuya_full_tz',           // 10 bytes: [YY, MM, DD, HH, MM, SS, Weekday, TZ_hour, TZ_min, DST]

  // === SPECIAL FORMATS ===
  TUYA_GATEWAY: 'tuya_gateway',           // 12 bytes: [YYYY:2BE, MM, DD, HH, MM, SS, Weekday, TZ_h, TZ_m, DST, 0x00]
  AUTO: 'auto'                            // Auto-detect based on device type
};

// v5.5.384: Time sync command/DP identifiers
const TIME_SYNC_COMMANDS = {
  CLUSTER_TIME: 0x000A,         // Zigbee ZCL Time Cluster
  CLUSTER_TUYA: 0xEF00,         // Tuya Private Cluster (61184)
  CMD_TIME_REQUEST: 0x24,       // Tuya time request command
  CMD_TIME_RESPONSE: 0x24,      // Tuya time response command
  DP_TIME_SYNC: 0x67,           // DP 103 - Common time sync DP
  DP_TIME_FORMAT: 0x65,         // DP 101 - 12h/24h format
  DP_TIMEZONE: 0x66,            // DP 102 - Timezone setting (-12 to +12)
  DP_TIME_VALID: 0x6A           // DP 106 - Time valid flag
};

// v5.5.383: Epoch offsets - CRITICAL for correct time display
const TUYA_EPOCH_OFFSET = 946684800;    // Seconds from 1970-01-01 to 2000-01-01 (30 years)
const ZIGBEE_EPOCH_OFFSET = 946684800;  // Same as Tuya (Zigbee ZCL also uses 2000)

// v5.5.383: Common timezone offsets in minutes
const TIMEZONE_OFFSETS = {
  'UTC': 0,
  'GMT': 0,
  'GMT+1': 60,    // CET (Central European Time)
  'GMT+2': 120,   // CEST (Central European Summer Time) / EET
  'GMT+3': 180,   // MSK (Moscow)
  'GMT-5': -300,  // EST (Eastern US)
  'GMT-8': -480,  // PST (Pacific US)
  'GMT+8': 480,   // CST (China)
  'GMT+9': 540,   // JST (Japan)
  'GMT+5:30': 330 // IST (India)
};

class TuyaEF00Manager extends EventEmitter {

  constructor(device) {
    super();
    this.device = device;
    this.homey = device.homey;
    this.timeSyncDPs = [0x67, 0x01, 0x24, 0x18]; // Common time sync DPs
    this.dailySyncTimer = null;
    this.entityHandler = new LocalTuyaEntityHandler(device);
    this.detectedEntityType = null;
    this._diagLogger = new DiagnosticLogger(device, 'TuyaEF00Manager');

    // v10.2.0: DP fragmentation reassembly buffer
    // Some devices send large payloads (e.g. schedule data, firmware chunks) split across
    // multiple frames. This buffer accumulates fragments keyed by (deviceId, dpId) and
    // reassembles them once all fragments arrive or the 5-second timeout expires.
    this._fragmentBuffers = new Map(); // key: `${deviceId}_${dpId}` -> { fragments: Buffer[], expectedLen: number|null, timer: Timeout }
    this._FRAGMENT_TIMEOUT_MS = 5000;  // 5-second reassembly timeout

    // Idea #1: MCU Sequence Echo Protocol
    // Tracks sent commands to detect if the MCU echoes them back (common in some firmware versions)
    this._mcuSequenceTracker = new Map(); // key: `${dpId}_${sequenceId}` -> { value, timestamp }
    this._mcuEchoEnabled = true; // Can be disabled if not needed

    // Idea #19: DP Bidirectional Confirmation
    // Tracks pending commands waiting for confirmation from device
    this._pendingConfirmations = new Map(); // key: `${dpId}_${commandId}` -> { resolve, reject, timer }
    this._confirmationTimeoutMs = 5000; // 5-second timeout for command confirmation
    this._confirmationRetries = 3; // Max retries for unconfirmed commands
    // WHY(P3643): idempotent listener registry so re-init never stacks cluster/endpoint listeners
    // and cleanup() detaches every registered listener cleanly.
    this._p3643Listeners = new Map();
  }

  _p3643BindListener(key, target, event, fn) {
    if (!target || typeof target.on !== 'function') { return; }
    if (!this._p3643Listeners) { this._p3643Listeners = new Map(); }
    const prev = this._p3643Listeners.get(key);
    if (prev && prev.target) {
      try {
        if (typeof prev.target.removeListener === 'function') { prev.target.removeListener(prev.event, prev.fn); }
        else if (typeof prev.target.off === 'function') { prev.target.off(prev.event, prev.fn); }
      } catch (_e) { /* soft */ }
    }
    target.on(event, fn);
    this._p3643Listeners.set(key, { target, event, fn });
  }

  _p3643DetachListeners() {
    if (!this._p3643Listeners) { return; }
    for (const entry of this._p3643Listeners.values()) {
      try {
        if (entry.target && typeof entry.target.removeListener === 'function') { entry.target.removeListener(entry.event, entry.fn); }
        else if (entry.target && typeof entry.target.off === 'function') { entry.target.off(entry.event, entry.fn); }
      } catch (_e) { /* soft */ }
    }
    this._p3643Listeners.clear();
  }

  _p3643IsDeviceAlive() {
    return !!(this.device && !this.device._destroyed && !this.device.destroyed);
  }

  /**
   * WHY(P2486b): several manager *instances* may exist on a device (Cover / Layers / IO).
   * Only ONE may be *launched* (initialize + EF00 listeners). Collect candidates smartly.
   */
  static collectManagers(device) {
    if (!device) {return [];}
    const out = [];
    const seen = new Set();
    const push = (m) => {
      if (!m || typeof m.initialize !== 'function' || seen.has(m)) {return;}
      seen.add(m);
      out.push(m);
    };
    push(device.__ef00LaunchedManager);
    push(device.tuyaEF00Manager);
    push(device._tuyaEF00Manager);
    try { push(device.io?.ef00); } catch (_) { /* noop */ }
    try { push(device.io?.tuyaEF00); } catch (_) { /* noop */ }
    return out;
  }

  /** @returns {TuyaEF00Manager|null} manager already initializing or initialized */
  static findLaunched(device) {
    return this.collectManagers(device).find((m) => m._initialized || m._initializing) || null;
  }

  static isAnyLaunched(device) {
    return !!this.findLaunched(device);
  }

  /**
   * Soft-create primary slot only - does NOT launch.
   * Extra `new TuyaEF00Manager(device)` elsewhere remains allowed.
   */
  static attachPrimary(device) {
    if (!device) {return null;}
    if (device.tuyaEF00Manager) {return device.tuyaEF00Manager;}
    const mgr = new TuyaEF00Manager(device);
    device.tuyaEF00Manager = mgr;
    return mgr;
  }

  /**
   * Launch at most one EF00 manager for this device.
   * If any instance is already launched, reuse it (no second listener bind).
   */
  static async launchOnce(device, zclNode) {
    if (!device) {return null;}
    const running = this.findLaunched(device);
    if (running) {
      if (!device.tuyaEF00Manager) {device.tuyaEF00Manager = running;}
      device.__ef00LaunchedManager = running;
      return running;
    }
    const mgr = this.attachPrimary(device);
    if (mgr && typeof mgr.initialize === 'function') {
      await mgr.initialize(zclNode);
    }
    if (mgr && (mgr._initialized || mgr._initializing)) {
      device.__ef00LaunchedManager = mgr;
    }
    return mgr;
  }

  /**
   * v5.5.327: Safe logging helper to prevent "this.log is not a function" errors
   * @param {...any} args - Arguments to log
   */
  _log(...args) {
    if (this.device && typeof this.device.log === 'function') {
      this.device.log(...args);
    }
  }

  /**
   * v5.5.327: Safe error logging helper
   * @param {...any} args - Arguments to log
   */
  _error(...args) {
    if (this.device && typeof this.device.error === 'function') {
      this.device.error(...args);
    }
  }

  _getTimerHost() {
    return this.device?.homey || this.homey || globalThis;
  }

  _setTimeout(fn, ms) {
    const host = this._getTimerHost();
    const setTimeoutFn = host && typeof host.setTimeout === 'function'
      ? host.setTimeout.bind(host)
      : globalThis.setTimeout.bind(globalThis);
    return setTimeoutFn(fn, ms);
  }

  _clearTimeout(timer) {
    const host = this._getTimerHost();
    const clearTimeoutFn = host && typeof host.clearTimeout === 'function'
      ? host.clearTimeout.bind(host)
      : globalThis.clearTimeout.bind(globalThis);
    return clearTimeoutFn(timer);
  }

  _normalizeDPTypeName(dpType) {
    if (typeof dpType === 'number') {
      return { 0: 'raw', 1: 'bool', 2: 'value', 3: 'string', 4: 'enum', 5: 'bitmap' }[dpType] || 'value';
    }
    const type = String(dpType || 'value').toLowerCase();
    if (type === 'boolean') {return 'bool';}
    if (['raw', 'bool', 'value', 'string', 'enum', 'bitmap'].includes(type)) {return type;}
    return 'value';
  }

  _normalizeDPTypeId(dpType) {
    const type = this._normalizeDPTypeName(dpType);
    return { raw: 0, bool: 1, value: 2, string: 3, enum: 4, bitmap: 5 }[type] ?? 2;
  }

  /**
   * Public compatibility alias used by unified drivers.
   * Signature: sendDP(dpId, value, dpType). Internally routes through the
   * confirmation-capable raw sender and falls back to the parser-based sender.
   */
  async sendDP(dpId, value, dpType = 'value', options = {}) {
    const typeName = this._normalizeDPTypeName(dpType);
    const sendOptions = {
      timeout: 2500,
      retries: 0,
      expectEcho: false,
      ...options,
    };

    // WHY(P2475 / Z2M forceTimeUpdates): EF00 TX without initialize -> hollow cluster / no mcuSyncTime.
    try {
      await this._ensureEf00ReadyForTx();
    } catch (_e) { /* soft */ }

    if (typeof this.sendDPWithConfirmation === 'function') {
      const result = await this.sendDPWithConfirmation(dpId, value, typeName, sendOptions);
      if (result?.success) {return true;}
    } else if (typeof this._sendDPRaw === 'function') {
      const rawSent = await this._sendDPRaw(dpId, value, typeName);
      if (rawSent) {return true;}
    }

    if (typeof this.sendTuyaDP === 'function') {
      return this.sendTuyaDP(dpId, this._normalizeDPTypeId(typeName), value);
    }

    return false;
  }

  /**
   * P2475 - arm EF00 listeners / BoundCluster before any TX (DP or mcuSyncTime).
   * @returns {Promise<boolean>}
   */
  async _ensureEf00ReadyForTx() {
    if (this._ef00ReadyArmed) {return true;}
    const zcl = this.zclNode || this.device?.zclNode;
    if (!zcl) {return false;}
    if (!this.zclNode) {this.zclNode = zcl;}
    // WHY(P2484): never re-enter initialize while it is already running (sendTimeSync
    // inside initialize used to nest -> MaxListeners -> heap OOM on Homey 64MB).
    if (
      typeof this.initialize === 'function'
      && !this._initialized
      && !this._p2475InitOnce
      && !this._initializing
    ) {
      try {
        // Prefer device-wide launchOnce (peer instance may already be live)
        if (typeof this.constructor.launchOnce === 'function') {
          await this.constructor.launchOnce(this.device, zcl);
        } else {
          await this.initialize(zcl);
        }
        this._p2475InitOnce = true;
        this._log?.('[P2475] EF00 initialize before TX');
      } catch (e) {
        this._log?.(`[P2475] EF00 initialize soft: ${e.message}`);
      }
    }
    this._ef00ReadyArmed = true;
    return true;
  }

  get safeApp() {
    try {
      if (!this.device || this.device._destroyed) {return null;}
      const homey = this.device.homey;
      if (!homey || homey.isDestroyed) {return null;}
      return homey.app || null;
    } catch (e) {
      return null;
    }
  }

  // ================================================================================
  // v10.2.0: DP FRAGMENTATION REASSEMBLY
  // ================================================================================
  // Large payloads (schedules, firmware data, extended configurations) may be split
  // across multiple DP reports by the device. This reassembly layer buffers fragments
  // keyed by (deviceId, dpId) and delivers the complete payload once all fragments
  // arrive or a 5-second safety timeout fires.

  /**
   * Get the reassembly buffer key for a device+dp combination
   * @param {number} dpId - DataPoint ID
   * @returns {string} Composite key
   */
  _getFragmentKey(dpId) {
    const deviceId = this.device?.getData?.()?.id || this.device?.id || 'unknown';
    return `${deviceId}_${dpId}`;
  }

  /**
   * Feed a raw fragment into the reassembly buffer.
   * Returns the reassembled Buffer when complete, or null if still accumulating.
   *
   * @param {number} dpId - DataPoint ID
   * @param {Buffer} fragment - Raw fragment bytes
   * @param {Object} meta - { totalLength?: number, fragmentIndex?: number, isLast?: boolean }
   * @returns {Buffer|null} Reassembled payload or null if incomplete
   */
  _feedFragment(dpId, fragment, meta = {}) {
    const key = this._getFragmentKey(dpId);

    if (!this._fragmentBuffers.has(key)) {
      this._fragmentBuffers.set(key, {
        fragments: [],
        expectedLen: meta.totalLength || null,
        receivedBytes: 0,
        timer: null,
        createdAt: Date.now(),
      });
    }

    const buf = this._fragmentBuffers.get(key);

    // Append fragment
    buf.fragments.push(Buffer.isBuffer(fragment) ? fragment : Buffer.from(fragment));
    buf.receivedBytes += buf.fragments[buf.fragments.length - 1].length;

    // Update expected length if provided
    if (meta.totalLength && !buf.expectedLen) {
      buf.expectedLen = meta.totalLength;
    }

    this._log(`[TUYA-FRAG] DP${dpId} fragment ${buf.fragments.length}: +${buf.fragments[buf.fragments.length - 1].length}B (total ${buf.receivedBytes}B${buf.expectedLen ? `/${  buf.expectedLen}` : ''})`);

    // Reset timeout
    if (buf.timer) { this._clearTimeout(buf.timer); }
    buf.timer = this._setTimeout(() => {
      this._log(`[TUYA-FRAG] DP${dpId} timeout: assembling ${buf.fragments.length} fragments (${buf.receivedBytes}B)`);
      this._finalizeFragment(key, dpId);
    }, this._FRAGMENT_TIMEOUT_MS);

    // Check completion conditions
    const complete = (buf.expectedLen !== null && buf.receivedBytes >= buf.expectedLen) || meta.isLast === true;
    if (complete) {
      if (buf.timer) { this._clearTimeout(buf.timer); }
      return this._finalizeFragment(key, dpId);
    }

    return null;
  }

  /**
   * Assemble fragments into a single Buffer and clean up the buffer entry.
   * @param {string} key - Fragment buffer key
   * @param {number} dpId - DataPoint ID (for logging)
   * @returns {Buffer} Assembled buffer
   */
  _finalizeFragment(key, dpId) {
    const buf = this._fragmentBuffers.get(key);
    if (!buf) { return Buffer.alloc(0); }

    if (buf.timer) { clearTimeout(buf.timer); }

    const assembled = Buffer.concat(buf.fragments);
    this._fragmentBuffers.delete(key);

    this._log(`[TUYA-FRAG] DP${dpId} assembled: ${buf.fragments.length} fragments -> ${assembled.length}B`);
    return assembled;
  }

  /**
   * Check if a DP value indicates fragmentation (meta flag or partial buffer).
   * Devices that send fragmented payloads often include a total-length header.
   * This method detects whether the incoming value is a fragment vs a complete payload.
   *
   * @param {number} dpId - DataPoint ID
   * @param {any} value - Incoming DP value
   * @returns {boolean} True if value was consumed as a fragment and should NOT be processed normally
   */
  _tryFragmentReassembly(dpId, value, dpType) {
    if (!Buffer.isBuffer(value)) { return false; }

    // WHY(P2302 / #532 diag f84180b7): datatype=2 value DPs are 4-byte BE ints
    // (e.g. DP24 temp [0,0,0,220]=22.0°C). Old heuristic read UInt16BE(2)=220 as
    // "totalLen" and swallowed the payload -> FRAG timeout -> 0B -> dead temp path.
    // Only reassemble RAW (0) or when totalLen clearly exceeds this buffer.
    const dt = Number(dpType);
    if (dt === 1 || dt === 2 || dt === 4 || dt === 5) { return false; }
    if (value.length <= 4 && dt !== 0) { return false; }

    // Heuristic: if buffer starts with a reassembly header byte pattern
    // Tuya fragmented payloads: first 2 bytes = fragment index, next 2 bytes = total length
    if (value.length >= 4) {
      const fragIndex = value.readUInt16BE(0);
      const totalLen = value.readUInt16BE(2);

      // Real multi-frame only: declared total must exceed this buffer
      if (totalLen > 0 && totalLen < 65536 && fragIndex < 256 && totalLen > value.length) {
        const payload = value.slice(4); // Strip reassembly header
        const isLast = (value.length - 4) >= (totalLen - (fragIndex * 200)); // Rough heuristic

        const assembled = this._feedFragment(dpId, payload, {
          totalLength: totalLen,
          fragmentIndex: fragIndex,
          isLast,
        });

        if (assembled) {
          // Reassembly complete - emit the full payload
          this.handleParsedDP(dpId, assembled, 'buffer');
        }
        return true;
      }
    }

    return false;
  }

  /**
   * Clean up all fragment buffers (call on device destroy)
   */
  _cleanupFragments() {
    for (const buf of this._fragmentBuffers.values()) {
      if (buf.timer) { clearTimeout(buf.timer); }
    }
    this._fragmentBuffers.clear();
  }

  // ================================================================================
  // Idea #1: MCU SEQUENCE ECHO PROTOCOL
  // ================================================================================
  // Some MCU firmware versions echo back sent DP commands as reports.
  // This tracking helps distinguish between device-initiated reports and echoes.

  /**
   * Track a sent DP command for echo detection
   * @param {number} dpId - DataPoint ID
   * @param {any} value - Value sent
   * @param {string} sequenceId - Optional sequence ID for correlation
   */
  _trackMCUSequence(dpId, value, sequenceId = null) {
    if (!this._mcuEchoEnabled) {return;}

    const key = `${dpId}_${sequenceId || Date.now()}`;
    this._mcuSequenceTracker.set(key, {
      dpId,
      value,
      timestamp: Date.now(),
      sequenceId
    });

    const discovery = this.device?._dpAutoDiscovery || this.device?._discovery;
    if (discovery?.recordDP) {
      try {
        discovery.recordDP(dpId, value, {
          dpType: 'command',
          direction: 'tx',
          source: 'tuya_ef00_command',
          timestamp: Date.now()
        });
      } catch (err) {
        this._log?.(`[MCU-ECHO] DP${dpId} TX learning skipped: ${err.message}`);
      }
    }

    // Cleanup old entries (keep last 100)
    if (this._mcuSequenceTracker.size > 100) {
      const oldest = Array.from(this._mcuSequenceTracker.keys()).slice(0, 50);
      oldest.forEach(k => this._mcuSequenceTracker.delete(k));
    }
  }

  /**
   * Check if a received DP report is an echo of a sent command
   * @param {number} dpId - DataPoint ID
   * @param {any} value - Received value
   * @returns {boolean} True if this is an echo
   */
  _isMCUEcho(dpId, value) {
    if (!this._mcuEchoEnabled) {return false;}

    const now = Date.now();
    const ECHO_WINDOW_MS = 2000; // 2-second window for echo detection

    for (const [key, entry] of this._mcuSequenceTracker) {
      if (entry.dpId === dpId &&
          JSON.stringify(entry.value) === JSON.stringify(value) &&
          (now - entry.timestamp) < ECHO_WINDOW_MS) {
        this._log(`[MCU-ECHO] DP${dpId} detected as echo of sent command`);
        this._mcuSequenceTracker.delete(key); // Consume the echo
        return true;
      }
    }
    return false;
  }

  // ================================================================================
  // Idea #19: DP BIDIRECTIONAL CONFIRMATION
  // ================================================================================
  // Wait for DP report after sending command, with timeout and retry logic.

  /**
   * Send DP with confirmation waiting
   * @param {number} dpId - DataPoint ID
   * @param {any} value - Value to send
   * @param {string} dpType - DP type
   * @param {Object} options - { timeout, retries, expectEcho }
   * @returns {Promise<Object>} - { success, confirmed, retries }
   */
  async sendDPWithConfirmation(dpId, value, dpType = 'value', options = {}) {
    const {
      timeout = this._confirmationTimeoutMs,
      retries = this._confirmationRetries,
      expectEcho = true
    } = options;

    let lastError = null;
    let confirmResult = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        // Track sequence for echo detection
        const sequenceId = `cmd_${dpId}_${Date.now()}`;
        this._trackMCUSequence(dpId, value, sequenceId);

        // Send the DP command
        this._log(`[DP-CONFIRM] Sending DP${dpId} = ${value} (attempt ${attempt + 1}/${retries + 1})`);

        // Use the existing sendDP method
        const sent = await this._sendDPRaw(dpId, value, dpType);
        if (!sent) {
          lastError = new Error(`Failed to send DP${dpId}`);
          continue;
        }

        // Wait for confirmation if expected
        if (expectEcho) {
          confirmResult = await this._waitForDPConfirmation(dpId, value, timeout);
          if (confirmResult.confirmed) {
            this._log(`[DP-CONFIRM] DP${dpId} confirmed after ${confirmResult.waitTime}ms`);
            return { success: true, confirmed: true, retries: attempt, waitTime: confirmResult.waitTime };
          }
          this._log(`[DP-CONFIRM] DP${dpId} not confirmed within ${timeout}ms`);
        } else {
          return { success: true, confirmed: false, retries: attempt };
        }
      } catch (err) {
        lastError = err;
        this._error(`[DP-CONFIRM] Attempt ${attempt + 1} failed:`, err.message);
      }
    }

    return { success: false, confirmed: false, retries: retries, error: lastError?.message };
  }

  /**
   * Wait for DP confirmation report
   * @param {number} dpId - DataPoint ID to wait for
   * @param {any} expectedValue - Expected value (for validation)
   * @param {number} timeout - Timeout in ms
   * @returns {Promise<Object>} - { confirmed, waitTime }
   */
  _waitForDPConfirmation(dpId, expectedValue, timeout) {
    return new Promise((resolve) => {
      const startTime = Date.now();
      let resolved = false;

      const cleanup = () => {
        if (!resolved) {
          resolved = true;
          this._clearTimeout(timer);
          if (handler) {
            this.removeListener('dpReport', handler);
          }
        }
      };

      const timer = this._setTimeout(() => {
        cleanup();
        resolve({ confirmed: false, waitTime: timeout });
      }, timeout);

      // Listen for DP reports
      const handler = (report) => {
        if (report.dpId === dpId && !resolved) {
          // Check if this is an echo (we track it ourselves)
          if (!this._isMCUEcho(dpId, report.value)) {
            // Device-initiated report
            const waitTime = Date.now() - startTime;
            cleanup();
            resolve({ confirmed: true, waitTime, report });
          }
        }
      };

      this.on('dpReport', handler);
    });
  }

  /**
   * Raw DP send implementation (extracted from sendDP for reuse)
   * @private
   */
  async _sendDPRaw(dpId, value, dpType) {
    try {
      // WHY(P2467): UnifiedCoverBase used to create manager without initialize() -
      // fall back to device.zclNode so TX still uses structured datapoint path.
      const zclNode = this.zclNode || this.device?.zclNode;
      if (!zclNode) {return false;}
      if (!this.zclNode) {this.zclNode = zclNode;}

      // P2314: heal hollow IEEE before cluster.datapoint (PresentSky dead controls)
      try {
        const { healZigbeeNodeIdentity } = require('../io/healZigbeeNodeIdentity');
        await healZigbeeNodeIdentity(this.device, { force: false });
      } catch (_e) { /* noop */ }

      const endpoint = zclNode.endpoints?.[1] || zclNode.endpoints?.[2];
      if (!endpoint) {return false;}

      if (this.device._universalDPSender && !this._inSendDPRaw) {
        // WHY(P2467): avoid recursion - UniversalDPSender.sendTuyaDP -> mgr.sendDP -> here
        this._inSendDPRaw = true;
        try {
          return await this.device._universalDPSender.sendTuyaDP(dpId, value, dpType);
        } finally {
          this._inSendDPRaw = false;
        }
      }

      const typeName = this._normalizeDPTypeName(dpType);
      const typeId = this._normalizeDPTypeId(typeName);

      let buffer;
      if (typeName === 'bool') {
        buffer = Buffer.from([value ? 1 : 0]);
      } else if (typeName === 'enum' || typeName === 'bitmap') {
        buffer = Buffer.from([Number(value) & 0xFF]);
      } else if (typeName === 'string') {
        buffer = Buffer.from(String(value || ''), 'latin1');
      } else if (typeName === 'raw' && Buffer.isBuffer(value)) {
        buffer = value;
      } else {
        buffer = Buffer.alloc(4);
        buffer.writeUInt32BE(Math.round(Number(value) || 0), 0);
      }

      const transid = Math.floor(Math.random() * 255);
      const cluster = endpoint.clusters?.tuya
        || endpoint.clusters?.tuyaManufacturer
        || endpoint.clusters?.manuSpecificTuya
        || endpoint.clusters?.[0xEF00]
        || endpoint.clusters?.[61184];

      // L1 - structured datapoint args (matches TuyaSpecificCluster COMMANDS)
      if (cluster?.datapoint) {
        try {
          await cluster.datapoint({
            status: 0,
            transid,
            dp: Number(dpId) & 0xff,
            datatype: typeId,
            length: buffer.length,
            data: buffer,
          });
          return true;
        } catch (err) {
          this._log?.(`[DP-RAW] datapoint failed: ${err?.message || err}`);
          if (this._stopIfUnreachable(err)) {return false;}
        }
      }

      // L2 - endpoint.sendFrame (bypass Homey datapoint IEEE path when possible)
      // WHY(P2467): Tuya TY_DATA_REQUEST payload is seq16 + dp + type + len16 + data
      const frame = Buffer.alloc(6 + buffer.length);
      frame.writeUInt16BE(transid & 0xffff, 0);
      frame[2] = Number(dpId) & 0xff;
      frame[3] = typeId;
      frame.writeUInt16BE(buffer.length, 4);
      buffer.copy(frame, 6);

      if (typeof endpoint.sendFrame === 'function') {
        try {
          await endpoint.sendFrame(0xEF00, frame, 0x00);
          return true;
        } catch (err) {
          this._log?.(`[DP-RAW] sendFrame failed: ${err?.message || err}`);
          if (this._stopIfUnreachable(err)) {return false;}
        }
      }

      if (this.device.io?.sendRaw) {
        try {
          const ok = await this.device.io.sendRaw(0xEF00, frame, { endpoint: 1, command: 0x00 });
          if (ok) {return true;}
        } catch (_e) { /* noop */ }
      }

      return false;
    } catch (err) {
      this._error(`[DP-RAW] Send failed:`, err.message);
      return false;
    }
  }

  /**
   * Initialize Tuya EF00 support
   */
  async initialize(zclNode) {
    // WHY(P2484 / GH#548 Wuma diag 97413373 @ 9.0.908): re-entrant initialize() stacked
    // dozens of .on('dp'|'response'|...) listeners -> MaxListenersExceeded -> V8 heap OOM.
    if (this._initialized) {return true;}
    if (this._initializing) {return false;}

    // WHY(P2486b): multiple instances OK - launch ONLY if none already launched on device.
    const peer = TuyaEF00Manager.findLaunched(this.device);
    if (peer && peer !== this) {
      this._initialized = true;
      this._p2475InitOnce = true;
      this._skippedAsPeerLaunch = true;
      this._log('[TUYA] P2486 skip launch - peer EF00 manager already running');
      return true;
    }

    this._initializing = true;

    const verbose = process.env.TUYA_EF00_VERBOSE === '1';
    const massif = (msg) => { if (verbose) {this._log(msg);} };

    try {
    // DIAGNOSTIC MASSIF - gated (default off on Homey - flood = OOM)
    massif('[SCAN] [DIAGNOSTIC-MASSIF-TUYA] =======================================');
    massif('[SCAN] [DIAGNOSTIC-MASSIF-TUYA] TuyaEF00Manager.initialize() APPELÉ');
    massif(`[SCAN] [DIAGNOSTIC-MASSIF-TUYA] Device: ${this.device.getName()}`);
    massif(`[SCAN] [DIAGNOSTIC-MASSIF-TUYA] zclNode: ${zclNode ? 'PRÉSENT' : 'NULL'}`);
    massif(`[SCAN] [DIAGNOSTIC-MASSIF-TUYA] zclNode endpoints: ${JSON.stringify(Object.keys(zclNode?.endpoints || {}))}`);

    // Store zclNode reference
    this.zclNode = zclNode;

    // Get device identifiers for profile matching
    const model = getModelId(this.device);
    const manufacturer = getManufacturer(this.device);

    massif(`[SCAN] [DIAGNOSTIC-MASSIF-TUYA] Model: ${model}, Manufacturer: ${manufacturer}`);
    this._log(`[TUYA] Initializing TuyaEF00Manager for ${model}/${manufacturer}`);

    // WHY(P2486): early exits must mark done - else every TX/_ensureEf00Ready
    // re-enters initialize and floods Homey logs (ed0de063 / 97413373 @ 9.0.908).
    if (!zclNode) {
      this._initialized = true;
      this._p2475InitOnce = true;
      return false;
    }

    this._log('[TUYA] Initializing EF00 manager...');

    this._log(`[TUYA] [LIST] Device: ${model} (${manufacturer})`);

    // Load centralized Tuya profile
    const profile = getTuyaProfile(model, manufacturer);
    if (profile) {
      this._log(`[TUYA] [OK] Profile loaded: ${profile.name}`);
      this._log(`[TUYA] Driver: ${profile.driver || 'auto'}`);
      this.device.setStoreValue('tuya_profile', profile.key).catch(() => { });
      this.tuyaProfile = profile;
    } else {
      this._log(`[TUYA] [WARN]  No profile for ${model}/${manufacturer} - using generic`);
    }

    // Try to get device info from database
    this.deviceInfo = getDeviceInfo(model, manufacturer);
    if (this.deviceInfo) {
      this._log(`[TUYA] [OK] Found in database: ${this.deviceInfo.name}`);
      this._log(`[TUYA]    Recommended driver: ${this.deviceInfo.driver}`);
      this._log(`[TUYA]    DPs: ${Object.keys(this.deviceInfo.dps).join(', ')}`);
    } else {
      this._log('[TUYA] [INFO]  Device not in database, using fallback mappings');
    }

    // Check if device has Tuya EF00 cluster (multiple possible names)
    const endpoint = zclNode.endpoints?.[1];
    if (!endpoint || !endpoint.clusters) {
      this._log('[TUYA] No endpoint 1 or clusters found');
      this._initialized = true;
      this._p2475InitOnce = true;
      return false;
    }

    // v5.2.9: ENHANCED CLUSTER DETECTION
    // Try all possible cluster names and numeric IDs
    let tuyaCluster = endpoint.clusters.tuya
      || endpoint.clusters.tuyaManufacturer
      || endpoint.clusters.tuyaSpecific
      || endpoint.clusters.manuSpecificTuya
      || endpoint.clusters['61184']  // 0xEF00 as string
      || endpoint.clusters[61184]    // 0xEF00 as number
      || endpoint.clusters['0xEF00'] // Hex string
      || endpoint.clusters[0xEF00];  // Hex literal

    // v5.2.9: If cluster not found by name, try to bind it directly
    if (!tuyaCluster && model.toUpperCase() === 'TS0601') {
      this._log('[TUYA] [FIX] TS0601 detected but cluster not found by name, attempting direct bind...');
      this._log('[TUYA] Available clusters:', Object.keys(endpoint.clusters).join(', '));

      // Try to use the endpoint's bind method to access the cluster
      try {
        // Check if we can access via zclNode directly
        if (typeof endpoint.bind === 'function') {
          await endpoint.bind(61184).catch(() => { });
          this._log('[TUYA] [OK] Cluster 61184 bind attempted');
        }

        // Re-check for cluster after bind
        tuyaCluster = endpoint.clusters.tuya
          || endpoint.clusters['61184']
          || endpoint.clusters[61184];
      } catch (bindErr) {
        this._log('[TUYA] [WARN] Bind attempt failed:', bindErr.message);
      }
    }

    if (!tuyaCluster) {
      // v5.2.9: For TS0601, and ALL TS02xx/TS004x battery devices, still setup even without visible cluster
      // Many battery devices hide EF00 cluster during quick pairing but send DPs later!
      const modelUpper = model.toUpperCase();
      // WHY(P3432 / #2283): HOBEIAN ZG-204ZK & siblings send EF00 DPs under their own
      // identity (no TS0601) - a sleepy interview that hides 0xEF00 must still arm passive RX.
      let hobeianDp = false;
      try { hobeianDp = require('../protocol/HobeianDpRadarModels').isHobeianDpRadar(manufacturer, model); } catch (_e) { /* optional */ }
      if (modelUpper === 'TS0601' || modelUpper.startsWith('TS02') || modelUpper.startsWith('TS004') || modelUpper.startsWith('TS130') || hobeianDp) {
        this._log(`[TUYA] [WARN] ${modelUpper} device but cluster 0xEF00 not accessible`);
        this._log('[TUYA] [LIST] Setting up passive DP listener mode...');
        // Store that we're in passive mode
        this.passiveMode = true;
        this.device.setStoreValue('tuya_passive_mode', true).catch(() => { });
        // Continue with setup but skip active commands
        const passiveOk = await this._setupPassiveMode(endpoint, manufacturer);
        if (passiveOk !== false) {
          this._initialized = true;
          this._p2475InitOnce = true;
        }
        return passiveOk;
      }

      this._log('[TUYA] [INFO]  Device uses standard Zigbee clusters (not Tuya DP protocol)');
      this._log('[TUYA] [OK] Available clusters:', Object.keys(endpoint.clusters).join(', '));
      this._log('[TUYA] [INFO]  Tuya EF00 manager not needed for this device');
      // Mark done so we do not re-enter forever on ZCL-only sensors (temphumidsensor)
      this._initialized = true;
      this._p2475InitOnce = true;
      return false;
    }

    this._log('[TUYA] [OK] EF00 cluster detected');
    this.tuyaCluster = tuyaCluster; // Store for later use

    // WHY(P3467 / GH#632 TRV602Z): opt-in RX before TX. The time sync below waits on a sleepy end
    // device; until it returns no datapoint listener exists and every DP report is dropped.
    // Only drivers that set device._ef00RxBeforeTimeSync (exact couples) change order; the later
    // setupDatapointListener call is a no-op (P2484 idempotent guard).
    // WHY(P3704): always bind RX datapoint listeners BEFORE sendTimeSync TX so
    // incoming DP reports arriving while timeSync awaits are never dropped (idempotent).
    this.setupDatapointListener(tuyaCluster);

    // WHY(P3638 / #767): clockless sleepy battery sensors (e.g. ZG-106Z) do not
    // need unsolicited boot or 3 AM time sync TX while asleep.
    const _skipClocklessSleepySync = isSleepyBattery(this.device) && require('../zigbee/TimeClusterPolicy').isSleepyNoClock(this.device);
    if (!_skipClocklessSleepySync) {
      await this.sendTimeSync(zclNode);
    }

    // Schedule daily sync at 3 AM
    this.scheduleDailySync(zclNode);

    // [GUARD] Smart-Adapt: Watchdog Ping (Keep-Alive)
    this._startWatchdogPing(zclNode);

    // Listen for incoming datapoints
    this.setupDatapointListener(tuyaCluster);

    // [NEW] Request DPs from database if available, otherwise use fallback
    // WHY(P3704 / #767): sleepy battery end-devices with cluster 0xEF00 (e.g. ZG-106Z)
    // are asleep on non-firstInit app restarts; firing 10+4 boot DP queries causes
    // guaranteed TX errors. Only query on mains devices, forceActiveTuyaMode, or isFirstInit.
    const _skipSleepyBootDpQuery = isSleepyBattery(this.device)
      && typeof this.device?.isFirstInit === 'function'
      && !this.device.isFirstInit();
    if (_skipSleepyBootDpQuery) {
      this._log('[TUYA] P3704 skip boot DP query/retry burst on sleepy non-firstInit battery device (passive RX only)');
    } else {
    this._log('[TUYA] [SCAN] Will request critical DPs after initialization...');
    this._dpRequestTimer = safeSetTimeout(this.device, async () => {
      if (!this.device || this.device._destroyed) {return;}
      this._log('[TUYA] NOW requesting critical DPs...');

      if (this.deviceInfo && this.deviceInfo.dps) {
        // Use database DPs
        const dpIds = Object.keys(this.deviceInfo.dps);
        this._log(`[TUYA] Requesting ${dpIds.length} DPs from database: [${dpIds.join(', ')}]`);
        for (const dpId of dpIds) {
          if (!this.device || this.device._destroyed) {return;}
          await this.requestDP(parseInt(dpId));
          await new Promise(resolve => safeSetTimeout(this.device, resolve, 200)); // Space out requests
        }
      } else {
        // Fallback: request common DPs
        this._log('[TUYA] Requesting common DPs (fallback)...');
        for (const dp of [1, 2, 4, 15, 3, 5, 9, 101, 102, 14]) {
          if (!this.device || this.device._destroyed) {return;}
          await this.requestDP(dp);
          await new Promise(resolve => safeSetTimeout(this.device, resolve, 200));
        }
      }

      this._log('[TUYA] All critical DP requests sent');

      // Schedule a retry after 30s if no data received
      this._dpRetryTimer = safeSetTimeout(this.device, () => {
        if (!this.device || this.device._destroyed) {return;}
        // WHY(P3704): honor "if no data received" to avoid duplicate TX bursts after RX arrived.
        if (this._dpReceivedCount > 0) {
          this._log('[TUYA] P3704 skip 30s DP retry (data already received)');
          return;
        }
        this._log('[TUYA] Retry: Requesting DPs again for stubborn devices...');
        if (this.deviceInfo && this.deviceInfo.dps) {
          const dpIds = Object.keys(this.deviceInfo.dps);
          dpIds.forEach(dpId => this.requestDP(parseInt(dpId)));
        } else {
          [1, 2, 4, 15].forEach(dp => this.requestDP(dp)); // Most critical DPs
        }
      }, 30000);
    }, 5000); // Wait 5s for device to be fully ready (increased from 3s)
    }

    this._initialized = true;
    this._p2475InitOnce = true;
    try {
      if (this.device) {this.device.__ef00LaunchedManager = this;}
    } catch (_) { /* noop */ }
    return true;
    } finally {
      this._initializing = false;
    }
  }

  /**
   * v5.2.9: Setup passive mode for TS0601 devices where cluster isn't accessible
   * This mode listens for incoming DP reports without sending active requests
   */
  async _setupPassiveMode(endpoint, manufacturer) {
    this._log('[TUYA-PASSIVE] Setting up passive DP listener mode...');
    this._log('[TUYA-PASSIVE] Manufacturer:', manufacturer);

    // v5.2.14: Comprehensive DP mappings for common TS0601 devices
    const PASSIVE_DP_MAPPINGS = {
      // P3658b GH#683: HOBEIAN ZG-204ZV 4-in-1 (2xAAA battery)
      '_TZE200_rhgsbacq': {
        1: { capability: 'alarm_motion', parser: (v) => Boolean(v) },
        101: { capability: 'measure_humidity', parser: (v) => v },
        106: { capability: 'measure_luminance', parser: (v) => v },
        110: { capability: 'measure_battery', parser: (v) => v },
        111: { capability: 'measure_temperature', parser: (v) => v / 10 },
      },
      '_TZE200_3towulqd': {
        1: { capability: 'alarm_motion', parser: (v) => Boolean(v) },
        3: { capability: 'measure_temperature', parser: (v) => v / 10 },
        4: { capability: 'measure_humidity', parser: (v) => v },
        9: { capability: 'measure_luminance', parser: (v) => v },
        15: { capability: 'measure_battery', parser: (v) => v },
      },
      '_TZE200_a8sdabtg': { // Soil sensor
        1: { capability: 'measure_temperature', parser: (v) => v / 10 },
        2: { capability: 'measure_humidity', parser: (v) => v },
        3: { capability: 'measure_temperature', parser: (v) => v / 10 }, // soil temp
        4: { capability: 'measure_battery', parser: (v) => v },
        5: { capability: 'measure_humidity', parser: (v) => v }, // soil moisture
        15: { capability: 'measure_battery', parser: (v) => v },
      },
      // v5.2.70: Soil sensor _TZE284_oitavov2 (from diagnostic report)
      '_TZE284_oitavov2': {
        1: { capability: 'measure_temperature', parser: (v) => v / 10 },  // Air temp
        2: { capability: 'measure_humidity', parser: (v) => v },          // Air humidity
        3: { capability: 'measure_temperature', parser: (v) => v / 10 },  // Soil temp
        4: { capability: 'measure_humidity', parser: (v) => v },          // Soil moisture
        14: { capability: 'measure_battery', parser: (v) => v },
        15: { capability: 'measure_battery', parser: (v) => v },
      },
      // v5.3.45: Climate sensor ZTH05Z variants - FIXED DP mappings from Zigbee2MQTT
      // Source: github.com/Koenkk/zigbee-herdsman-converters/src/devices/tuya.ts
      '_TZE284_vvmbj46n': {
        1: { capability: 'measure_temperature', parser: (v) => v / 10 },  // Temperature (/10)
        2: { capability: 'measure_humidity', parser: (v) => v },          // Humidity (%) - NOT /10!
        4: { capability: 'measure_battery', parser: (v) => v },           // Battery (%)
        9: { type: 'setting', name: 'temp_unit' },                        // Temperature unit (0=C, 1=F)
        10: { type: 'setting', name: 'max_temp_alarm' },                  // Max temp alarm
        11: { type: 'setting', name: 'min_temp_alarm' },                  // Min temp alarm
        12: { type: 'setting', name: 'max_humidity_alarm' },              // Max humidity alarm
        13: { type: 'setting', name: 'min_humidity_alarm' },              // Min humidity alarm
        14: { type: 'setting', name: 'temp_alarm_state' },                // Temp alarm state
        15: { capability: 'measure_battery', parser: (v) => v },          // Battery (alt) / humidity alarm
        17: { type: 'setting', name: 'temp_report_interval' },            // Temp report interval (min)
        18: { type: 'setting', name: 'hum_report_interval' },             // Humidity report interval
        19: { type: 'setting', name: 'temp_sensitivity' },                // Temp sensitivity (/10)
        20: { type: 'setting', name: 'hum_sensitivity' },                 // Humidity sensitivity
      },
      '_TZE200_vvmbj46n': {
        1: { capability: 'measure_temperature', parser: (v) => v / 10 },  // Temperature (/10)
        2: { capability: 'measure_humidity', parser: (v) => v },          // Humidity (%)
        4: { capability: 'measure_battery', parser: (v) => v },           // Battery (%)
        15: { capability: 'measure_battery', parser: (v) => v },          // Battery (alt)
      },
      '_TZE200_upagmta9': {
        1: { capability: 'measure_temperature', parser: (v) => v / 10 },
        2: { capability: 'measure_humidity', parser: (v) => v },
        4: { capability: 'measure_battery', parser: (v) => v },
      },
      '_TZE204_upagmta9': {
        1: { capability: 'measure_temperature', parser: (v) => v / 10 },
        2: { capability: 'measure_humidity', parser: (v) => v },
        4: { capability: 'measure_battery', parser: (v) => v },
      },
      // v5.2.90: Radar presence sensor _TZE200_rhgsbacq
      // DUPLICATE block removed
      // PIR sensors
      '_TZE200_ppuj1vem': {
        1: { capability: 'alarm_motion', parser: (v) => Boolean(v) },
        4: { capability: 'measure_battery', parser: (v) => v },
        9: { capability: 'pir_sensitivity', parser: (v) => v },
        101: { capability: 'measure_luminance', parser: (v) => v },
        102: { capability: 'pir_time', parser: (v) => v },
      },
      // USB outlets (mains powered)
      '_TZ3000_u3oupgdy': {
        1: { capability: 'onoff', parser: (v) => Boolean(v) },
        101: { capability: 'onoff.gang2', parser: (v) => Boolean(v) },
        102: { capability: 'onoff.usb', parser: (v) => Boolean(v) },
      },
      // Contact sensors
      '_TZE200_pay2byax': {
        1: { capability: 'alarm_contact', parser: (v) => Boolean(v) },
        2: { capability: 'measure_battery', parser: (v) => Math.min(100, v) },
        101: { capability: 'measure_luminance', parser: (v) => v },
      },
      // Generic fallback for unknown TS0601 - P122: do NOT invent alarm_motion
      // (misclassifies soil/climate/contact as PIR). Only soft sensor scalars.
      '_generic': {
        2: { capability: 'measure_humidity', parser: (v) => v },
        3: { capability: 'measure_temperature', parser: (v) => v / 10 },
        4: { capability: 'measure_battery', parser: (v) => v },
        5: { capability: 'measure_humidity', parser: (v) => v }, // soil moisture
        15: { capability: 'measure_battery', parser: (v) => v },
        103: { capability: 'measure_luminance', parser: (v) => v },
      }
    };

    // Find matching DP mappings
    let dpMappings = null;
    for (const [mfr, mappings] of Object.entries(PASSIVE_DP_MAPPINGS)) {
      if (mfr !== '_generic' && manufacturer.toUpperCase().startsWith(mfr.toUpperCase())) {
        dpMappings = mappings;
        this._log(`[TUYA-PASSIVE] [OK] Found DP mappings for ${mfr}`);
        break;
      }
    }

    if (!dpMappings) {
      // WHY(P3432b): when the driver owns its own dpMappings (e.g. presence_sensor_radar ZG-204ZK
      // where DP4=distance and DP2=sensitivity), do NOT apply _generic (which maps DP4->battery
      // and DP2->humidity). Emit dpReport so the driver's _handleDP handles every DP cleanly.
      const driverOwnsDpMap = !!(this.device?.dpMappings && Object.keys(this.device.dpMappings).length > 0);
      dpMappings = driverOwnsDpMap ? {} : PASSIVE_DP_MAPPINGS['_generic'];
      this._log(driverOwnsDpMap ? '[TUYA-PASSIVE] Deferring DP mapping to driver dpMappings' : '[TUYA-PASSIVE] Using generic DP mappings');
    }

    this.dpMappings = dpMappings;

    // Setup ZCL raw frame listener + TuyaBoundCluster via endpoint
    try {
      // WHY(P3432b / #2283): zigbee-clusters routes incoming device->Homey 0xEF00 commands
      // (dataReport/dataResponse/reporting/response) via endpoint.bindings[clusterName].
      // Bind TuyaBoundCluster in passive mode too so sleepy ZG-204ZK frames are never dropped.
      if (TuyaBoundCluster && endpoint && typeof endpoint.bind === 'function' && !this._tuyaBoundCluster) {
        try {
          const passiveBound = new TuyaBoundCluster({
            device: this.device,
            onDataReport: (parsed) => {
              if (parsed?.datapoints && this.device && !this.device.destroyed) {
                for (const dp of parsed.datapoints) {
                  this._applyDPValue(dp.dp, dp.value);
                }
              }
            },
            onDataResponse: (parsed) => {
              if (parsed?.datapoints && this.device && !this.device.destroyed) {
                for (const dp of parsed.datapoints) {
                  this._applyDPValue(dp.dp, dp.value);
                }
              }
            },
            onMcuSyncTime: () => {
              setImmediate(() => {
                this.sendTimeSync(this.device.zclNode, {
                  doubleSync: true,
                  useExtended: this._needsExtendedPayload()
                });
              });
            },
          });
          for (const clusterName of ['tuya', 'tuyaSpecific', 'manuSpecificTuya', 'tuyaManufacturer', 61184, 0xEF00]) {
            try {
              endpoint.bind(clusterName, passiveBound);
              this._tuyaBoundCluster = passiveBound;
              this._log(`[TUYA-PASSIVE] [OK] TuyaBoundCluster bound with name: ${clusterName}`);
              break;
            } catch (_bindErr) { /* try next name */ }
          }
        } catch (boundErr) {
          this._log('[TUYA-PASSIVE] [WARN] TuyaBoundCluster bind skipped:', boundErr.message);
        }
      }

      // Listen for raw ZCL frames on endpoint 1
      if (endpoint && typeof endpoint.on === 'function') {
        this._p3643BindListener('passive:endpoint:zcl', endpoint, 'zcl', (frame) => {
          if (!this._p3643IsDeviceAlive()) { return; }
          this._handlePassiveFrame(frame);
        });
        this._log('[TUYA-PASSIVE] [OK] ZCL frame listener registered');
      }

      // Also try to listen on any visible clusters
      for (const [clusterName, cluster] of Object.entries(endpoint.clusters || {})) {
        if (cluster && typeof cluster.on === 'function') {
          this._p3643BindListener('passive:' + clusterName + ':data', cluster, 'data', (data) => {
            if (!this._p3643IsDeviceAlive()) { return; }
            this._log(`[TUYA-PASSIVE] Data from cluster ${clusterName}:`, boundedJson(data));
            this._handlePassiveData(data);
          });
          this._p3643BindListener('passive:' + clusterName + ':dataReport', cluster, 'dataReport', (data) => {
            if (!this._p3643IsDeviceAlive()) { return; }
            this._log(`[TUYA-PASSIVE] DataReport from cluster ${clusterName}:`, boundedJson(data));
            this._handlePassiveData(data);
          });
        }
      }

      this._log('[TUYA-PASSIVE] [OK] Passive mode configured');
      this._log('[TUYA-PASSIVE] [INFO] Device will report data when it wakes up');
      this._log('[TUYA-PASSIVE] [INFO] Battery devices may take up to 24h for first report');

      return true;
    } catch (err) {
      this._error('[TUYA-PASSIVE] Failed to setup passive mode:', err.message);
      return false;
    }
  }

  /**
   * Handle raw ZCL frame in passive mode
   */
  _handlePassiveFrame(frame) {
    try {
      if (!frame || !frame.data) {return;}

      this._log('[TUYA-PASSIVE] [PKG] Raw frame received:', frame);
      const data = frame.data;

      let parsedAny = false;
      let offset = 0;

      // Détecter dynamiquement le décalage de l'en-tête ZCL
      // v10.6.0 FIX: manufacturer-specific bit (0x04) - header is then 5 bytes
      // (fc + mfrCode LE + tsn + cmdId), cmdId at data[4], so the Tuya
      // status/trans pair starts at 5 and DPs at 7. The old code only knew
      // the 3-byte header form and parsed DPs from inside the header.
      if (data.length >= 6) {
        const mfrBit = (data[0] & 0x04) !== 0;
        const cmdId = mfrBit ? data[4] : data[2];
        const fcBits = data[0] & 0x03;
        const knownCmd = cmdId === 0x01 || cmdId === 0x02 || cmdId === 0x24;
        // Si fcBits correspond à une commande spécifique au cluster et cmdId est connu
        if (fcBits === 0x01 && knownCmd) {
          offset = mfrBit ? 7 : 5; // header ZCL (3 ou 5 octets) + Tuya status/trans (2 octets)
        } else {
          offset = 2; // En-tête ZCL déjà retiré par le framework, seuls status/trans subsistent
        }
      }

      const parseFromOffset = (startOffset) => {
        let idx = startOffset;
        let success = false;
        while (idx < data.length - 4) {
          const dp = data[idx];
          const type = data[idx + 1];
          const len = (data[idx + 2] << 8) | data[idx + 3];

          // Validation stricte du Datapoint
          if (type >= 0x00 && type <= 0x05 && len >= 0 && len < 256 && idx + 4 + len <= data.length) {
            const valueBuf = data.slice(idx + 4, idx + 4 + len);
            
            let value;
            if (type === 0x01 && len === 1) { // Bool
              value = valueBuf[0] !== 0;
            } else if (type === 0x02 && len === 4 && valueBuf.length >= 4) { // Value 32-bit
              value = valueBuf.readInt32BE ? valueBuf.readInt32BE(0) :
                (valueBuf[0] << 24) | (valueBuf[1] << 16) | (valueBuf[2] << 8) | valueBuf[3];
            } else if (type === 0x02 && len > 0) { // Valeurs non standard
              value = 0;
              for (let i = 0; i < Math.min(len, valueBuf.length); i++) {
                value = (value << 8) | (valueBuf[i] & 0xFF);
              }
            } else if (type === 0x04 && len >= 1) { // Enum
              value = valueBuf[0];
            } else {
              value = valueBuf;
            }

            this._log(`[TUYA-PASSIVE] [OK] Parsed DP${dp} type=${type} len=${len} value=${boundedJson(value)}`);
            this._applyDPValue(dp, value);
            success = true;

            idx += 4 + len;
          } else {
            idx++;
          }
        }
        return success;
      };

      parsedAny = parseFromOffset(offset);

      // Fallback de balayage complet si l'offset auto-détecté échoue
      if (!parsedAny && offset !== 0) {
        this._log('[TUYA-PASSIVE] [WARN] Auto-detected offset parsed nothing, falling back to full buffer scan...');
        parsedAny = parseFromOffset(0);
      }
      // P2933: evidence-based short-length variant (profile overlay) - only if both failed
      if (!parsedAny && offset >= 2) {
        try {
          const r = require('./TuyaZigbeeProfileOverlay').parseFallback(this.device, data.slice(offset - 2));
          if (r.format === 'short_len') {
            for (const d of r.dps) {
              const v = d.type === 'bool' ? d.data[0] !== 0 : d.type === 'value' || d.type === 'enum' ? d.data.reduce((a, x) => (a << 8) | x, 0) : d.data;
              this._log(`[TUYA-PASSIVE] short_len DP${d.dp}=${boundedJson(v)}`);
              this._applyDPValue(d.dp, v);
            }
          }
        } catch (_e) { /* optional */ }
      }
    } catch (err) {
      this._error('[TUYA-PASSIVE] Frame parse error:', err.message);
    }
  }

  /**
   * Handle data in passive mode
   */
  _handlePassiveData(data) {
    try {
      if (!data) {return;}

      const dp = data.dpId ?? data.dp;
      const value = data.dpValue ?? data.data ?? data.value;

      if (dp !== undefined && value !== undefined) {
        try { require('../zigbee/PowerOnMethodSelector').markEf00Seen(this.device); } catch (_e) { /* soft P3579 */ }
        this._applyDPValue(dp, value);
      }
    } catch (err) {
      this._error('[TUYA-PASSIVE] Data parse error:', err.message);
    }
  }

  /**
   * Apply DP value to capability
   * v5.2.14: Enhanced to emit ALL required events for drivers and BatteryManager
   */
  // WHY(P3645): chatty EF00 sensors (~3-4 DP/s, e.g. ZY-N1 sound meter) triggered
  // 3x setStoreValue IPC writes per frame, saturating CPU until Homey killed the app
  // ("CPU Warning Limit Reached"). Throttle KPI store writes to once per 30s per DP.
  _persistDpKpiThrottled(dp, value) {
    if (!this.device || typeof this.device.setStoreValue !== 'function') {return;}
    const now = Date.now();
    if (!this._lastDpKpiStoreWrite) {this._lastDpKpiStoreWrite = new Map();}
    const last = this._lastDpKpiStoreWrite.get(dp) || 0;
    if (now - last < 30000) {return;}
    if (this._lastDpKpiStoreWrite.size > 200) {this._lastDpKpiStoreWrite.clear();}
    this._lastDpKpiStoreWrite.set(dp, now);
    this.device.setStoreValue('last_data_received', now).catch(() => { });
    this.device.setStoreValue(`dp_${dp}_value`, value).catch(() => { });
    this.device.setStoreValue(`dp_${dp}_timestamp`, now).catch(() => { });
  }

  // P3649: throttle KPI/diagnostic store writes (>=60s per key, first write immediate)
  // to prevent Homey full-store disk serialization storms on 3-4 Hz analog DPs.
  _setStoreValueThrottled(key, value, minIntervalMs = 60000) {
    if (!this.device || typeof this.device.setStoreValue !== 'function') { return; }
    let map = this._p3649StoreWriteAt;
    if (!map) { map = Object.create(null); this._p3649StoreWriteAt = map; }
    const now = Date.now();
    const last = map[key];
    if (last !== undefined && now - last < minIntervalMs) { return; }
    if (!(key in map) && Object.keys(map).length >= 256) {
      map = Object.create(null);
      this._p3649StoreWriteAt = map;
    }
    map[key] = now;
    const res = this.device.setStoreValue(key, value);
    if (res && typeof res.catch === 'function') { res.catch(() => { }); }
  }

  _applyDPValue(dp, value) {
    const mapping = this.dpMappings ? this.dpMappings[dp] : null;

    this._log(`[TUYA-PASSIVE] [IN] Processing DP${dp} = ${boundedJson(value)}`);

    if (this._isRecentDuplicateDP(dp, value, { source: 'passive' })) {
      { const _s = require('../utils/dp-log-sampler'); if (_s.shouldLogDup(this, dp, _s.isVerbose(this.device))) {this._log(`[TUYA-PASSIVE] [SKIP] Duplicate DP${dp} state suppressed (x${(this._p3065DupLogN && this._p3065DupLogN[String(dp).slice(0, 8)]) || 1})`);} } // P3065 sampled
      return;
    }

    // P3578: a user override (driver/app settings) beats the driver mapping for this DP.
    try { if (require('../intelligence').applyUserOverride(this.device, dp, value)) { return; } } catch (_e) { /* optional */ }

    // v5.2.14 + P3649: Store last data received for KPI (throttled >= 60s per key)
    const _kpiNow = Date.now();
    this._setStoreValueThrottled('last_data_received', _kpiNow, 60000);
    this._setStoreValueThrottled(`dp_${dp}_value`, value, 60000);
    this._setStoreValueThrottled(`dp_${dp}_timestamp`, _kpiNow, 60000);

    // v5.2.14: Emit ALL events that handlers might be listening to
    // This ensures compatibility with all listener patterns
    // WHY(forum #2395): recover the ZG-204ZV map before battery listeners and generic handlers run.
    if (this.device && typeof this.device._getRadarConfig === 'function') {
      require('../protocol/Zg204zvRx').observe(this.device, dp, value);
    }
    this.emit(`dp-${dp}`, value);
    this.emit('datapoint', { dp, value, dpType: 'passive' });

    // CRITICAL: Emit dpReport which is what drivers listen for
    this.emit('dpReport', {
      device: this.device,
      dpId: dp,
      dpType: 'passive',
      value: value,
      timestamp: Date.now()
    });

    // v10.0.0: Globally trigger tuya_dp_received for ALL EF00 devices
    try {
      const app = this.safeApp;
      if (app?.universalFlowLoader?.triggerDPReceived) {
        app.universalFlowLoader.triggerDPReceived(this.device, dp, value).catch(() => {});
      } else {
        // Fallback: direct card trigger if universalFlowLoader not available
        const card = this.device?.homey?.flow?.getDeviceTriggerCard?.('tuya_dp_received');
        if (card) {
          card.trigger(this.device, { dp, value: String(value) }, { dp, value }).catch(() => {});
        }
      }
    } catch (e) {
      this._error(`[FLOW] Failed to trigger DP flow for DP${dp}:`, e.message);
    }

    // v5.2.14: Forward battery DPs to BatteryManager
    // WHY(P2715 / GH#550 HiepSVG): ceiling/MTG radar DP4=range, DP101=find_switch,
    // DP10!=SOC - never invent measure_battery=7% from detection_range.
    const batteryDPs = [4, 14, 15, 33, 35, 10, 101];
    // WHY(P3674 / GH#850): honor driver battery-forward guard (e.g. SoilDpGuards DP14 skip while DP15 live).
    if (
      batteryDPs.includes(dp)
      && !this._isPresenceRadarBatteryForbiddenDp(dp)
      && !(typeof this.device?._shouldSkipBatteryForward === 'function' && this.device._shouldSkipBatteryForward(dp, value))
    ) {
      this._forwardToBatteryManager(dp, value);
    }

    // v5.3.15: Handle DP 247 for voltage (common on USB/mains devices)
    if (dp === 247 && this.device.hasCapability?.('measure_voltage')) {
      try {
        // DP 247 is usually mV, convert to V
        const voltage = typeof value === 'number' ? value / 1000 :
          Buffer.isBuffer(value) && value.length >= 2 ? value.readUInt16BE(0) / 1000 : 0;
        if (voltage > 0 && voltage < 300) { // Sanity check
          this._log(`[TUYA] Voltage DP247: ${voltage}V`);
          commitCapabilityCatch(this.device, 'measure_voltage', parseFloat(voltage), 'tuya-dp');
        }
      } catch (e) {
        this._log('[TUYA] DP247 voltage parse error:', e.message);
      }
    }

    if (mapping) {
      const { capability, parser } = mapping;
      const parsedValue = parser ? parser(value) : value;

      this._log(`[TUYA-PASSIVE] [OK] DP${dp} -> ${capability} = ${parsedValue}`);

      // Add capability if missing
      if (!this.device.hasCapability(capability)) {
        this.device.addCapability(capability).catch(err => {
          this._log(`[TUYA-PASSIVE] Cannot add ${capability}: ${err.message}`);
        });
      }

      // P212: confirmInbound funnel (fusion + SmartCap + L14)
      commitCapabilityCatch(this.device, capability, parsedValue, 'tuya-dp').then((r) => {
        if (r?.ok !== false) {return;}
        const errMsg = r?.error || '';
        if (!errMsg.includes('Invalid type') && !errMsg.includes('Invalid Capability Value')) {
          if (errMsg) {this._error(`[TUYA-PASSIVE] Failed to set ${capability}:`, errMsg);}
          return;
        }
        this._log(`[TUYA-SMART-ADAPT] [SYNC] Attempting dynamic type coercion for ${capability}...`);
        let coercedValue = parsedValue;
        if (capability.startsWith('measure_') || capability.startsWith('meter_') || capability.startsWith('dim')) {
          coercedValue = Number(parsedValue);
          if (isNaN(coercedValue)) {return;}
        } else if (capability.startsWith('alarm_') || capability === 'onoff' || capability.endsWith('onoff')) {
          if (typeof parsedValue === 'string') {coercedValue = parsedValue === 'true' || parsedValue === '1' || parsedValue === 'ON';}
          else {coercedValue = Boolean(parsedValue);}
        } else {
          coercedValue = String(parsedValue);
        }
        this._log(`[TUYA-SMART-ADAPT] Coerced ${parsedValue} (${typeof parsedValue}) -> ${coercedValue} (${typeof coercedValue})`);
        commitCapabilityCatch(this.device, capability, coercedValue, 'tuya-dp');
      });
    } else {
      // v5.9.17: Rich unknown DP logging + v5.11.30: auto-map attempt
      if (this.device) {
        logUnknownDP(this.device, dp, value);
        autoMapUnknownDP(this.device, dp, value);
      }
    }
  }

  // WHY(P3658): dedup rapid identical (dp, transid, raw) RX frames within 500ms.
  _isDuplicateRxFrame(dp, transid, raw, windowMs = 500) {
    if (transid === undefined || transid === null) { return false; }
    const dpId = Number(dp);
    if (!Number.isInteger(dpId)) { return false; }
    if (!this._rxFrameDedup) { this._rxFrameDedup = new Map(); }
    const now = Date.now();
    const rawKey = Buffer.isBuffer(raw) ? raw.toString('hex') : String(raw);
    const prev = this._rxFrameDedup.get(dpId);
    if (prev && prev.tid === transid && prev.raw === rawKey && (now - prev.ts) < windowMs) {
      return true;
    }
    if (this._rxFrameDedup.size > 128) { this._rxFrameDedup.clear(); }
    this._rxFrameDedup.set(dpId, { tid: transid, raw: rawKey, ts: now });
    return false;
  }

  _isRecentDuplicateDP(dp, value, options = {}) {
    const dpId = Number(dp);
    if (!Number.isInteger(dpId)) {return false;}

    if (!this._dpStateDedup) {
      this._dpStateDedup = new Map();
      this._dpStateDedupCount = 0;
    }

    const now = Date.now();
    const windowMs = options.windowMs ?? (this._isButtonLikeDP(dpId) ? 750 : 500);
    const key = `${dpId}:${this._stableDPValue(value)}`;
    const lastSeen = this._dpStateDedup.get(key);
    this._dpStateDedup.set(key, now);

    this._dpStateDedupCount += 1;
    if (this._dpStateDedupCount % 100 === 0 || this._dpStateDedup.size > 500) {
      const cutoff = now - Math.max(windowMs * 10, 5000);
      for (const [cachedKey, seenAt] of this._dpStateDedup) {
        if (seenAt < cutoff) {
          this._dpStateDedup.delete(cachedKey);
        }
      }
    }

    return lastSeen !== undefined && now - lastSeen < windowMs;
  }

  _isButtonLikeDP(dp) {
    const driverId = String(this.device?.driver?.id || '').toLowerCase();
    if (!/button|remote|scene|switch_wireless/.test(driverId)) {return false;}

    const mapping = this.dpMappings?.[dp] || this.device?.dpMappings?.[dp];
    const capability = String(mapping?.capability || '');
    return dp >= 1 && dp <= 8 || capability.startsWith('button');
  }

  _stableDPValue(value) {
    if (Buffer.isBuffer(value)) {
      if (value.length === 4) {return `number:${value.readUInt32BE(0)}`;}
      if (value.length === 2) {return `number:${value.readUInt16BE(0)}`;}
      if (value.length === 1) {return `number:${value[0]}`;}
      return `buffer:${value.toString('hex')}`;
    }
    if (Array.isArray(value)) {
      return `array:${Buffer.from(value).toString('hex')}`;
    }
    if (value && typeof value === 'object') {
      try {
        return JSON.stringify(value, Object.keys(value).sort());
      } catch (err) {
        return String(value);
      }
    }
    return `${typeof value}:${String(value)}`;
  }

  /**
   * [GUARD] Smart-Adapt: Watchdog Ping (Keep-Alive)
   * Wakes up sleeping Tuya routers (like switches) that drop off the mesh
   * by reading the Basic Cluster every 4 hours.
   */
  _startWatchdogPing(zclNode) {
    if (this._watchdogTimer) {clearInterval(this._watchdogTimer);}
    // WHY(P3638 / #767): watchdog ping is for mains Tuya routers, never sleepy battery end-devices.
    if (isSleepyBattery(this.device)) {
      this._log('[TUYA-SMART-ADAPT] P3638 skip 4h watchdog ping on sleepy battery device');
      return;
    }
    
    // Check every 4 hours
    this._watchdogTimer = this.homey.setInterval(async () => {
      try {
        if (!this.device || this.device._destroyed || isSleepyBattery(this.device)) { return; }
        const lastRx = this.device.getStoreValue('last_data_received') || 0;
        const hoursSinceRx = (Date.now() - lastRx) / (1000 * 60 * 60);
        
        if (hoursSinceRx > 4) {
          this._log('[TUYA-SMART-ADAPT] [GUARD] Watchdog: Device idle for >4h. Sending keep-alive ping...');
          if (zclNode && zclNode.endpoints && zclNode.endpoints[1] && zclNode.endpoints[1].clusters.basic) {
            await zclNode.endpoints[1].clusters.basic.readAttributes(['zclVersion', 'appVersion', 'manufacturerName'])
              .catch(e => this._log('[TUYA-SMART-ADAPT] [WARN] Ping failed:', e.message));
            this._log('[TUYA-SMART-ADAPT] [OK] Ping sent.');
          }
        }
      } catch (err) {
        this._error('[TUYA-SMART-ADAPT] Watchdog error:', err.message);
      }
    }, 4 * 60 * 60 * 1000);
  }

  /**
   * v5.5.383: BUILD TIME PAYLOAD - COMPREHENSIVE time format support
   * Creates payload buffer based on the specified time format
   * Handles ALL epoch types (1970/2000) and ALL timezone/DST combinations
   *
   * @param {string} format - One of TIME_FORMATS values
   * @param {Object} options - Additional options
   * @returns {Buffer} - The time sync payload
   */
  _buildTimePayload(format, options = {}) {
    const now = new Date();
    // options.useLocalTime / options.includeDST are accepted for API compatibility (both formats always computed)
    const {
      timezoneMinutes = -now.getTimezoneOffset(), // GMT offset in minutes (GMT+1 = 60)
    } = options;

    // === CALCULATE ALL TIMESTAMPS ===
    const unixTimestampUtc = Math.floor(now.getTime() / 1000);
    const timezoneOffsetSec = timezoneMinutes * 60;

    // Unix epoch (1970) timestamps
    const unix1970Utc = unixTimestampUtc;
    const unix1970Local = unixTimestampUtc + timezoneOffsetSec;

    // Tuya/Zigbee epoch (2000) timestamps
    const tuya2000Utc = unixTimestampUtc - TUYA_EPOCH_OFFSET;
    const tuya2000Local = tuya2000Utc + timezoneOffsetSec;

    // === DATE COMPONENTS ===
    // Local time components (for devices that display what they receive)
    const localDate = new Date(now.getTime());
    // UTC time components
    const utcDate = new Date(now.getTime());

    // Weekday: Tuya uses 1=Monday to 7=Sunday, JS uses 0=Sunday to 6=Saturday
    const weekdayLocal = localDate.getDay() === 0 ? 7 : localDate.getDay();
    const weekdayUtc = utcDate.getUTCDay() === 0 ? 7 : utcDate.getUTCDay();

    // DST detection (crude but effective)
    const isDST = this._isDaylightSavingTime(now);
    const dstFlag = isDST ? 1 : 0;

    // Timezone hour and minute components
    const tzHours = Math.floor(Math.abs(timezoneMinutes) / 60) * (timezoneMinutes >= 0 ? 1 : -1);
    const tzMins = Math.abs(timezoneMinutes) % 60;

    this._log(`[TIME] [TIME] Building payload: format=${format}, TZ=GMT${timezoneMinutes >= 0 ? '+' : ''}${tzHours}:${tzMins.toString().padStart(2, '0')}, DST=${isDST}`);

    switch (format) {
    // === EPOCH 2000 FORMATS ===
    case TIME_FORMATS.ZIGBEE_2000: {
      // 4 bytes Big-Endian: seconds since 2000-01-01 UTC
      const zb2000 = Buffer.alloc(4);
      zb2000.writeUInt32BE(tuya2000Utc, 0);
      return zb2000;

    }
    case TIME_FORMATS.ZIGBEE_2000_LOCAL: {
      // 4 bytes Big-Endian: seconds since 2000-01-01 LOCAL
      const zb2000L = Buffer.alloc(4);
      zb2000L.writeUInt32BE(tuya2000Local, 0);
      return zb2000L;

    }
    case TIME_FORMATS.ZIGBEE_2000_LE: {
      // 4 bytes Little-Endian: seconds since 2000-01-01 UTC (some modules)
      const zb2000LE = Buffer.alloc(4);
      zb2000LE.writeUInt32LE(tuya2000Utc, 0);
      return zb2000LE;

      // === EPOCH 1970 FORMATS ===
    }
    case TIME_FORMATS.UNIX_1970: {
      // 4 bytes Big-Endian: seconds since 1970-01-01 UTC
      const unix1970 = Buffer.alloc(4);
      unix1970.writeUInt32BE(unix1970Utc, 0);
      return unix1970;

    }
    case TIME_FORMATS.UNIX_1970_LOCAL: {
      // 4 bytes Big-Endian: seconds since 1970-01-01 LOCAL
      const unix1970L = Buffer.alloc(4);
      unix1970L.writeUInt32BE(unix1970Local, 0);
      return unix1970L;

    }
    case TIME_FORMATS.UNIX_1970_LE: {
      // 4 bytes Little-Endian: seconds since 1970-01-01 UTC
      const unix1970LE = Buffer.alloc(4);
      unix1970LE.writeUInt32LE(unix1970Utc, 0);
      return unix1970LE;

    }
    case TIME_FORMATS.UNIX_1970_MS: {
      // 8 bytes Big-Endian: MILLIseconds since 1970-01-01 UTC (data logging)
      const unixMs = Buffer.alloc(8);
      const msTimestamp = BigInt(now.getTime());
      unixMs.writeBigUInt64BE(msTimestamp, 0);
      return unixMs;

      // === 8-BYTE TIMESTAMP FORMATS ===
    }
    case TIME_FORMATS.TUYA_TIMESTAMP_8: {
      // 8 bytes: [Local:4BE][UTC:4BE] - Epoch 2000 for LCD climate sensors
      const ts8_2000 = Buffer.alloc(8);
      ts8_2000.writeUInt32BE(tuya2000Local, 0);  // Local time FIRST
      ts8_2000.writeUInt32BE(tuya2000Utc, 4);    // UTC time SECOND
      return ts8_2000;

    }
    case TIME_FORMATS.TUYA_TIMESTAMP_8_UNIX: {
      // 8 bytes: [Local:4BE][UTC:4BE] - Epoch 1970
      const ts8_1970 = Buffer.alloc(8);
      ts8_1970.writeUInt32BE(unix1970Local, 0);  // Local time FIRST
      ts8_1970.writeUInt32BE(unix1970Utc, 4);    // UTC time SECOND
      return ts8_1970;

      // === DATE-STRING FORMATS ===
    }
    case TIME_FORMATS.TUYA_STANDARD:
      // 7 bytes: [YY, MM, DD, HH, MM, SS, Weekday] - LOCAL time
      return Buffer.from([
        localDate.getFullYear() - 2000,
        localDate.getMonth() + 1,
        localDate.getDate(),
        localDate.getHours(),
        localDate.getMinutes(),
        localDate.getSeconds(),
        weekdayLocal
      ]);

    case TIME_FORMATS.TUYA_UTC_STRING:
      // 7 bytes: [YY, MM, DD, HH, MM, SS, Weekday] - UTC time
      return Buffer.from([
        utcDate.getUTCFullYear() - 2000,
        utcDate.getUTCMonth() + 1,
        utcDate.getUTCDate(),
        utcDate.getUTCHours(),
        utcDate.getUTCMinutes(),
        utcDate.getUTCSeconds(),
        weekdayUtc
      ]);

    case TIME_FORMATS.TUYA_MCU:
      // 9 bytes: [Type=0x00, Len=0x07, YY, MM, DD, HH, MM, SS, Weekday]
      return Buffer.from([
        0x00,  // Type
        0x07,  // Length of following data (7 bytes)
        localDate.getFullYear() - 2000,
        localDate.getMonth() + 1,
        localDate.getDate(),
        localDate.getHours(),
        localDate.getMinutes(),
        localDate.getSeconds(),
        weekdayLocal
      ]);

    // WHY(P2360): MCU UART v3.3+ sequence-echo - 10 bytes, not TUYA_MCU 9-byte
    case TIME_FORMATS.TUYA_SEQ_10: {
      const seq = Number(options.sequenceNumber) || 0;
      const buf = Buffer.alloc(10);
      buf.writeUInt16BE(seq & 0xFFFF, 0);
      buf.writeUInt32BE(unix1970Utc, 2);
      buf.writeUInt32BE(unix1970Local, 6);
      return buf;
    }

    case TIME_FORMATS.TUYA_SEQ_10_E2K: {
      const seqE2k = Number(options.sequenceNumber) || 0;
      const bufE2k = Buffer.alloc(10);
      bufE2k.writeUInt16BE(seqE2k & 0xFFFF, 0);
      bufE2k.writeUInt32BE(Math.max(0, tuya2000Utc), 2);
      bufE2k.writeUInt32BE(Math.max(0, tuya2000Local), 6);
      return bufE2k;
    }

    case TIME_FORMATS.TUYA_EXTENDED_TZ: {
      // 9 bytes: [YY, MM, DD, HH, MM, SS, Weekday, TZ_MSB, TZ_LSB]
      const extTz = Buffer.alloc(9);
      extTz.writeUInt8(localDate.getFullYear() - 2000, 0);
      extTz.writeUInt8(localDate.getMonth() + 1, 1);
      extTz.writeUInt8(localDate.getDate(), 2);
      extTz.writeUInt8(localDate.getHours(), 3);
      extTz.writeUInt8(localDate.getMinutes(), 4);
      extTz.writeUInt8(localDate.getSeconds(), 5);
      extTz.writeUInt8(weekdayLocal, 6);
      extTz.writeInt16BE(timezoneMinutes, 7); // Signed 16-bit timezone minutes
      return extTz;

    }
    case TIME_FORMATS.TUYA_FULL_TZ:
      // 10 bytes: [YY, MM, DD, HH, MM, SS, Weekday, TZ_hour, TZ_min, DST]
      // Full timezone info with DST flag
      return Buffer.from([
        localDate.getFullYear() - 2000,
        localDate.getMonth() + 1,
        localDate.getDate(),
        localDate.getHours(),
        localDate.getMinutes(),
        localDate.getSeconds(),
        weekdayLocal,
        tzHours & 0xFF,  // Timezone hours (signed byte)
        tzMins,          // Timezone minutes
        dstFlag          // DST active flag
      ]);

    case TIME_FORMATS.TUYA_GATEWAY: {
      // 12 bytes: Gateway format with full year [YYYY_MSB, YYYY_LSB, MM, DD, HH, MM, SS, Weekday, TZ_hour, TZ_min, DST, 0x00]
      const gwBuf = Buffer.alloc(12);
      gwBuf.writeUInt16BE(localDate.getFullYear(), 0);  // Full year
      gwBuf.writeUInt8(localDate.getMonth() + 1, 2);
      gwBuf.writeUInt8(localDate.getDate(), 3);
      gwBuf.writeUInt8(localDate.getHours(), 4);
      gwBuf.writeUInt8(localDate.getMinutes(), 5);
      gwBuf.writeUInt8(localDate.getSeconds(), 6);
      gwBuf.writeUInt8(weekdayLocal, 7);
      gwBuf.writeInt8(tzHours, 8);
      gwBuf.writeUInt8(tzMins, 9);
      gwBuf.writeUInt8(dstFlag, 10);
      gwBuf.writeUInt8(0x00, 11);  // Reserved
      return gwBuf;

    }
    default: {
      // Default: TUYA_TIMESTAMP_8 (most common for LCD devices)
      const defaultTs = Buffer.alloc(8);
      defaultTs.writeUInt32BE(tuya2000Local, 0);
      defaultTs.writeUInt32BE(tuya2000Utc, 4);
      return defaultTs;
    }
    }
  }

  /**
   * v5.5.383: Detect if currently in Daylight Saving Time
   * @param {Date} date - Date to check
   * @returns {boolean} - True if DST is active
   */
  _isDaylightSavingTime(date) {
    const jan = new Date(date.getFullYear(), 0, 1);
    const jul = new Date(date.getFullYear(), 6, 1);
    const stdOffset = Math.max(jan.getTimezoneOffset(), jul.getTimezoneOffset());
    return date.getTimezoneOffset() < stdOffset;
  }

  /**
   * v5.5.383: Get timezone string from minutes offset
   * @param {number} minutes - Timezone offset in minutes
   * @returns {string} - Timezone string like "GMT+1" or "GMT-5"
   */
  _getTimezoneString(minutes) {
    const hours = Math.floor(Math.abs(minutes) / 60);
    const mins = Math.abs(minutes) % 60;
    const sign = minutes >= 0 ? '+' : '-';
    if (mins === 0) {
      return `GMT${sign}${hours}`;
    }
    return `GMT${sign}${hours}:${mins.toString().padStart(2, '0')}`;
  }

  /**
   * v10.3.0: AUTO-DETECT TIME FORMAT based on device type
   * Uses TuyaTimeSyncFormats.guessFormat() for comprehensive heuristic analysis
   * Falls back to legacy detection if guessFormat unavailable
   * Caches successful format for future syncs
   *
   * @returns {string} - The recommended TIME_FORMATS value
   */
  _detectTimeFormat() {
    const manufacturer = this.device.getData()?.manufacturerName || '';
    const model = this.device.getData()?.productId || '';
    const driverClass = this.device.driver?.manifest?.class || '';
    const modelId = this.device.getSetting?.('zb_model_id') || '';

    // v10.3.0: Check if we have a cached successful format
    const cachedFormat = this.device.getStoreValue?.('time_sync_format');
    if (cachedFormat && cachedFormat !== 'auto') {
      this._log(`[TIME] Using cached format: ${cachedFormat}`);
      return cachedFormat;
    }

    // v10.3.0: Use TuyaTimeSyncFormats.guessFormat() for comprehensive analysis
    try {
      // Build endpoint info for cluster analysis
      const endpoints = {};
      const node = this.device.zclNode || this.device.node || this.device._zclNode;
      if (node?.endpoints) {
        for (const [epId, ep] of Object.entries(node.endpoints)) {
          endpoints[epId] = {
            inClusters: ep?.inClusters || [],
            outClusters: ep?.outClusters || [],
          };
        }
      }

      const guess = TuyaTimeSyncFormats.guessFormat({
        manufacturerName: manufacturer,
        productId: model,
        driverClass,
        endpoints,
        modelId,
      });

      this._log(`[TIME] Format guess: ${guess.primary} (confidence: ${guess.confidence}%)`);
      this._log(`[TIME] Candidates: ${guess.candidates.slice(0, 3).map(c => `${c.format}(${c.confidence}%)`).join(', ')}`);

      // Map TuyaTimeSyncFormats format names to TIME_FORMATS constants
      const mappedFormat = this._mapFormatName(guess.primary);
      this._log(`[TIME] Mapped format: ${mappedFormat}`);

      // v10.3.0: Cache the guessed format for future use
      this._cacheFormat(mappedFormat);

      return mappedFormat;
    } catch (err) {
      this._log(`[TIME] guessFormat failed, using legacy detection: ${err.message}`);
    }

    // Legacy detection fallback
    return this._detectTimeFormatLegacy();
  }

  /**
   * v10.3.0: Map TuyaTimeSyncFormats format names to TIME_FORMATS constants
   * @param {string} formatName - Format name from TuyaTimeSyncFormats
   * @returns {string} - TIME_FORMATS constant
   */
  _mapFormatName(formatName) {
    // Mapping table between TuyaTimeSyncFormats and local TIME_FORMATS
    const mapping = {
      'zigbee_2000': TIME_FORMATS.ZIGBEE_2000,
      'zigbee_2000_local': TIME_FORMATS.ZIGBEE_2000_LOCAL,
      'zigbee_2000_le': TIME_FORMATS.ZIGBEE_2000_LE,
      'unix_1970': TIME_FORMATS.UNIX_1970,
      'unix_1970_local': TIME_FORMATS.UNIX_1970_LOCAL,
      'unix_1970_le': TIME_FORMATS.UNIX_1970_LE,
      'unix_1970_ms': TIME_FORMATS.UNIX_1970_MS,
      'tuya_dual_2000': TIME_FORMATS.TUYA_TIMESTAMP_8,
      'tuya_dual_1970': TIME_FORMATS.TUYA_TIMESTAMP_8_UNIX,
      'z2m_dual_1970': TIME_FORMATS.TUYA_TIMESTAMP_8_UNIX,
      'z2m_dual_2000': TIME_FORMATS.TUYA_TIMESTAMP_8,
      'tuya_mcu': TIME_FORMATS.TUYA_MCU,
      'tuya_mcu_hdr_10': TIME_FORMATS.TUYA_MCU,
      'tuya_mcu_hdr_8': TIME_FORMATS.TUYA_MCU,
      // WHY(P2360): MCU v3.3+ needs 10-byte seq echo - never collapse to 9-byte TUYA_MCU
      'tuya_seq_10': TIME_FORMATS.TUYA_SEQ_10,
      'tuya_seq_10_e2k': TIME_FORMATS.TUYA_SEQ_10_E2K,
      'zcl_5': TIME_FORMATS.ZIGBEE_2000,
      'tuya_standard': TIME_FORMATS.TUYA_STANDARD,
      'tuya_utc': TIME_FORMATS.TUYA_UTC_STRING,
      'tuya_ext_tz': TIME_FORMATS.TUYA_EXTENDED_TZ,
      'tuya_full_tz': TIME_FORMATS.TUYA_FULL_TZ,
      'tuya_gateway': TIME_FORMATS.TUYA_GATEWAY,
    };

    return mapping[formatName] || TIME_FORMATS.TUYA_STANDARD;
  }

  /**
   * v10.3.0: Cache successful format for future syncs
   * @param {string} format - The format that worked
   */
  _cacheFormat(format) {
    try {
      if (typeof this.device.setStoreValue === 'function') {
        this.device.setStoreValue('time_sync_format', format);
        this._log(`[TIME] Cached format: ${format}`);
      }
    } catch (err) {
      this._log(`[TIME] Failed to cache format: ${err.message}`);
    }
  }

  /**
   * v10.3.0: Legacy detection fallback (original logic)
   * @returns {string} - The recommended TIME_FORMATS value
   */
  _detectTimeFormatLegacy() {
    const manufacturer = this.device.getData()?.manufacturerName || '';
    const model = this.device.getData()?.productId || '';
    const driverClass = this.device.driver?.manifest?.class || '';
    const combined = `${manufacturer}_${model}`.toLowerCase();

    // === LCD CLIMATE SENSORS (TZE200/TZE284 with display) ===
    // These need TUYA_TIMESTAMP_8 (8-byte dual timestamp, epoch 2000)
    if (combined.includes('_tze284_') || combined.includes('_tze200_')) {
      if (combined.includes('temp') || combined.includes('climate') ||
        combined.includes('humid') || combined.includes('th') ||
        combined.includes('lcd') || combined.includes('display')) {
        return TIME_FORMATS.TUYA_TIMESTAMP_8;
      }
    }

    // === THERMOSTATS & TRVs (MCU-based) ===
    // These typically need TUYA_MCU format (9-byte with header)
    if (combined.includes('thermostat') || combined.includes('trv') ||
      combined.includes('radiator') || combined.includes('valve') ||
      combined.includes('heating') || driverClass === 'thermostat') {
      return TIME_FORMATS.TUYA_MCU;
    }

    // === GATEWAY/HUB DEVICES ===
    // Use extended 12-byte format with full year
    if (combined.includes('gateway') || combined.includes('hub') ||
      combined.includes('bridge') || combined.includes('coordinator')) {
      return TIME_FORMATS.TUYA_GATEWAY;
    }

    // === SOIL/PLANT SENSORS (often need Unix epoch) ===
    if (combined.includes('soil') || combined.includes('plant') ||
      combined.includes('moisture')) {
      return TIME_FORMATS.UNIX_1970;
    }

    // === STANDARD ZIGBEE (non-Tuya manufacturers) ===
    // Use Zigbee 2000 epoch (ZCL standard)
    if (!manufacturer.toUpperCase().startsWith('_T')) {
      return TIME_FORMATS.ZIGBEE_2000;
    }

    // === TZE204 SERIES (often need extended timezone) ===
    if (combined.includes('_tze204_')) {
      return TIME_FORMATS.TUYA_EXTENDED_TZ;
    }

    // === PRESENCE/RADAR SENSORS ===
    if (combined.includes('presence') || combined.includes('radar') ||
      combined.includes('mmwave') || combined.includes('pir')) {
      return TIME_FORMATS.TUYA_STANDARD;
    }

    // === PLUGS/SWITCHES WITH SCHEDULES ===
    // These often need full timezone info for scheduling
    if (combined.includes('schedule') || combined.includes('timer') ||
      driverClass === 'socket' || driverClass === 'light') {
      return TIME_FORMATS.TUYA_FULL_TZ;
    }

    // === DEFAULT: TUYA_STANDARD (most common) ===
    return TIME_FORMATS.TUYA_STANDARD;
  }

  /**
   * v10.3.0: Get list of formats to try for a device type
   * Uses TuyaTimeSyncFormats.getFallbackChain() for comprehensive fallback logic
   * Used for fallback when primary format fails
   * @returns {string[]} - Array of TIME_FORMATS to try in order
   */
  _getTimeFormatFallbacks() {
    const primary = this._detectTimeFormat();
    const fallbacks = [primary];

    // v10.3.0: Use TuyaTimeSyncFormats.getFallbackChain() for smarter fallbacks
    try {
      const manufacturer = this.device.getData()?.manufacturerName || '';
      const model = this.device.getData()?.productId || '';
      const driverClass = this.device.driver?.manifest?.class || '';
      const modelId = this.device.getSetting?.('zb_model_id') || '';

      // Map local TIME_FORMATS back to TuyaTimeSyncFormats format names
      const reverseMapping = {
        [TIME_FORMATS.ZIGBEE_2000]: 'zigbee_2000',
        [TIME_FORMATS.ZIGBEE_2000_LOCAL]: 'zigbee_2000_local',
        [TIME_FORMATS.ZIGBEE_2000_LE]: 'zigbee_2000_le',
        [TIME_FORMATS.UNIX_1970]: 'unix_1970',
        [TIME_FORMATS.UNIX_1970_LOCAL]: 'unix_1970_local',
        [TIME_FORMATS.UNIX_1970_LE]: 'unix_1970_le',
        [TIME_FORMATS.UNIX_1970_MS]: 'unix_1970_ms',
        [TIME_FORMATS.TUYA_TIMESTAMP_8]: 'tuya_dual_2000',
        [TIME_FORMATS.TUYA_TIMESTAMP_8_UNIX]: 'tuya_dual_1970',
        [TIME_FORMATS.TUYA_MCU]: 'tuya_mcu',
        [TIME_FORMATS.TUYA_EXTENDED_TZ]: 'tuya_ext_tz',
        [TIME_FORMATS.TUYA_FULL_TZ]: 'tuya_full_tz',
        [TIME_FORMATS.TUYA_GATEWAY]: 'tuya_gateway',
        [TIME_FORMATS.TUYA_STANDARD]: 'tuya_standard',
        [TIME_FORMATS.TUYA_UTC_STRING]: 'tuya_utc',
      };

      const primaryFormatName = reverseMapping[primary] || 'tuya_standard';

      const chain = TuyaTimeSyncFormats.getFallbackChain(primaryFormatName, {
        manufacturerName: manufacturer,
        productId: model,
        driverClass,
        modelId,
      });

      // Map chain formats back to local TIME_FORMATS
      for (const item of chain) {
        const mappedFormat = this._mapFormatName(item.format);
        if (!fallbacks.includes(mappedFormat)) {
          fallbacks.push(mappedFormat);
        }
      }

      this._log(`[TIME] Fallback chain: ${fallbacks.join(' -> ')}`);
      return fallbacks;
    } catch (err) {
      this._log(`[TIME] getFallbackChain failed, using legacy fallbacks: ${err.message}`);
    }

    // Legacy fallback logic
    return this._getTimeFormatFallbacksLegacy(primary, fallbacks);
  }

  /**
   * v10.3.0: Legacy fallback logic (original implementation)
   * @param {string} primary - Primary format
   * @param {string[]} fallbacks - Initial fallbacks array
   * @returns {string[]} - Updated fallbacks array
   */
  _getTimeFormatFallbacksLegacy(primary, fallbacks) {
    // Add fallback formats based on primary
    switch (primary) {
    case TIME_FORMATS.TUYA_TIMESTAMP_8:
      fallbacks.push(TIME_FORMATS.TUYA_TIMESTAMP_8_UNIX);
      fallbacks.push(TIME_FORMATS.TUYA_STANDARD);
      break;
    case TIME_FORMATS.TUYA_MCU:
      fallbacks.push(TIME_FORMATS.TUYA_STANDARD);
      fallbacks.push(TIME_FORMATS.TUYA_EXTENDED_TZ);
      break;
    case TIME_FORMATS.ZIGBEE_2000:
      fallbacks.push(TIME_FORMATS.ZIGBEE_2000_LOCAL);
      fallbacks.push(TIME_FORMATS.UNIX_1970);
      break;
    case TIME_FORMATS.UNIX_1970:
      fallbacks.push(TIME_FORMATS.UNIX_1970_LOCAL);
      fallbacks.push(TIME_FORMATS.ZIGBEE_2000);
      break;
    default:
      fallbacks.push(TIME_FORMATS.TUYA_TIMESTAMP_8);
      fallbacks.push(TIME_FORMATS.ZIGBEE_2000);
    }

    return fallbacks;
  }

  /**
   * v5.5.384: INTERCEPT TIME REQUESTS - Auto-respond to device time sync requests
   * Devices request time via:
   * - Cluster 0x000A (Time Cluster) read attribute
   * - Cluster 0xEF00 command 0x24 (Tuya time request)
   * - Empty DP report on DP 0x67 or similar
   *
   * @param {Object} zclNode - The ZCL node
   * @param {Object} options - Options for time request handling
   */
  setupTimeRequestListener(zclNode, options = {}) {
    if (!zclNode) {return;}

    const {
      autoRespond = true,         // Automatically respond to time requests
      timeFormat = TIME_FORMATS.AUTO,
      logPrefix = '[TIME-LISTEN]'
    } = options;

    try {
      // Find Tuya cluster on endpoint 1
      const endpoint = zclNode.endpoints?.[1];
      if (!endpoint) {return;}

      const tuyaCluster = endpoint.clusters?.tuya
        || endpoint.clusters?.manuSpecificTuya
        || endpoint.clusters?.[0xEF00]
        || endpoint.clusters?.[61184];

      if (tuyaCluster && typeof tuyaCluster.on === 'function') {
        // Listen for Tuya time request (cmd 0x24)
        this._p3643BindListener('timesync:ef00:response', tuyaCluster, 'response', (status, transId, dp, dataType, data) => {
          if (!this._p3643IsDeviceAlive()) { return; }
          // Check if this is a time request (empty data or specific DP)
          if (dp === TIME_SYNC_COMMANDS.CMD_TIME_REQUEST ||
            dp === TIME_SYNC_COMMANDS.DP_TIME_SYNC) {
            this._log(`${logPrefix} [IN] Time request detected: DP=${dp}, transId=${transId}`);
            if (autoRespond) {
              Promise.resolve(this.sendTimeSync(zclNode, { timeFormat, forceSync: true })).catch(() => {});
            }
            this.emit('timeRequest', { dp, transId, dataType, data });
          }
        });

        // Listen for dataReport events (some devices use this)
        this._p3643BindListener('timesync:ef00:dataReport', tuyaCluster, 'dataReport', (data) => {
          if (!this._p3643IsDeviceAlive()) { return; }
          if (data && (data.dp === TIME_SYNC_COMMANDS.DP_TIME_SYNC ||
            data.commandId === TIME_SYNC_COMMANDS.CMD_TIME_REQUEST)) {
            this._log(`${logPrefix} [IN] Time dataReport request detected`);
            if (autoRespond) {
              Promise.resolve(this.sendTimeSync(zclNode, { timeFormat, forceSync: true })).catch(() => {});
            }
            this.emit('timeRequest', data);
          }
        });

        this._log(`${logPrefix} [OK] Time request listener active on cluster 0xEF00`);
      }

      // Also check for standard Zigbee Time Cluster (0x000A)
      const timeCluster = endpoint.clusters?.time || endpoint.clusters?.[0x000A];
      if (timeCluster && typeof timeCluster.on === 'function') {
        this._p3643BindListener('timesync:zcl:read', timeCluster, 'read', (attributes) => {
          if (!this._p3643IsDeviceAlive()) { return; }
          this._log(`${logPrefix} [IN] ZCL Time Cluster read request: ${boundedJson(attributes)}`);
          if (autoRespond) {
            Promise.resolve(this.sendTimeSync(zclNode, {
              timeFormat: TIME_FORMATS.ZIGBEE_2000,
              forceSync: true
            })).catch(() => {});
          }
          this.emit('timeRequest', { cluster: 'time', attributes });
        });
        this._log(`${logPrefix} [OK] Time request listener active on cluster 0x000A`);
      }

    } catch (err) {
      this._log(`${logPrefix} [WARN] Failed to setup time listener: ${err.message}`);
    }
  }

  /**
   * v5.5.384: Check if a message is a time sync request
   * @param {number} dp - Datapoint ID
   * @param {number} commandId - Command ID
   * @param {Buffer} data - Data payload
   * @returns {boolean} - True if this is a time request
   */
  isTimeRequest(dp, commandId, data) {
    // Time request indicators:
    // 1. Command 0x24 (Tuya time sync command)
    // 2. DP 0x67 (103) with empty or minimal data
    // 3. DP 0x18 (24) time request
    if (commandId === TIME_SYNC_COMMANDS.CMD_TIME_REQUEST) {return true;}
    if (dp === TIME_SYNC_COMMANDS.DP_TIME_SYNC) {return true;}
    if (dp === 0x18 && (!data || data.length === 0)) {return true;}
    return false;
  }

  /**
   * v5.5.384: COMPREHENSIVE TIME SYNC - Universal time synchronization
   * Reference: https://github.com/Koenkk/zigbee2mqtt/issues/30054
   *
   * SUPPORTS ALL TIME FORMATS:
   * - ZIGBEE_2000/LOCAL/LE: Standard Zigbee (4 bytes, seconds since 2000)
   * - UNIX_1970/LOCAL/LE/MS: Unix epoch (4-8 bytes, seconds/ms since 1970)
   * - TUYA_STANDARD/UTC_STRING: 7 bytes [YY, MM, DD, HH, MM, SS, Weekday]
   * - TUYA_MCU: 9 bytes with header [Type, Len, YY, MM, DD, HH, MM, SS, Weekday]
   * - TUYA_EXTENDED_TZ: 9 bytes with timezone
   * - TUYA_FULL_TZ: 10 bytes with DST flag
   * - TUYA_TIMESTAMP_8: 8 bytes [Local:4BE][UTC:4BE] for LCD climate sensors
   * - TUYA_GATEWAY: 12 bytes full gateway format
   */
  async sendTimeSync(zclNode, options = {}) {
    // #110 / Z2M #13004: per-device opt-out (setting tuya_time_sync off).
    if (!require('./TimeSyncPolicy').timeSyncAllowed(this.device)) { return { skipped: 'time_sync_disabled' }; }
    if (!zclNode) {return false;}

    // WHY(P2475): never attempt mcuSyncTime / DP24 before EF00 initialize
    try {
      this.zclNode = this.zclNode || zclNode;
      await this._ensureEf00ReadyForTx();
    } catch (_e) { /* soft */ }

    // v10.3.0: Enhanced parameters with time format support and fallback chain
    const {
      timeFormat = TIME_FORMATS.AUTO, // Time format to use (auto-detect if not specified)
      useLocalTime = true,         // Use local time for "dumb" devices
      timezoneMinutes = null,      // Override timezone (null = auto from system)
      sendTimeValidDP = false,     // Send DP 0x65/0x66/0x6A to enable LCD display
      logPrefix = '[TUYA]',        // Custom log prefix
      useFallbackChain = true,     // v10.3.0: Enable fallback chain on failure
      maxAttempts = 3,             // v10.3.0: Maximum format attempts
    } = options;

    // v5.5.206: Multi-endpoint discovery for LCD climate sensors
    const targetEndpoint = options.endpointId || this._findTimeEndpoint(zclNode);
    const endpoint = zclNode.endpoints?.[targetEndpoint];
    const tuyaCluster = endpoint?.clusters?.tuyaManufacturer
      || endpoint?.clusters?.tuyaSpecific
      || endpoint?.clusters?.manuSpecificTuya
      || endpoint?.clusters?.[0xEF00];
    if (!tuyaCluster) {return false;}

    try {
      const now = new Date();

      // v10.3.0: Determine time format (auto-detect or use specified)
      let actualFormat = timeFormat === TIME_FORMATS.AUTO
        ? this._detectTimeFormat()
        : timeFormat;

      // v10.3.0: Get fallback chain for format guessing
      const fallbackChain = useFallbackChain ? this._getTimeFormatFallbacks() : [actualFormat];
      actualFormat = fallbackChain[0];

      // v5.5.382: Calculate timezone
      let actualTzMinutes = timezoneMinutes;
      if (actualTzMinutes === null || actualTzMinutes === undefined) {
        const userTz = this.device?.getSetting?.('time_sync_timezone');
        if (userTz && userTz !== 'auto') {
          actualTzMinutes = TuyaTimeSyncFormats._getTimezoneMinutes(userTz);
        } else if (this.device?.homey?.clock && typeof this.device.homey.clock.getTimezone === 'function') {
          try {
            const hTz = this.device.homey.clock.getTimezone();
            if (hTz) {
              actualTzMinutes = TuyaTimeSyncFormats._getTimezoneMinutes(hTz);
            }
          } catch (_e) { /* timezone probe optional */ }
        }
        if (actualTzMinutes === null || actualTzMinutes === undefined || !Number.isFinite(actualTzMinutes)) {
          actualTzMinutes = -now.getTimezoneOffset(); // JS getTimezoneOffset is inverted
        }
      }

      // v10.3.0: Helper to build payload for a given format
      const buildPayloadForFormat = (format) => {
        return this._buildTimePayload(format, {
          useLocalTime,
          timezoneMinutes: actualTzMinutes
        });
      };

      // v10.3.0: Helper to send payload with fallback chain
      const sendWithFallback = async () => {
        for (let attempt = 0; attempt < Math.min(maxAttempts, fallbackChain.length); attempt++) {
          const format = fallbackChain[attempt];
          const payload = buildPayloadForFormat(format);
          const datatype = format === TIME_FORMATS.TUYA_TIMESTAMP_8 ? 0x0C : 0x00;

          this._log(`${logPrefix} Time sync attempt ${attempt + 1}: format=${format}`);
          this._log(`${logPrefix} Payload: ${payload.toString('hex')} (${payload.length} bytes)`);
          this._log(`${logPrefix} Timezone: GMT${actualTzMinutes >= 0 ? '+' : ''}${actualTzMinutes / 60}`);

          try {
            // Build Tuya frame with proper header
            const dp = 0x24; // Time sync DP
            const seq = Math.floor(Math.random() * 0xFFFF);

            const frame = Buffer.alloc(4 + payload.length);
            frame.writeUInt8(dp, 0);
            frame.writeUInt8(datatype, 1);
            frame.writeUInt16BE(payload.length, 2);
            payload.copy(frame, 4);

            this._log(`${logPrefix} Sending time sync attempt ${attempt + 1} on EP${targetEndpoint}:`, frame.toString('hex'));

            // Try all available send methods
            let sent = false;

            // WHY(P2467/P2475 / #533 Moes ZTS): Z2M forceTimeUpdates uses mcuSyncTime
            // with epoch matching the guessed format (1970 vs 2000 dual).
            if (!sent && typeof tuyaCluster.command === 'function') {
              try {
                const useEpoch2000 = /2000|tuya_timestamp|zigbee_2000/i.test(String(format || ''));
                const unixUtc = Math.floor(Date.now() / 1000);
                const unixLocal = unixUtc + (actualTzMinutes * 60);
                const EPOCH_2000 = 946684800;
                const utc = useEpoch2000 ? Math.max(0, unixUtc - EPOCH_2000) : unixUtc;
                const local = useEpoch2000 ? Math.max(0, unixLocal - EPOCH_2000) : unixLocal;
                await tuyaCluster.command('mcuSyncTime', { seq: 8, utc, local });
                this._log(`${logPrefix} Time sync attempt ${attempt + 1} sent via mcuSyncTime (${useEpoch2000 ? 'epoch2000' : 'epoch1970'})`);
                sent = true;
              } catch (cmdErr) {
                this._log(`${logPrefix} mcuSyncTime failed: ${cmdErr.message}`);
              }
            }

            // Method 1: setData (SDK3 standard)
            if (!sent && typeof tuyaCluster.setData === 'function') {
              await tuyaCluster.setData({
                status: 0,
                transid: seq & 0xFF,
                dp: dp,
                datatype: datatype,
                length_hi: 0,
                length_lo: payload.length,
                data: payload
              });
              this._log(`${logPrefix} Time sync attempt ${attempt + 1} sent via setData`);
              sent = true;
            }

            // Method 2: command('setData') pattern
            if (!sent && typeof tuyaCluster.command === 'function') {
              await tuyaCluster.command('setData', {
                status: 0,
                transid: seq & 0xFF,
                dp: dp,
                datatype: datatype,
                length_hi: 0,
                length_lo: payload.length,
                data: payload
              });
              this._log(`${logPrefix} Time sync attempt ${attempt + 1} sent via command(setData)`);
              sent = true;
            }

            // Method 3: commandMcuSyncTime (legacy name)
            if (!sent && typeof tuyaCluster.command === 'function') {
              try {
                await tuyaCluster.command('commandMcuSyncTime', { payload: payload });
                this._log(`${logPrefix} Time sync attempt ${attempt + 1} sent via commandMcuSyncTime`);
                sent = true;
              } catch (cmdErr) {
                this._log(`${logPrefix} commandMcuSyncTime failed: ${cmdErr.message}`);
              }
            }

            // Method 4: Raw sendFrame fallback
            if (!sent && typeof endpoint.sendFrame === 'function') {
              await endpoint.sendFrame(0xEF00, 0x11, 0x24, payload);
              this._log(`${logPrefix} Time sync attempt ${attempt + 1} sent via raw sendFrame (0x24)`);
              sent = true;
            }

            if (sent) {
              // v10.3.0: Cache successful format for future syncs
              this._cacheFormat(format);
              this._log(`${logPrefix} Time sync successful with format: ${format}`);
              return true;
            }
          } catch (err) {
            this._log(`${logPrefix} Time sync attempt ${attempt + 1} failed: ${err.message}`);

            // v10.3.0: Log the failure for debugging
            if (attempt < maxAttempts - 1) {
              this._log(`${logPrefix} Trying next format in fallback chain...`);
            }
          }
        }

        this._log(`${logPrefix} All ${maxAttempts} time sync attempts failed`);
        return false;
      };

      // v10.3.0: Enhanced frame building with comprehensive format support

      // v10.3.0: Execute time sync with fallback chain
      const result = await sendWithFallback();

      if (result) {
        // WHY(P2472b / Z2M #29627): ZT08 hodyryli needs DP17=false ~500ms after mcuSyncTime
        // or MCU silently ignores the clock. Same path as GlobalTimeSyncEngine.
        this._scheduleDp17CommitAfterTimeSync(zclNode, logPrefix).catch(() => {});

        // v5.5.206: Double sync for stubborn LCD climate sensors
        // Many _TZE284_ devices need 2 syncs: first initializes, second validates
        if (options.doubleSync !== false) {
          this._doubleSyncTimer = this._setTimeout(async () => {
            if (!this.device || this.device._destroyed) {return;}
            this._log(`${logPrefix} Sending second time sync for LCD climate sensor`);
            await sendWithFallback();
            this._scheduleDp17CommitAfterTimeSync(zclNode, logPrefix).catch(() => {});

            // v5.5.207: Send time_valid DP after second sync (if requested)
            if (sendTimeValidDP) {
              this._timeValidTimer = this._setTimeout(() => {
                if (!this.device || this.device._destroyed) {return;}
                this._log(`${logPrefix} Sending time_valid DPs to enable LCD display`);
                this._sendTimeValidDP(zclNode, targetEndpoint);
              }, 100);
            }
          }, 200);
        }
      }

      return result;
    } catch (err) {
      this._log(`${logPrefix} Time sync error: ${err.message}`);
      return false;
    }
  }

  /**
   * WHY(P2472b / Z2M #29627): After successful mcuSyncTime, ZT08-class firmwares need
   * DP17=false ~500ms later or the clock stays at 00:xx. Lookup via MCUFormatDatabase.
   */
  async _scheduleDp17CommitAfterTimeSync(zclNode, logPrefix = '[TUYA]') {
    try {
      const MCUFormatDatabase = require('./MCUFormatDatabase');
      const mfr = this.device?.getSetting?.('zb_manufacturer_name')
        || this.device?.getData?.()?.manufacturerName
        || this.device?.getStoreValue?.('manufacturerName')
        || '';
      const bug = MCUFormatDatabase.getFirmwareBug?.(mfr);
      if (!bug?.fix || bug.fix.type !== 'DP17_COMMIT') {return false;}

      const delayMs = Number(bug.fix.delay_ms) || 500;
      const dp = Number(bug.fix.dp) || 17;
      const value = bug.fix.value === true;

      // WHY(P2472b CI): delay via device-safe timer only (mirror-ci-grep bans bare setTimeout)
      await new Promise((resolve) => {
        try {
          const { safeSetTimeout } = require('../utils/safe-timers');
          if (this.device) {
            safeSetTimeout(this.device, resolve, delayMs);
            return;
          }
        } catch (_e) { /* fall through */ }
        if (typeof this._setTimeout === 'function') {
          this._setTimeout(resolve, delayMs);
          return;
        }
        resolve();
      });

      if (!this.device || this.device._destroyed) {return false;}

      if (typeof this.sendDP === 'function') {
        await this.sendDP(dp, value, 'bool');
      } else if (typeof this.writeDataPointBool === 'function') {
        await this.writeDataPointBool(dp, value);
      } else {
        return false;
      }
      this._log(`${logPrefix} P2472b DP${dp}=${value} commit after time sync (${bug.bug || 'DP17'})`);
      return true;
    } catch (err) {
      this._log(`${logPrefix} P2472b DP17 commit soft-fail: ${err?.message || err}`);
      return false;
    }
  }

  /**
   * v5.5.206: Find the correct endpoint for time sync (LCD climate sensors may use EP3)
   */
  _findTimeEndpoint(zclNode) {
    if (!zclNode?.endpoints) {return 1;}

    // Log all endpoints for debugging
    Object.keys(zclNode.endpoints).forEach(epId => {
      const endpoint = zclNode.endpoints[epId];
      if (endpoint?.clusters) {
        { const _s = require('../utils/dp-log-sampler'); if (_s.shouldLogSampled(this, 'ep' + epId, _s.isVerbose(this.device))) {this._log(`[TUYA] [LOC] EP${epId} clusters:`, Object.keys(endpoint.clusters));} } // P3065 sampled
      }
    });

    // Check all endpoints for 0xEF00 cluster
    for (const epId of Object.keys(zclNode.endpoints)) {
      const endpoint = zclNode.endpoints[epId];
      const hasEF00 = endpoint?.clusters?.tuyaManufacturer
        || endpoint?.clusters?.tuyaSpecific
        || endpoint?.clusters?.manuSpecificTuya
        || endpoint?.clusters?.[0xEF00];

      if (hasEF00) {
        this._log(`[TUYA] [GOAL] Found Tuya cluster on endpoint ${epId}`);
        return parseInt(epId);
      }
    }

    return 1; // Default fallback
  }

  /**
   * v5.5.206: Detect if device needs extended 12-byte payload
   */
  _needsExtendedPayload() {
    const manufacturer = this.device.getData()?.manufacturerName || '';
    const model = this.device.getData()?.productId || '';

    // Known LCD climate sensors that need extended payload
    const extendedPayloadDevices = [
      '_TZE284_vvmbj46n',  // User's specific device
      '_TZE284_',          // TZE284 series generally
      '_TZE200_',          // Some TZE200 LCD devices
    ];

    return extendedPayloadDevices.some(pattern =>
      manufacturer.includes(pattern) || model.includes(pattern)
    );
  }

  /**
   * v5.5.206: Send time_valid DP to enable LCD display on stubborn climate sensors
   * Many LCD climate sensors require a boolean DP to activate time display
   */
  async _sendTimeValidDP(zclNode, endpointId = 1) {
    try {
      const endpoint = zclNode.endpoints?.[endpointId];
      const tuyaCluster = endpoint?.clusters?.tuyaManufacturer
        || endpoint?.clusters?.tuyaSpecific
        || endpoint?.clusters?.manuSpecificTuya
        || endpoint?.clusters?.[0xEF00];

      if (!tuyaCluster) {return false;}

      // Common DP IDs for time_valid on LCD climate sensors
      const timeValidDPs = [0x65, 0x66, 0x6A, 0x67, 0x68];

      for (const dpId of timeValidDPs) {
        try {
          const seq = Math.floor(Math.random() * 0xFFFF);

          if (typeof tuyaCluster.setData === 'function') {
            await tuyaCluster.setData({
              status: 0,
              transid: seq & 0xFF,
              dp: dpId,
              datatype: 0x01, // BOOL
              length_hi: 0,
              length_lo: 1,
              data: Buffer.from([0x01]) // true
            });
            this._log(`[TUYA] [ZB] Sent time_valid DP${dpId}=true on EP${endpointId}`);
          }
        } catch (err) {
          this._log(`[TUYA] [WARN] Could not send DP${dpId}:`, err.message);
        }
      }

      return true;
    } catch (err) {
      this._log('[TUYA] [ERR] time_valid DP send failed:', err.message);
      return false;
    }
  }

  /**
   * Schedule daily time sync
   */
  scheduleDailySync(zclNode) {
    if (this.dailySyncTimer) {
      clearTimeout(this.dailySyncTimer);
    }
    // WHY(P3638 / #767): skip 3 AM daily time sync on clockless sleepy battery sensors.
    if (isSleepyBattery(this.device) && require('../zigbee/TimeClusterPolicy').isSleepyNoClock(this.device)) {
      this._log('[TUYA] P3638 skip daily time sync on clockless sleepy battery device');
      return;
    }

    // Calculate ms until 3 AM tomorrow
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(3, 0, 0, 0);
    const msUntil3AM = tomorrow - now;

    this._log(`[TUYA] Next time sync in ${Math.round(msUntil3AM / 1000 / 60 / 60)}h`);

    // v9.0.93: Use homey.setTimeout with _destroyed guard (was bare setTimeout)
    this.dailySyncTimer = this._setTimeout(() => {
      if (!this.device || this.device._destroyed) {return;}
      this.sendTimeSync(zclNode);
      this.scheduleDailySync(zclNode); // Reschedule
    }, msUntil3AM);
  }

  /**
   * Setup datapoint listener
   * v5.5.39: Added TuyaBoundCluster for proper SDK3 data reception
   */
  setupDatapointListener(tuyaCluster) {
    try {
      // WHY(P2484): idempotent - Homey 64MB dies if initialize re-binds 50+ listeners
      if (this._ef00ListenersBound) {
        this._log('[TUYA] [AUDIO] Datapoint listeners already bound (skip)');
        return;
      }

      this._log('[TUYA] [AUDIO] Setting up datapoint listeners...');

      // DEBUG: Log cluster structure
      this._log(`[TUYA] [LIST] Cluster type: ${tuyaCluster.constructor.name}`);
      this._log(`[TUYA] [LIST] Cluster ID: ${tuyaCluster.id || 'unknown'}`);

      // Soft-raise EventEmitter cap once (still prefer single bind above)
      try {
        if (typeof tuyaCluster.setMaxListeners === 'function') {
          tuyaCluster.setMaxListeners(Math.max(tuyaCluster.getMaxListeners?.() || 10, 32));
        }
      } catch (_e) { /* noop */ }

      // ===================================================================
      // v5.5.39: CRITICAL FIX - Use BoundCluster for receiving DP reports
      // Regular Cluster = Homey sends TO device
      // BoundCluster = Device sends TO Homey (this is what TS0601 does!)
      // ===================================================================
      if (TuyaBoundCluster) {
        try {
          const endpoint = this.device.zclNode?.endpoints?.[1];
          if (endpoint) {
            // Create bound cluster instance with our handlers
            const tuyaBound = new TuyaBoundCluster({
              device: this.device,
              onDataReport: (parsed) => {
                this._log('[TUYA-BOUND] [IN] dataReport callback:', boundedJson(parsed));
                if (parsed.datapoints) {
                  for (const dp of parsed.datapoints) {
                    // v5.5.204: CRITICAL - Add device safety check
                    if (this.device && !this.device.destroyed) {
                      this.handleParsedDP(dp.dp, dp.value, dp.dataType);
                    }
                  }
                }
              },
              onDataResponse: (parsed) => {
                this._log('[TUYA-BOUND] [IN] dataResponse callback:', boundedJson(parsed));
                if (parsed.datapoints) {
                  for (const dp of parsed.datapoints) {
                    // v5.5.204: CRITICAL - Add device safety check
                    if (this.device && !this.device.destroyed) {
                      this.handleParsedDP(dp.dp, dp.value, dp.dataType);
                    }
                  }
                }
              },
              onMcuSyncTime: () => {
                this._log('[TUYA-BOUND] [TIME] Time sync request received');
                // v5.5.206: Use immediate response for LCD climate sensors
                setImmediate(() => {
                  this.sendTimeSync(this.device.zclNode, {
                    doubleSync: true,
                    useExtended: this._needsExtendedPayload()
                  });
                });
              },
            });

            // Bind to endpoint for cluster 0xEF00
            // v5.5.44: Use 'tuya' as primary name (matches TuyaSpecificCluster.NAME)
            // Community pattern: zclNode.endpoints[1].clusters.tuya.on("response", ...)
            const clusterNames = ['tuya', 'tuyaSpecific', 'manuSpecificTuya', 'tuyaManufacturer', 61184, 0xEF00];
            let bound = false;

            for (const clusterName of clusterNames) {
              try {
                endpoint.bind(clusterName, tuyaBound);
                this._log(`[TUYA] [OK] TuyaBoundCluster bound with name: ${clusterName}`);
                bound = true;
                break;
              } catch (e) {
                // Try next name
              }
            }

            if (!bound) {
              this._log('[TUYA] [WARN] Could not bind TuyaBoundCluster, trying direct method...');
            }
            this._tuyaBoundCluster = tuyaBound;
          }
        } catch (boundErr) {
          this._log('[TUYA] [WARN] BoundCluster setup failed:', boundErr.message);
          // Continue with fallback methods
        }
      } else {
        this._log('[TUYA] [WARN] TuyaBoundCluster not available, using fallback listeners');
      }

      // SDK3 CRITICAL: Use bound listener, not .on()
      // TS0601 sends data via raw Zigbee frames, not cluster events

      // Method 1: Bound frame listener (SDK3 way)

      // v5.3.62: Listen to 'dp' events from our custom cluster handlers
      if (typeof tuyaCluster.on === 'function') {
        // Listen to individual DP events
        this._p3643BindListener('main:tuya:dp', tuyaCluster, 'dp', (dpId, value, dpType) => {
          if (!this._p3643IsDeviceAlive()) { return; }
          this._log(`[TUYA] [IN] DP${dpId} = ${value} (type: ${dpType})`);
          this.handleParsedDP(dpId, value, dpType);
        });
        this._log('[TUYA] [OK] dp event listener registered');

        // Also listen to dataReport events
        this._p3643BindListener('main:tuya:dataReport', tuyaCluster, 'dataReport', (data) => {
          if (!data || !this._p3643IsDeviceAlive()) { return; }
          this._log('[TUYA] [PKG] dataReport EVENT received!', boundedJson(data));
          if (Array.isArray(data.datapoints)) {
            for (const dp of data.datapoints) {
              if (dp && this._p3643IsDeviceAlive()) {
                this.handleParsedDP(dp.dp, dp.value, dp.dataType);
              }
            }
          } else {
            this.handleDatapoint(data);
          }
        });
        this._log('[TUYA] [OK] dataReport listener registered');
      } else {
        this._log('[TUYA] [WARN]  tuyaCluster.on is not a function!');
      }

      // Also listen to any raw frame via passed cluster
      if (typeof tuyaCluster.on === 'function') {
        this._p3643BindListener('main:tuya:response', tuyaCluster, 'response', (data) => {
          if (!data || !this._p3643IsDeviceAlive()) { return; }
          { const _ls = require('../utils/dp-log-sampler'); const _vb = _ls.isVerbose(this.device); const _c = require('../utils/dp-log-sampler').compact(data, _vb); if (_ls.shouldLogChange(this, 'evt:' + (data && data.dp), _ls.frameSig(data), _vb)) {this._log('[TUYA] [PKG] response EVENT received!', _c);} } // P3065: compact unless developer_debug_mode
          this.handleDatapoint(data);
        });
        this._log('[TUYA] [OK] response listener registered on passed cluster');
      }

      // v5.5.45: COMMUNITY PATTERN - Listen directly on zclNode.endpoints[1].clusters.tuya
      // This is the CONFIRMED working pattern from Homey community
      try {
        const endpoint = this.device.zclNode?.endpoints?.[1];
        const directTuyaCluster = endpoint?.clusters?.tuya;

        if (directTuyaCluster && directTuyaCluster !== tuyaCluster && typeof directTuyaCluster.on === 'function') {
          // Response event (most common)
          this._p3643BindListener('direct:tuya:response', directTuyaCluster, 'response', (value) => {
            if (!value || !this._p3643IsDeviceAlive()) { return; }
            { const _ls = require('../utils/dp-log-sampler'); const _vb = _ls.isVerbose(this.device); const _c = require('../utils/dp-log-sampler').compact(value, _vb); if (_ls.shouldLogChange(this, 'dresp:' + (value && value.dp), _ls.frameSig(value), _vb)) {this._log('[TUYA-DIRECT] [IN] response received!', _c);} } // P3065
            this.handleDatapoint(value);
          });

          // Reporting event
          this._p3643BindListener('direct:tuya:reporting', directTuyaCluster, 'reporting', (value) => {
            if (!value || !this._p3643IsDeviceAlive()) { return; }
            { const _ls = require('../utils/dp-log-sampler'); const _vb = _ls.isVerbose(this.device); const _c = require('../utils/dp-log-sampler').compact(value, _vb); if (_ls.shouldLogChange(this, 'drep:' + (value && value.dp), _ls.frameSig(value), _vb)) {this._log('[TUYA-DIRECT] [IN] reporting received!', _c);} } // P3065
            this.handleDatapoint(value);
          });

          // DP events
          this._p3643BindListener('direct:tuya:dp', directTuyaCluster, 'dp', (dpId, value, dpType) => {
            if (!this._p3643IsDeviceAlive()) { return; }
            this._log(`[TUYA-DIRECT] [IN] DP${dpId} = ${value}`);
            if (this._p3643IsDeviceAlive()) {
              this.handleParsedDP(dpId, value, dpType);
            }
          });

          this._log('[TUYA] [OK] Direct cluster listeners registered (zclNode.endpoints[1].clusters.tuya)');
        } else {
          this._log('[TUYA] [WARN] Direct tuya cluster not available or no .on() method');
          this._log('[TUYA] Available clusters:', Object.keys(endpoint?.clusters || {}).join(', '));
        }
      } catch (directErr) {
        this._log('[TUYA] [WARN] Direct cluster listener failed:', directErr.message);
      }

      // Listen to ALL cluster events for debugging
      if (typeof tuyaCluster.on === 'function') {
        const allEvents = ['data', 'command', 'report', 'datapoint'];
        allEvents.forEach(eventName => {
          tuyaCluster.on(eventName, (data) => {
            this._log(`[TUYA] [PKG] ${eventName} EVENT received!`, boundedJson(data));
            // v5.5.202: Safe handleDatapoint call
            if (this.device && !this.device.destroyed) {
              this.handleDatapoint(data);
            }
          });
        });
        this._log('[TUYA] [OK] Additional event listeners registered');
      }

      // Try to bind to cluster's command handler
      if (tuyaCluster.constructor && tuyaCluster.constructor.COMMANDS) {
        this._log('[TUYA] [LIST] Available commands:', Object.keys(tuyaCluster.constructor.COMMANDS).join(', '));
      }

      // SDK3: Listen directly to cluster commands
      // dataReport = command 0x01 or 0x02
      // Bind to both possible command names
      if (tuyaCluster.constructor.COMMANDS) {
        // Register for dataReport command (0x01)
        try {
          const endpoint = this.device.zclNode?.endpoints?.[1];
          if (endpoint) {
            endpoint.on('frame', (frame) => {
              // Check if it's from Tuya cluster
              if (frame.cluster === 0xEF00 || frame.cluster === 61184) {
                this._log('[TUYA] [IN] Raw frame:', boundedJson({
                  cluster: frame.cluster,
                  command: frame.command,
                  data: frame.data?.toString('hex')
                }));

                // Parse Tuya frame
                if (frame.data && frame.data.length > 0) {
                  this.parseTuyaFrame(frame.data);
                }
              }
            });
            this._log('[TUYA] [OK] Raw frame listener registered');
          }
        } catch (err) {
          this._log('[TUYA] [WARN] Frame listener failed:', err.message);
        }
      }

      this._ef00ListenersBound = true;
      this._log('[TUYA] [OK] Datapoint listener configured (SDK3 frame mode)');
    } catch (err) {
      this._error('[TUYA] Failed to setup listener:', err.message);
    }
  }

  /**
   * Request datapoint value from device (SDK3)
   * v5.2.9: Improved with smart retry for stubborn devices
   */
  _stopIfUnreachable(err) {
    if (!noteReachabilityFailure(this, err)) {return false;}
    this._log?.(`[TX-BREAKER] device did not answer; automated TX paused: ${err && (err.message || err)}`);
    return true;
  }

  _automatedTxPaused() {
    if (!automatedTxCooling(this)) {return false;}
    const now = Date.now();
    if (!this._txBreakerLoggedUntil || now > this._txBreakerLoggedUntil) {
      this._log?.('[TX-BREAKER] automated TX still paused after the device did not answer');
      this._txBreakerLoggedUntil = now + 60000;
    }
    return true;
  }

  async requestDP(dp, options = {}) {
    const { retry = false, maxRetries = 2, force = false } = options;

    try {
      if (this._automatedTxPaused()) {
        this._lastRequestSkipReason = 'unreachable';
        return false;
      }
      { const _s = require('../utils/dp-log-sampler'); if (_s.shouldLogSampled(this, 'rq' + dp, _s.isVerbose(this.device))) {this._log(`[TUYA] [SCAN] Requesting DP ${dp}...`);} } // P3065 sampled
      // WHY(P2971 / #560 "No active query method" + "0/12 queries sent"): callers such as
      // TuyaDataQuery need to tell a deliberate sleepy skip (stay quiet) from "no method worked"
      // (worth one query-all 0x03 fallback).
      this._lastRequestSkipReason = null;

      // v5.5.54: Check if device forces active mode (climate/soil sensors)
      const forceActive = this.device.forceActiveTuyaMode === true || force === true;

      // WHY(P2596 / Michaelp diag 6eabd9c4): battery TRV + passiveMode skipped ALL
      // requestDP -> DATA-QUERY 0/10 -> caps stay null after pair. Allow force/init.
      const learningMs = 5 * 60 * 1000;
      const initAt = this.device._deviceInitTime || this.device._trvInitAt || 0;
      const inLearning = initAt > 0 && (Date.now() - initAt) < learningMs;
      const forceLearn = inLearning && (
        this.device._isPureTuyaDP
        || this.device.forceActiveTuyaMode === true
        || /radiator|thermostat|trv/i.test(String(this.device.driver?.id || ''))
      );

      // v5.5.50: In passive mode, still TRY to send for mains-powered devices
      // v5.5.54: ALSO send if device explicitly forces active mode
      if (this.passiveMode && !forceActive && !forceLearn) {
        const isBattery = isSleepyBattery(this.device);
        if (isBattery) {
          this._log(`[TUYA] [INFO]  Passive mode + battery device - skipping active request for DP${dp}`);
          this._lastRequestSkipReason = 'sleepy';
          return false;
        }
        this._log(`[TUYA] [PWR] Passive mode but mains-powered - attempting request for DP${dp}`);
      } else if (this.passiveMode && (forceActive || forceLearn)) {
        this._log(`[TUYA] [HOT] Passive override (force/learn) - sending DP${dp} request (P2596)`);
      }

      const endpoint = this.device.zclNode?.endpoints?.[1];
      if (!endpoint) {
        this._log('[TUYA] [INFO]  Endpoint 1 not available for requestDP');
        this._lastRequestSkipReason = 'no_endpoint';
        return false;
      }

      // v5.2.9: Enhanced cluster detection
      const tuyaCluster = this.tuyaCluster
        || endpoint.clusters.tuya
        || endpoint.clusters.tuyaManufacturer
        || endpoint.clusters.tuyaSpecific
        || endpoint.clusters.manuSpecificTuya
        || endpoint.clusters['61184']
        || endpoint.clusters[61184]
        || endpoint.clusters[0xEF00];

      if (!tuyaCluster) {
        if (!this._clusterMissingLogged) {
          this._log('[TUYA] [INFO]  Tuya cluster not available - device may use standard Zigbee');
          this._clusterMissingLogged = true;
        }
        this._lastRequestSkipReason = 'no_cluster';
        return false;
      }

      const seq = Math.floor(Math.random() * 0xFFFF);

      // v5.5.272: Enhanced with multiple fallback methods
      const attemptRequest = async (attempt = 0) => {
        try {
          const dpBuffer = Buffer.from([dp]);
          const timeoutMs = this.device.hasCapability?.('measure_battery') ? 3000 : 8000;
          let sent = false;

          // Method 1: getData (standard Tuya)
          if (!sent && typeof tuyaCluster.getData === 'function') {
            try {
              await Promise.race([
                tuyaCluster.getData({ seq: seq, datapoints: dpBuffer }),
                new Promise((_, reject) => this._setTimeout(() => reject(new Error('Timeout')), timeoutMs))
              ]);
              this._log(`[TUYA] [OK] DP${dp} query sent via getData`);
              sent = true;
            } catch (e) { if (this._stopIfUnreachable(e)) {return false;} }
          }

          // Method 2: dataQuery command (alternative name)
          if (!sent && typeof tuyaCluster.dataQuery === 'function') {
            // WHY(#560 diag "DATA-QUERY 0/12"): dataQuery carries no payload - the old {seq, dp} argument made
            // zigbee-clusters throw "unexpected property", so no active query ever left the app. One query-all
            // frame answers every DP; reuse it for the burst of per-DP requests made at init.
            const nowQ = Date.now();
            if (this._lastQueryAllAt && nowQ - this._lastQueryAllAt < 2500) {
              sent = true;
            } else {
              try {
                await Promise.race([
                  tuyaCluster.dataQuery({}),
                  new Promise((_, reject) => this._setTimeout(() => reject(new Error('Timeout')), timeoutMs))
                ]);
                this._lastQueryAllAt = Date.now();
                this._log(`[TUYA] [OK] DP${dp} query sent via dataQuery (query-all)`);
                sent = true;
              } catch (e) { if (this._stopIfUnreachable(e)) {return false;} }
            }
          }

          // Method 3: Generic command() with dataQuery
          // WHY(P2971 / #560): 0x03 dataQuery has NO payload; zigbee-clusters rejects { dp } as an
          // unexpected property, so try the empty form first (one query-all answers every DP).
          if (!sent && typeof tuyaCluster.command === 'function') {
            const nowC = Date.now();
            if (this._lastQueryAllAt && nowC - this._lastQueryAllAt < 2500) {
              sent = true;
            } else {
              try {
                await Promise.race([
                  tuyaCluster.command('dataQuery', {}, { disableDefaultResponse: true }),
                  new Promise((_, reject) => this._setTimeout(() => reject(new Error('Timeout')), timeoutMs))
                ]);
                this._lastQueryAllAt = Date.now();
                this._log(`[TUYA] [OK] DP${dp} query sent via command('dataQuery', {}) (query-all)`);
                sent = true;
              } catch (e) { if (this._stopIfUnreachable(e)) {return false;} }
            }
          }
          if (!sent && typeof tuyaCluster.command === 'function') {
            try {
              await Promise.race([
                tuyaCluster.command('dataQuery', { dp: dp }, { disableDefaultResponse: true }),
                new Promise((_, reject) => this._setTimeout(() => reject(new Error('Timeout')), timeoutMs))
              ]);
              this._log(`[TUYA] [OK] DP${dp} query sent via command('dataQuery')`);
              sent = true;
            } catch (e) { if (this._stopIfUnreachable(e)) {return false;} }
          }

          // Method 4: Raw frame via writeRaw (0x04 = getData command)
          if (!sent && typeof tuyaCluster.writeRaw === 'function') {
            try {
              const frame = Buffer.from([(seq >> 8) & 0xFF, seq & 0xFF, dp]);
              await Promise.race([
                tuyaCluster.writeRaw(0x04, frame),
                new Promise((_, reject) => this._setTimeout(() => reject(new Error('Timeout')), timeoutMs))
              ]);
              this._log(`[TUYA] [OK] DP${dp} query sent via writeRaw`);
              sent = true;
            } catch (e) { if (this._stopIfUnreachable(e)) {return false;} }
          }

          // Method 5: mcuVersionRequest triggers device to send all DPs (some devices)
          if (!sent && typeof tuyaCluster.mcuVersionRequest === 'function' && dp === 1) {
            try {
              await tuyaCluster.mcuVersionRequest({ data: Buffer.from([0x00, 0x01]) }).catch(() => { });
              this._log('[TUYA] [OK] mcuVersionRequest sent (triggers DP reports)');
              sent = true;
            } catch (e) { if (this._stopIfUnreachable(e)) {return false;} }
          }

          if (!sent) {
            // v5.5.272: Log once per device, not spam
            if (!this._getDataNotAvailableLogged) {
              this._log('[TUYA] [INFO] No active query method available - using passive reporting only');
              this._getDataNotAvailableLogged = true;
            }
            this._lastRequestSkipReason = 'no_method';
            return false;
          }

          return true;
        } catch (err) {
          const isTimeout = err.message?.includes('Timeout');

          // v5.2.9: Retry for mains-powered devices on timeout
          if (retry && attempt < maxRetries && isTimeout) {
            const delay = 2000 * (attempt + 1); // Exponential backoff
            this._log(`[TUYA] [TIME] DP${dp} timeout, retry ${attempt + 1}/${maxRetries} in ${delay}ms...`);
            await new Promise(resolve => this._setTimeout(resolve, delay));
            return attemptRequest(attempt + 1);
          }

          // Battery devices timeout is normal - v5.3.15: Set default values
          if (this.device.hasCapability?.('measure_battery')) {
            this._log(`[TUYA] [INFO]  DP${dp} timeout - normal for battery devices (passive mode)`);

            // v5.3.15: Set default value so KPI is not null
            // Battery DPs: 4, 14, 15, 10, 101
            if ([4, 10, 14, 15, 101].includes(dp)) {
              const currentBattery = this.device.getCapabilityValue?.('measure_battery');
              if (currentBattery === null || currentBattery === undefined) {
                this._log('[TUYA] Battery unknown until wake-up report (DP timeout is normal)');
              }
            }
          } else {
            this._log(`[TUYA] getData failed for DP${dp}:`, err.message);
          }
          return false;
        }
      };

      return await attemptRequest(0);

    } catch (err) {
      this._log('[TUYA] [INFO]  requestDP:', err.message || err);
      return false;
    }
  }

  /**
   * Request all datapoints (query_all / dataQuery).
   * P102: canonical name used by Unified* bases and DeviceIOFacade.
   * Alias: queryAllDatapoints == requestAllDPs
   */
  async requestAllDPs(options = {}) {
    try {
      // WHY(P3631 / #767, diag b9e94a0f): requestAllDPs ignored the automated
      // TX breaker that requestDP honours, so a paused/unreachable device
      // still got the full dataQuery cascade from the polling fallback.
      if (!options.force && this._automatedTxPaused()) {
        this._lastRequestSkipReason = 'unreachable';
        return false;
      }
      // WHY(P3634 / #767 hardening): P3631 only aborted the cascade AFTER
      // the first dataQuery frame, so every periodic direct caller still
      // sent one doomed TX frame per cycle at a sleeping end device.
      // Block before the first frame. Legitimate awake-window callers
      // (init learning window, rejoin/announce, wake-up, explicit user
      // refresh) pass { awake: true } - the TX breaker above still
      // applies to them; only { force: true } bypasses everything.
      const batterySleepy = isSleepyBattery(this.device) && !options.force;
      const initAt = this.device._deviceInitTime || this.device._trvInitAt || 0;
      const inLearning = initAt > 0 && (Date.now() - initAt) < 5 * 60 * 1000;
      if (batterySleepy && !options.awake && !inLearning) {
        this._lastRequestSkipReason = 'sleepy';
        this._log('[TUYA] requestAllDPs: sleepy battery device, no TX frame sent (P3634)');
        return false;
      }
      const endpoint = this.device.zclNode?.endpoints?.[options.endpoint ?? 1];
      if (!endpoint) {
        this._log('[TUYA] [INFO]  requestAllDPs: endpoint not available');
        return false;
      }

      const tuyaCluster = this.tuyaCluster
        || endpoint.clusters?.tuya
        || endpoint.clusters?.tuyaManufacturer
        || endpoint.clusters?.tuyaSpecific
        || endpoint.clusters?.manuSpecificTuya
        || endpoint.clusters?.['61184']
        || endpoint.clusters?.[61184]
        || endpoint.clusters?.[0xEF00];

      if (!tuyaCluster) {
        if (!this._clusterMissingLogged) {
          this._log('[TUYA] [INFO]  requestAllDPs: Tuya cluster not available');
          this._clusterMissingLogged = true;
        }
        return false;
      }

      const seq = Math.floor(Math.random() * 0xFFFF);
      const timeoutMs = this.device.hasCapability?.('measure_battery') ? 3000 : 8000;
      let sent = false;
      // WHY(P3631 / #767, diag b9e94a0f): on a battery sleepy device a method
      // TIMEOUT means the radio did not answer, not that the next payload
      // shape will fare better - cascading dataQuery -> command -> getData
      // -> requestDP(1) -> mcuVersionRequest sent up to 8 doomed TX frames
      // per hourly poll (64% TX error). Abort the cascade after the first
      // timeout unless the caller explicitly forces (init/learning/manual).
      // P3634: cascade abort on ANY radio no-answer error (route error,
      // no ack, unreachable...), not only literal timeout; unsupported
      // errors still fall through to the next payload shape.
      let timedOut = false;
      const noteErr = (e) => { if (isNoAnswerError(e)) { timedOut = true; } };

      if (!sent && typeof tuyaCluster.dataQuery === 'function') {
        try {
          await Promise.race([
            tuyaCluster.dataQuery({ seq }),
            new Promise((_, reject) => this._setTimeout(() => reject(new Error('Timeout')), timeoutMs)),
          ]);
          this._log('[TUYA] [OK] requestAllDPs via dataQuery');
          sent = true;
        } catch (_e) { noteErr(_e); /* next */ }
      }

      if (!sent && !(batterySleepy && timedOut) && typeof tuyaCluster.command === 'function') {
        try {
          await Promise.race([
            tuyaCluster.command('dataQuery', { seq }, { disableDefaultResponse: true }),
            new Promise((_, reject) => this._setTimeout(() => reject(new Error('Timeout')), timeoutMs)),
          ]);
          this._log('[TUYA] [OK] requestAllDPs via command(dataQuery)');
          sent = true;
        } catch (_e) { noteErr(_e); /* next */ }
      }

      if (!sent && !(batterySleepy && timedOut) && typeof tuyaCluster.getData === 'function') {
        try {
          await Promise.race([
            tuyaCluster.getData({ seq, datapoints: Buffer.alloc(0) }),
            new Promise((_, reject) => this._setTimeout(() => reject(new Error('Timeout')), timeoutMs)),
          ]);
          this._log('[TUYA] [OK] requestAllDPs via getData(empty)');
          sent = true;
        } catch (_e) { noteErr(_e); /* next */ }
      }

      // Fallback: DP1 request often wakes MCU and triggers a full report burst.
      // readOnly (FrankEver status after pair) must not send that request.
      if (!sent) {
        if (batterySleepy && timedOut) {
          this._lastRequestSkipReason = 'sleepy-timeout';
          this._log('[TUYA] requestAllDPs: battery device did not answer, cascade aborted (P3631)');
          return false;
        }
        if (options.readOnly) {
          this._log('[TUYA] requestAllDPs read-only: dataQuery unavailable, DP1 not requested');
          return false;
        }
        this._log('[TUYA] requestAllDPs falling back to requestDP(1)');
        return !!await this.requestDP(1, options);
      }

      return true;
    } catch (err) {
      this._log('[TUYA] [INFO]  requestAllDPs:', err?.message || err);
      return false;
    }
  }

  /** @deprecated Prefer requestAllDPs - kept for TuyaZigbeeDevice / CORE_RULES callers */
  async queryAllDatapoints(options = {}) {
    return this.requestAllDPs(options);
  }

  /**
   * Parse raw Tuya frame data using TuyaDPParser
   * Integrates official Tuya DP type parsing
   */
  parseTuyaFrame(buffer) {
    try {
      const decoded = this._getFrameAnalyzer().parse(1, 0xEF00, { Payload: buffer, CommandID: 0x00 }, {
        source: 'tuya_ef00_manager',
      });

      if (decoded.datapoints?.length) {
        for (const dp of decoded.datapoints) {
          this._log(`[TUYA] [STAT] Analyzer DP ${dp.dpId}: type=${dp.dpType}, value=${boundedJson(dp.value)}`);
          this.handleDatapoint({
            dp: dp.dpId,
            datatype: dp.dpType,
            length: dp.length,
            data: dp.value,
          });
        }
        return;
      }

      // Tuya frame format: [status:1][seq:1][dp:1][type:1][len:2][data:len]
      let offset = 0;

      while (offset < buffer.length) {
        if (offset + 6 > buffer.length) {break;}

        // Use TuyaDPParser for consistent parsing
        const dpBuffer = buffer.slice(offset);
        try {
          const parsed = TuyaDPParser.parse(dpBuffer);

          this._log(`[TUYA] [STAT] Parsed DP ${parsed.dpId}: type=${parsed.dpType}, value=${boundedJson(parsed.dpValue)}`);

          this.handleDatapoint({
            dp: parsed.dpId,
            datatype: parsed.dpType,
            data: parsed.dpValue
          });

          // Calculate offset for next DP
          const dataLength = dpBuffer.readUInt16BE(4);
          offset += 6 + dataLength;
        } catch (parseErr) {
          this._error('[TUYA] DP parse error:', parseErr.message);
          break;
        }
      }
    } catch (err) {
      this._error('[TUYA] Frame parse failed:', err.message);
    }
  }

  _getFrameAnalyzer() {
    if (!this._frameAnalyzer) {
      this._frameAnalyzer = new IntelligentFrameAnalyzer(this.device);
    }
    return this._frameAnalyzer;
  }

  /**
   * Send Tuya DP command using TuyaDPParser
   * @param {number} dp - Data Point ID
   * @param {number} dpType - DP Type (from TuyaDPParser.DP_TYPE)
   * @param {any} value - Value to send
   */
  async sendTuyaDP(dp, dpType, value) {
    try {
      try {
        const tr = require('../utils/parse-trace');
        tr.traceDevice('tx-attempt', this.device, { ...tr.hwFromDevice(this.device), dp, value, dir: 'attempt' });
      } catch (_) { /* trace only */ }
      this._log(`[TUYA] [OUT] Sending DP${dp} = ${value} (type: ${dpType})`);

      const endpoint = this.device.zclNode?.endpoints?.[1];
      if (!endpoint) {
        throw new Error('Endpoint not available');
      }

      // WHY(P2380): scan EP1/2/3 - some covers expose 0xEF00 only on EP2
      let endpointUsed = endpoint;
      let tuyaCluster = endpoint.clusters.tuyaManufacturer
        || endpoint.clusters.tuya
        || endpoint.clusters.tuyaSpecific
        || endpoint.clusters.manuSpecificTuya
        || endpoint.clusters[0xEF00]
        || endpoint.clusters[61184];
      if (!tuyaCluster) {
        for (const epId of [1, 2, 3, 11]) {
          const ep = this.device.zclNode?.endpoints?.[epId];
          if (!ep?.clusters) {continue;}
          const c = ep.clusters.tuyaManufacturer
            || ep.clusters.tuya
            || ep.clusters.tuyaSpecific
            || ep.clusters.manuSpecificTuya
            || ep.clusters[0xEF00]
            || ep.clusters[61184];
          if (c) {
            endpointUsed = ep;
            tuyaCluster = c;
            break;
          }
          if (typeof ep.sendFrame === 'function') {
            endpointUsed = ep;
          }
        }
      }

      // Cluster object may be absent while endpoint.sendFrame still works (hollow interview)
      if (!tuyaCluster && typeof endpointUsed?.sendFrame !== 'function') {
        throw new Error('Tuya cluster not available');
      }

      const typeId = typeof dpType === 'number' ? dpType : this._normalizeDPTypeId(dpType);
      let dataBuf;
      if (typeId === 1) {
        dataBuf = Buffer.from([value ? 1 : 0]);
      } else if (typeId === 4 || typeId === 5) {
        dataBuf = Buffer.from([Number(value) & 0xFF]);
      } else if (typeId === 3) {
        dataBuf = Buffer.from(String(value || ''), 'utf8');
      } else if (typeId === 0 && Buffer.isBuffer(value)) {
        dataBuf = value;
      } else {
        dataBuf = Buffer.alloc(4);
        dataBuf.writeInt32BE(Math.round(Number(value) || 0), 0);
      }

      const discovery = this.device?._dpAutoDiscovery || this.device?._discovery;
      if (discovery?.recordFrame) {
        discovery.recordFrame({
          endpointId: endpointUsed?.ID || endpointUsed?.endpointId || 1,
          clusterId: 0xEF00,
          commandId: 0x00,
          payload: dataBuf,
          datapoints: [{ dpId: dp, dpType: typeId, value }]
        }, 'tx', { source: 'tuya_ef00_sendTuyaDP' });
      }

      const transid = Math.floor(Math.random() * 255);

      // Prefer structured datapoint (Homey builds correct ZCL) over raw sendFrame
      if (tuyaCluster?.datapoint) {
        try {
          await tuyaCluster.datapoint({
            status: 0,
            transid,
            dp: Number(dp) & 0xff,
            datatype: typeId,
            length: dataBuf.length,
            data: dataBuf,
          });
          this._log(`[TUYA] [OK] DP${dp} sent successfully (datapoint)`);
          try { const tr = require('../utils/parse-trace'); tr.traceDevice('tx-sent', this.device, { ...tr.hwFromDevice(this.device), dp, dir: 'sent' }); } catch (_) { /* trace only */ }
          return true;
        } catch (dpErr) {
          this._log(`[TUYA] datapoint path failed: ${dpErr.message}`);
          if (this._stopIfUnreachable(dpErr)) {
            try { const tr = require('../utils/parse-trace'); tr.traceDevice('tx-fail', this.device, { ...tr.hwFromDevice(this.device), dp, dir: 'offline' }); } catch (_) { /* trace only */ }
            return false;
          }
        }
      }

      // WHY(P2467): TY_DATA_REQUEST = seq16 + dp + type + len16 + data (not status+transid)
      const frame = Buffer.alloc(6 + dataBuf.length);
      frame.writeUInt16BE(transid & 0xffff, 0);
      frame[2] = Number(dp) & 0xff;
      frame[3] = typeId;
      frame.writeUInt16BE(dataBuf.length, 4);
      dataBuf.copy(frame, 6);

      await endpointUsed.sendFrame(0xEF00, frame, 0x00);

      this._log(`[TUYA] [OK] DP${dp} sent successfully`);
      try { const tr = require('../utils/parse-trace'); tr.traceDevice('tx-sent', this.device, { ...tr.hwFromDevice(this.device), dp, dir: 'sent' }); } catch (_) { /* trace only */ }
      return true;
    } catch (err) {
      this._error(`[TUYA] Failed to send DP${dp}:`, err.message);
      try {
        const tr = require('../utils/parse-trace');
        const s = String(err && err.message || '');
        const dir = /timeout|timed out/i.test(s) ? 'timeout' : /impossible de joindre|est-il allum|unreachable|not reachable|MAC_NO_ACK/i.test(s) ? 'offline' : 'fail';
        tr.traceDevice('tx-fail', this.device, { ...tr.hwFromDevice(this.device), dp, dir });
      } catch (_) { /* trace only */ }
      this._stopIfUnreachable(err);
      return false;
    }
  }

  /**
   * v5.3.62: Handle already-parsed DP (from cluster event)
   */
  handleParsedDP(dpId, value, dpType) {
    this._dpReceivedCount = (this._dpReceivedCount || 0) + 1;
    // Idea #1: Check for MCU echo before processing
    if (this._isMCUEcho(dpId, value)) {
      this._log(`[TUYA-DP] [SYNC] DP${dpId} = ${value} (MCU echo, skipping processing)`);
      return;
    }

    this._log(`[TUYA-DP] [PKG] Parsed DP${dpId} = ${value} (type: ${dpType})`);

    // Convert to the format handleDatapoint expects
    this.handleDatapoint({
      dpId: dpId,
      dp: dpId,
      dpValue: value,
      data: value,
      dpType: dpType,
      datatype: dpType
    });
  }

  /**
   * v5.8.39: Parse compound sub-DPs from a multi-DP EF00 frame.
   * Format: [dp_id(1), datatype(1), length(2 BE), data(length)] repeated.
   * Used by 3reality and similar devices that pack multiple DPs in one frame.
   */
  _parseCompoundSubDPs(buffer) {
    let offset = 0;
    while (offset + 4 <= buffer.length) {
      const dpId = buffer.readUInt8(offset);
      const dpType = buffer.readUInt8(offset + 1);
      const dataLen = buffer.readUInt16BE(offset + 2);

      if (dpId === 0 || dpId > 200) {break;}
      if (dataLen > 64 || offset + 4 + dataLen > buffer.length) {break;}

      const dpData = buffer.slice(offset + 4, offset + 4 + dataLen);
      offset += 4 + dataLen;

      this._log(`[TUYA-DP] [MIX] Compound sub-DP${dpId}: type=${dpType}, len=${dataLen}, hex=${dpData.toString('hex')}`);
      this.handleDatapoint({ dp: dpId, datatype: dpType, length: dataLen, data: dpData });
    }
  }

  /**
   * Process Tuya datapoint data
   */
  async handleDatapoint(data) {
    clearAutomatedTxCooldown(this);
    // v5.5.202: Enhanced device safety checks
    // v5.5.318: Fixed this.log not a function error
    if (!this.device || this.device.destroyed || !this.device.homey) {
      this.device?.log?.('[TUYA] Device not available or destroyed, skipping datapoint');
      return;
    }

    // WHY(P3579): a real DP frame is the only proof of 0xEF00 on the node (manifest 61184 stubs are not)
    try { require('../zigbee/PowerOnMethodSelector').markEf00Seen(this.device); } catch (_e) { /* soft */ }
    const dp = data.dp ?? data.dpId ?? data.id;
    let value = data.value ?? data.dpValue ?? data.data;  // v5.5.205: Changed to let for reassignment
    const dpType = data.datatype ?? data.dpType ?? 'unknown';
    const transid = data.transid ?? data.transId ?? data.seq;
    // WHY(P3658): drop rapid identical (dp, transid, raw) Zigbee retransmissions (<500ms)
    // before parsing, tracing, logging, or event fan-out.
    if (this._isDuplicateRxFrame(dp, transid, value)) {
      return;
    }
    try {
      const tr = require('../utils/parse-trace');
      const hw = tr.hwFromDevice(this.device);
      tr.traceDevice('rx-report', this.device, {
        ...hw, dp, value, dir: 'report', ep: data.endpoint, cluster: 0xEF00,
      });
    } catch (_) { /* trace only */ }

    // v10.2.0 / P2302: Try DP fragmentation reassembly before normal processing
    // Pass datatype so value/bool/enum buffers are never mistaken for frag headers
    if (Buffer.isBuffer(value) && this._tryFragmentReassembly(dp, value, dpType)) {
      return; // Fragment was consumed by reassembly layer
    }

    // v5.8.39: Handle COMPOUND DP frames (3reality, multi-DP-in-one responses)
    // Some devices pack multiple DPs into a single EF00 frame. The zigbee-clusters
    // parser extracts the first DP header (dp, datatype, length) but passes ALL
    // remaining frame bytes as 'data'. When buffer is larger than declared length,
    // slice to get only this DP's value, then parse remaining bytes as additional DPs.
    if (Buffer.isBuffer(value) && typeof data.length === 'number' && data.length > 0
        && value.length > data.length && value.length > 4) {
      this._log(`[TUYA-DP] [MIX] Compound frame: DP${dp} declared=${data.length}B, buffer=${value.length}B`);
      const dpData = value.slice(0, data.length);
      const remaining = value.slice(data.length);
      value = dpData;  // Use only declared bytes for this DP
      // Parse remaining bytes as additional TLV-encoded DPs
      if (remaining.length >= 4) {
        this._parseCompoundSubDPs(remaining);
      }
    }

    // Check FK_V02 position after splitting compound frames. Adaptive parsing
    // could otherwise turn a short value or a boolean into a false zero.
    if (Number(dp) === 102 && this.device.isFrankeverFkV02) {
      if (dpType !== 2 && dpType !== 'value') {return;}
      if (data.length != null && data.length !== 4) {return;}
      if (Buffer.isBuffer(value) && value.length !== 4) {return;}
      const percent = Buffer.isBuffer(value) ? value.readUInt32BE(0) : value;
      if (!Number.isInteger(percent) || percent < 0 || percent > 100) {return;}
    }

    // v5.3.62: Use AdaptiveDataParser for universal data handling
    if (AdaptiveDataParser && value !== undefined) {
      const context = this._getDPContext(dp);
      const parsed = AdaptiveDataParser.parse(value, context);

      { const _ls = require('../utils/dp-log-sampler'); const _vb = _ls.isVerbose(this.device); const _c = require('../utils/dp-log-sampler').compact(value, _vb); if (_ls.shouldLogChange(this, 'rx:' + dp, _c, _vb)) {this._log(`[TUYA-DP] [PKG] DP${dp} received: raw=${_c}, parsed=${parsed.value}, type=${parsed.type}`);} } // P3065

      // v5.11.17: Skip auto-conversion if device has explicit dpMappings (divisor OR transform)
      // v5.11.16 only skipped divisor!==1, missing divisor===1 (soil moisture DP3 /100 -> 0%)
      let localDpMap = null;
      try {
        const dpNum = Number(dp);
        const maps = this.device?._dynamicDpMappings || this.device?.dpMappings;
        localDpMap = maps?.[dpNum] || maps?.[dp];
      } catch (e) { /* getter may not be available */ }
      // WHY(P2420 / VicHY #2227 clrdrnya): radar DP2/3/102 use `cap: null` + `setting` -
      // falsy `cap` used to fall through to generic DP2->humidity SmartDivisor.
      if (localDpMap && (
        localDpMap.divisor !== undefined
        || localDpMap.transform
        || localDpMap.capability
        || localDpMap.cap
        || localDpMap.setting
        || localDpMap.internal
        || localDpMap.skip
        || Object.prototype.hasOwnProperty.call(localDpMap, 'cap')
        || typeof localDpMap.parse === 'function'
      )) {
        value = parsed.value;
        { const _s = require('../utils/dp-log-sampler'); if (_s.shouldLogSampled(this, 'ac' + dp, _s.isVerbose(this.device))) {this._log(`[TUYA-DP] [PKG] DP${dp} raw=${parsed.value} (skipping auto-convert, dpMappings has explicit handler)`);} } // P3065 sampled
      } else {
        // Prefer SmartDivisorManager for scaled sensors (P107 cross-era)
        let smartApplied = false;
        if (smartParse && typeof parsed.value === 'number' && Number.isFinite(parsed.value)) {
          try {
            let capability = null;
            if (context.includes('temp')) {capability = 'measure_temperature';}
            else if (context.includes('humid')) {capability = 'measure_humidity';}
            else if (context.includes('co2')) {capability = 'measure_co2';}
            else if (context.includes('illumin') || context.includes('lux')) {capability = 'measure_luminance';}
            else if (context.includes('formaldehyde')) {capability = 'measure_formaldehyde';}
            else if (context.includes('voltage')) {capability = 'measure_voltage';}
            else if (context.includes('current')) {capability = 'measure_current';}
            else if (context.includes('power') && !context.includes('meter')) {capability = 'measure_power';}
            else if (context.includes('energy') || context.includes('meter')) {capability = 'meter_power';}

            if (capability) {
              const mfr = (typeof getManufacturer === 'function' ? getManufacturer(this.device) : null)
                || this.device.getSetting?.('zb_manufacturer_name')
                || this.device.getData?.()?.manufacturerName
                || '';
              value = smartParse(parsed.value, dp, {
                manufacturerName: mfr,
                capability,
                deviceId: this.device.getData?.()?.id,
                protocol: 'zigbee',
                defaultDivisor: capability === 'measure_temperature' ? 10 : undefined,
              });
              smartApplied = true;
              this._log(`[TUYA-DP] [CALC] SmartDivisor ${capability}: raw=${parsed.value} -> ${value}`);
              // P3073: remember the scale per device (bounded, store write <= 1/day, re-seeds after restart).
              try { require('../learning/DpScaleLearner').observe(this, this.device, { dp, capability, raw: parsed.value, value, manufacturerName: mfr }); } catch (_) { /* best effort */ }
            }
          } catch (e) {
            this._log(`[TUYA-DP] SmartDivisor fallback: ${e?.message || e}`);
          }
        }

        if (!smartApplied) {
          if (context.includes('temp')) {
            value = AdaptiveDataParser.toTemperature(parsed.value);
            this._log(`[TUYA-DP] [TEMP] Converted to temperature: ${value}°C`);
          } else if (context.includes('humid')) {
            value = AdaptiveDataParser.toHumidity(parsed.value);
            this._log(`[TUYA-DP] [WET] Converted to humidity: ${value}%`);
          } else if (context.includes('battery')) {
            value = AdaptiveDataParser.toBattery(parsed.value);
            this._log(`[TUYA-DP] [BAT] Converted to battery: ${value}%`);
          } else if (context.includes('illumin') || context.includes('lux')) {
            value = AdaptiveDataParser.toIlluminance(parsed.value, { format: 'raw' });
            this._log(`[TUYA-DP] [SUN] Converted to illuminance: ${value} lux`);
          } else if (context.includes('voltage')) {
            value = AdaptiveDataParser.toVoltage(parsed.value);
            this._log(`[TUYA-DP] [PWR] Converted to voltage: ${value} V`);
          } else if (context.includes('current')) {
            value = AdaptiveDataParser.toCurrent(parsed.value);
            this._log(`[TUYA-DP] [PWR] Converted to current: ${value} A`);
          } else if (context.includes('power') && !context.includes('meter')) {
            value = AdaptiveDataParser.toPower(parsed.value);
            this._log(`[TUYA-DP] [PWR] Converted to power: ${value} W`);
          } else {
            value = parsed.value;
          }
        }
      }
    } else {
      this._log(`[TUYA-DP] [PKG] DP${dp} received: value=${boundedJson(value)}, type=${dpType}`);
    }

    if (this._isRecentDuplicateDP(dp, value, { source: 'active' })) {
      { const _s = require('../utils/dp-log-sampler'); if (_s.shouldLogDup(this, dp, _s.isVerbose(this.device))) {this._log(`[TUYA-DP] [SKIP] Duplicate DP${dp} state suppressed (x${(this._p3065DupLogN && this._p3065DupLogN[String(dp).slice(0, 8)]) || 1})`);} } // P3065 sampled
      return;
    }

    // v5.2.10 + P3649: Store last data received timestamp for KPI (throttled >= 60s per key)
    const _kpiNow = Date.now();
    this._setStoreValueThrottled('last_data_received', _kpiNow, 60000);
    this._setStoreValueThrottled(`dp_${dp}_value`, value, 60000);
    this._setStoreValueThrottled(`dp_${dp}_timestamp`, _kpiNow, 60000);

    // Emit event for driver-specific handling
    // WHY(forum #2395): recover the ZG-204ZV map before battery listeners and generic handlers run.
    if (this.device && typeof this.device._getRadarConfig === 'function') {
      require('../protocol/Zg204zvRx').observe(this.device, dp, value);
    }
    this.emit(`dp-${dp}`, value);
    this.emit('datapoint', { dp, value, dpType });

    // WHY(P3640 / forum #2334): profile-exclusive drivers (TuyaDpProfileDevice) already
    // handled this DP via dpReport; learner/variant/generic mapping only invents ghosts.
    const profileExclusive = this.device?._dpProfileExclusive === true;
    // v5.5.373: Record Tuya DP for intelligent adapter learning
    if (!profileExclusive && this.device?.intelligentAdapter && typeof this.device.intelligentAdapter.recordTuyaDP === 'function') {
      this.device.intelligentAdapter.recordTuyaDP(dp, value, dpType);
    }

    // v5.5.927: Universal Variant Manager - dynamic capability detection for manufacturer variants
    // Same manufacturerName can have different capabilities - detect and add dynamically
    if (!profileExclusive && this.device?.variantManager && typeof this.device.variantManager.processDP === 'function') {
      this.device.variantManager.processDP(dp, value, dpType).catch(e => {
        this._log?.(`[VARIANT] DP${dp} processing error: ${e.message}`);
      });
    }

    // v5.2.10: PATCH 3 - Emit dpReport for drivers to listen to
    this.emit('dpReport', {
      device: this.device,
      dpId: dp,
      dpType: dpType,
      value: value,
      timestamp: Date.now()
    });

    // v5.12.2: Forward to TuyaUniversalBridge for universal flow card triggering
    if (this.device?._universalBridge && typeof this.device._universalBridge.onDP === 'function') {
      this.device._universalBridge.onDP(dp, value, dpType, { raw: data });
    }

    // v5.12.2: Trigger app-level tuya_dp_received flow card via centralized loader
    // Uses triggerDPReceived which also stores lastDPValues for condition checks
    try {
      const app = this.safeApp;
      if (app?.universalFlowLoader?.triggerDPReceived) {
        app.universalFlowLoader.triggerDPReceived(this.device, dp, value).catch(() => {});
      } else {
        // Fallback: direct card trigger if universalFlowLoader not available
        const card = this.device?.homey?.flow?.getDeviceTriggerCard?.('tuya_dp_received');
        if (card) {
          card.trigger(this.device, { dp, value: String(value) }, { dp, value }).catch(() => {});
        }
      }
    } catch (e) {
      this._error(`[FLOW] Failed to trigger DP flow for DP${dp}:`, e.message);
    }

    // v5.5.226: Check device's dpMappings FIRST before using defaults
    // This ensures device-specific mappings take priority
    // WHY(P2333): also honor internal/skip reservations (FCU valve DP36, dimmer DP2)
    // WHY(P2528 / VicHY 74e5cae7): radar configs use `cap` (not `capability`).
    // Without honoring `cap`, DP104 lux logged "Unmapped" after dpReport already
    // handled it, and value-type DP1 could fall through to measure_temperature.
    const deviceDpMappings = this.device.dpMappings || {};
    const ownedMap = deviceDpMappings[dp] || deviceDpMappings[Number(dp)] || deviceDpMappings[String(dp)];
    const deviceOwnsDp = !!(ownedMap && (
      ownedMap.capability
      || ownedMap.cap
      || ownedMap.internal
      || ownedMap.skip
      || ownedMap.setting
      || Object.prototype.hasOwnProperty.call(ownedMap, 'cap')
    ));

    // v5.2.10: PATCH 3 - Forward battery DPs to BatteryManagerV4
    // WHY(P2715 / GH#550): skip radar range/find_switch DPs that collide with battery ids.
    // WHY(P2822 / GH#560): ownership MUST be checked BEFORE battery forward -
    // me167 TRV DP4 = target_temperature (raw 230 -> 23°C). Forwarding first painted
    // measure_battery=100% and left target_temperature blank (diag 9.0.1452).
    const batteryDPs = [4, 14, 15, 33, 35];
    const ownedCap = ownedMap?.capability || ownedMap?.cap || null;
    const ownedAsBattery = ownedCap === 'measure_battery' || ownedCap === 'alarm_battery';
    // WHY(P3674 / GH#850): honor driver battery-forward guard (e.g. SoilDpGuards DP14 skip while DP15 live).
    if (
      !profileExclusive
      && batteryDPs.includes(dp)
      && !this._isPresenceRadarBatteryForbiddenDp(dp)
      && !this._isTrvSetpointDpNotBattery(dp)
      && !(deviceOwnsDp && !ownedAsBattery)
      && !(typeof this.device?._shouldSkipBatteryForward === 'function' && this.device._shouldSkipBatteryForward(dp, value))
    ) {
      this._forwardToBatteryManager(dp, value);
    }

    try { require('../diagnostics/DeviceDiagSnapshot').recordDp(this.device, dp, dpType, value, deviceOwnsDp, data && (data.data !== undefined ? data.data : data.dpValue)); } catch (_e) { /* P3198 soft */ }

    if (deviceOwnsDp || profileExclusive) {
      // Device owns this DP (dpReport -> device._handleDP already ran above).
      // P3640: profile-exclusive devices own every DP; generic map must not add caps.
      return;
    }

    // Common DP mappings (override in device-specific code)
    // NOTE: DP 1 can be BOTH temperature AND motion depending on device type!
    // WHY(P2302 / #532): bool DP1 on wall_thermostat was mapped to measure_temperature=0
    // and also tried onoff=0 as number - kill FCU off feedback. Gate by datatype + caps.
    const dpTypeNum = Number(dpType);
    const driverId = String(this.device?.driver?.id || '');
    const isThermoDriver = /thermostat|trv|climate|heater|radiator/i.test(driverId);
    const isEnergyMeterDriver = /power_clamp|din_rail|energy_meter|smart_rcbo|plug_energy/i.test(driverId);
    // WHY(P2350 / PresentSky 60959c24): driver.id can be empty early in boot -
    // also treat as dimmer when device dpMappings already claim DP2 -> dim.
    const map2 = this.device?.dpMappings?.[2] || this.device?.dpMappings?.['2'];
    const isDimmerDriver = /wall_dimmer|light_dimmer|_dimmer|dimmer_tuya/i.test(driverId)
      || map2?.capability === 'dim';
    // WHY(P2414 / diag c5165a37): presence/PIR mmWave - DP2 is often sensitivity /
    // distance / clutter, NEVER humidity. Generic map invented measure_humidity=4.
    const radarMfr = String(
      this.device?.getSetting?.('zb_manufacturer_name')
      || this.device?._radarConfigName
      || '',
    );
    const isPresenceRadarDriver = /presence_sensor|radar|mmwave|pir_radar|motion_sensor/i.test(driverId)
      || (this.device?.hasCapability?.('alarm_motion') && /presence|radar/i.test(driverId))
      // WHY(P2713 / VicHY #2254): driver.id can be empty early - still treat as radar
      || this.device?.mainsPowered === true && this.device?.hasCapability?.('measure_luminance.distance')
      || /clrdrnya|gkfbdvyx|sbyx0lm6|mtg075|ya4ft0w4|laokfqwu/i.test(radarMfr);
    // WHY(P2715 / GH#550): MTG lux=DP104 (DP103=cline). Ceiling V3 lux=DP103 (Z2M).
    // Never blanket-skip DP103 on all radars - that killed gkfbdvyx lux before dpMap seed.
    const isMtgLuxFamily = /clrdrnya|sbyx0lm6|dtzziy1e|mtoaryre|mtg075|iaqz94ek/i.test(radarMfr);
    // Strict datatype==bool only - never steal value-type DP1 temperatures
    if (Number(dp) === 1 && dpTypeNum === 1 && this.device.hasCapability?.('onoff')) {
      const onVal = value === true || value === 1 || value === '1' || value === 'ON' || value === 'on';
      commitCapabilityCatch(this.device, 'onoff', !!onVal, 'tuya-dp-bool1')
        .then((r) => {
          if (r?.ok !== false && !r?.skipped) {
            this._log(`[TUYA] [OK] onoff = ${!!onVal} (DP 1 bool)`);
          }
        });
      return;
    }
    if (Number(dp) === 1 && isThermoDriver && dpTypeNum === 1) {
      return; // driver processResponse owns FCU/BHT on/off
    }
    // WHY(P2333 / PresentSky diag 60959c24): DP2 on EF00 dimmers is brightness 0-1000,
    // not humidity - generic map + SmartDivisor invented measure_humidity=21.
    if (isDimmerDriver && Number(dp) === 2) {
      return;
    }
    // WHY(P2414 / Gmail diag c5165a37 @ 9.0.797): presence radar DP2->humidity skip
    if (isPresenceRadarDriver && Number(dp) === 2) {
      return;
    }
    // WHY(P2713 / VicHY #2254 diag af98752d @ 9.0.1145): when MTG dpMap not yet
    // seeded, generic fallback painted measure_battery=100 from DP4 (detection_range)
    // and measure_luminance from DP103 (cline). Lux is DP104 on MTG075/clrdrnya.
    // WHY(P2715 / GH#550 HiepSVG): ceiling gkfbdvyx lux IS DP103 - allow generic lux.
    if (isPresenceRadarDriver && Number(dp) === 4) {
      this._log(`[TUYA] P2713/P2715 skip generic DP4 on presence radar (not battery)`);
      return;
    }
    if (isPresenceRadarDriver && Number(dp) === 103 && isMtgLuxFamily) {
      this._log(`[TUYA] P2713 skip generic DP103 on MTG radar (cline, lux=DP104)`);
      return;
    }
    // WHY: logs b3f8c2c6 / b2e9ffe8. A 3-phase clamp's DP101 is power, not PIR
    // sensitivity. The generic map tried to add radar_sensitivity on every report.
    if (isEnergyMeterDriver && [101, 102, 103, 105, 106].includes(Number(dp))) {
      return;
    }

    const dpMappings = {
      // Soil Sensor DPs - DP1 temp ONLY when value-type (not bool on/off)
      1: dpTypeNum === 2 || dpTypeNum === 0 ? 'measure_temperature' : null,
      // 1: 'alarm_motion',       // Motion (bool) - for PIR sensors - handled by driver override
      // WHY(P2414): never invent humidity on presence/dimmer DP2
      2: isDimmerDriver || isPresenceRadarDriver ? null : 'measure_humidity',
      3: 'measure_temperature',    // Soil temperature (°C * 10)
      5: 'measure_humidity',       // Soil moisture (% * 10) - SOIL SENSOR CRITICAL!

      // PIR/Motion Sensor DPs
      9: 'target_distance',        // PIR target distance (cm)
      101: 'radar_sensitivity',    // PIR sensitivity
      102: 'illuminance_threshold', // PIR lux threshold

      // v5.5.226: Illuminance DPs for radar sensors
      12: 'measure_luminance',     // Illuminance (lux) - common
      // WHY(P2713+P2715): MTG DP103=cline; ceiling V3 DP103=lux (allow generic)
      103: isPresenceRadarDriver && isMtgLuxFamily ? null : 'measure_luminance',
      106: 'measure_luminance',    // Illuminance (lux) - ZG-204ZM radar

      // Battery - WHY(P2713): MTG DP4 = detection_range meters, never SOC
      4: isPresenceRadarDriver ? null : 'measure_battery',
      14: isPresenceRadarDriver ? null : 'alarm_battery',
      15: isPresenceRadarDriver ? null : 'measure_battery',

      // Contact/Motion
      7: 'alarm_contact',          // Contact (bool)
      18: 'measure_temperature',   // Alt temperature
      19: 'measure_humidity',      // Alt humidity

      // Switches - removed 103 (conflict with luminance)
    };

    const capability = dpMappings[dp];

    if (capability) {
      // Check if device has this capability
      if (!this.device.hasCapability(capability)) {
        this._log(`[TUYA] [WARN] Device missing capability ${capability} for DP ${dp} - skipping`);

        // Try to add it if it's a standard capability
        if (capability.startsWith('measure_') || capability.startsWith('alarm_')) {
          try {
            this.device.addCapability(capability).catch(err => {
              this._log(`[TUYA] [INFO] Cannot add ${capability}: ${err.message}`);
            });
          } catch (e) {
            // Ignore
          }
        }

        // Store in DP pool anyway
        if (this.device.setTuyaDpValue) {
          this.device.setTuyaDpValue(dp, value);
        }
        return;
      }

      // Parse value based on type
      let parsedValue = value;

      // Distance: cm to meters for some capabilities
      if (capability === 'target_distance') {
        parsedValue = typeof value === 'number' ? value / 100 : value;
      }

      // Bool: ensure boolean
      if (capability.includes('alarm') || capability === 'onoff' || capability === 'onoff.usb2' || capability === 'led_mode') {
        parsedValue = Boolean(value);
      }

      commitCapabilityCatch(this.device, capability, parsedValue, 'tuya-dp')
        .then((r) => {
          if (r?.ok !== false && !r?.skipped) {
            this._log(`[TUYA] [OK] ${capability} = ${parsedValue} (DP ${dp})`);
          } else if (r?.skipped) {
            this._log(`[TUYA] [SKIP] ${capability} skipped (${r.reason || 'fusion'}) DP ${dp}`);
          } else if (r?.error) {
            this._error(`[TUYA] [ERR] Failed to set ${capability}:`, r.error);
          }
        });
    } else {
      // Use DP pool for unknown DPs + v5.11.30: auto-map attempt
      if (this.device.setTuyaDpValue) {
        this.device.setTuyaDpValue(dp, value);
      }
      if (!autoMapUnknownDP(this.device, dp, value)) {
        this._log(`[TUYA] [INFO] Unmapped DP ${dp}, value: ${boundedJson(value)}`);
      }
    }
  }

  /**
   * WHY(P2715 / GH#550 HiepSVG OCR Battery 7%): presence radars reuse battery DP ids
   * for range / find_switch / illuminance-compat. Never forward those to SmartBattery.
   * Contre quoi: DynCap invents measure_battery + zones after Repair.
   */
  _isPresenceRadarBatteryForbiddenDp(dp) {
    try {
      const dpN = Number(dp);
      if (![4, 10, 14, 15, 101].includes(dpN)) {return false;}
      const driverId = String(this.device?.driver?.id || '');
      const mfr = String(
        this.device?.getSetting?.('zb_manufacturer_name')
        || this.device?._radarConfigName
        || '',
      );
      const isRadar = /presence_sensor|radar|mmwave|pir_radar/i.test(driverId)
        || (this.device?.mainsPowered === true
          && this.device?.hasCapability?.('measure_luminance.distance'))
        || /clrdrnya|gkfbdvyx|sbyx0lm6|mtg075|ya4ft0w4|laokfqwu|dtzziy1e|mtoaryre/i.test(mfr);
      return !!isRadar;
    } catch (_e) {
      return false;
    }
  }

  /**
   * WHY(P2822 / GH#560 TRV06 `_TZE200_rxq4iti9`): ME167/TRV06 DP4 = setpoint (°Cx10),
   * never SOC. Generic batteryDPs=[4,...] must not steal before ownership return.
   * Contre quoi: Battery 100% + blank target_temperature while MCU reports DP4=230.
   */
  _isTrvSetpointDpNotBattery(dp) {
    try {
      if (Number(dp) !== 4) {return false;}
      const driverId = String(this.device?.driver?.id || '');
      if (/radiator_valve|thermostat|trv|heater/i.test(driverId)) {return true;}
      if (this.device?.dpProfile === 'me167') {return true;}
      const mfr = String(
        this.device?.getSetting?.('zb_manufacturer_name')
        || this.device?.getStoreValue?.('manufacturerName')
        || '',
      ).toLowerCase();
      return /rxq4iti9|yqgbrdyo|6rdj8dzm|ogx8u5z6|o3x45p96|p3dbf6qs|fl8cuafl|me167|trv06/i.test(mfr);
    } catch (_e) {
      return false;
    }
  }

  /**
   * v5.2.10: PATCH 3 - Forward battery DP to BatteryManagerV4
   */
  _forwardToBatteryManager(dpId, value) {
    try {
      // P110: prefer SmartBatteryManager (devices expose smartBattery, not batteryManagerV4)
      const smart = this.device.smartBattery;
      if (smart && typeof smart.handleDP === 'function') {
        this._log(`[TUYA] [BAT] Forwarding DP${dpId} to SmartBatteryManager`);
        Promise.resolve(smart.handleDP(dpId, value)).catch((e) => {
          this._error('[TUYA] [ERR] SmartBattery forward error:', e?.message || e);
        });
        return;
      }

      const batteryManager = this.device.batteryManagerV4
        || this.device.batteryManager
        || this.device._batteryManager;

      if (batteryManager && typeof batteryManager.onTuyaDPBattery === 'function') {
        this._log(`[TUYA] [BAT] Forwarding DP${dpId} to BatteryManager`);
        batteryManager.onTuyaDPBattery({ dpId, value });
      } else if (batteryManager && typeof batteryManager.handleDP === 'function') {
        Promise.resolve(batteryManager.handleDP(dpId, value)).catch(() => {});
      } else {
        this._log(`[TUYA] [BAT] Battery DP${dpId} = ${value} (no batteryManager found, emitting event)`);
        this.emit('batteryDP', { dpId, value });
      }
    } catch (err) {
      this._error('[TUYA] [ERR] Battery forward error:', err.message);
    }
  }

  /**
   * v5.3.62: Get context hint for DP ID (used by AdaptiveDataParser)
   * v5.5.344: FIX - Check device's local dpMappings FIRST before using generic context
   * This prevents contact sensors (DP1=contact) from being treated as temperature
   */
  _getDPContext(dpId) {
    // v5.5.344: CRITICAL - Check device's dpMappings first!
    // This prevents wrong context (e.g., DP1 = temperature for climate sensors, but contact for door sensors)
    const maps = this.device?.dpMappings || {};
    const localMapping = maps[dpId] || maps[String(dpId)] || maps[Number(dpId)];
    if (localMapping) {
      const capName = localMapping.capability || localMapping.cap;
      if (capName) {
        // Return capability name as context (e.g., 'alarm_contact', 'measure_temperature')
        return capName;
      }
      // WHY(P2420): `cap: null` + setting/internal = driver-owned - never generic humidity/battery
      if (
        localMapping.internal
        || localMapping.skip
        || localMapping.setting
        || Object.prototype.hasOwnProperty.call(localMapping, 'cap')
      ) {
        return `owned_dp_${dpId}`;
      }
    }

    const driverId = String(this.device?.driver?.id || '');
    // WHY(P2333/P2350): EF00 dimmer DP2 = brightness - never "humidity" SmartDivisor path
    const map2 = maps[2] || maps['2'];
    if ((/wall_dimmer|light_dimmer|_dimmer/i.test(driverId) || map2?.capability === 'dim' || map2?.cap === 'dim')
      && Number(dpId) === 2) {
      return 'dim';
    }
    // WHY(P2420 / VicHY): presence radars - never generic DP2 humidity (MTG sensitivity)
    if (/presence_sensor_radar|sensor_illuminance_presence|sensor_presence_radar/i.test(driverId)
      && Number(dpId) === 2) {
      return 'owned_dp_2';
    }
    // WHY(P2713 / VicHY #2254 af98752d): DP4=range, DP103=cline on MTG - never battery/lux context
    if (/presence_sensor_radar|sensor_presence_radar|mmwave/i.test(driverId)
      && (Number(dpId) === 4 || Number(dpId) === 103 || Number(dpId) === 14 || Number(dpId) === 15)) {
      return `owned_dp_${dpId}`;
    }

    // Generic fallback contexts (only used if device has no local mapping)
    const dpContexts = {
      // NOTE: These are GENERIC mappings - device-specific dpMappings take priority!
      // DP1 can be temperature OR contact depending on device type
      2: 'humidity',
      3: 'temperature_soil',
      4: 'battery',
      5: 'humidity_soil',
      6: 'motion',
      7: 'alarm_contact',
      9: 'distance',
      14: 'battery_low',
      15: 'battery',
      18: 'temperature',
      19: 'humidity',
      20: 'illuminance',
      101: 'sensitivity',
      102: 'illuminance_threshold'
    };
    return dpContexts[dpId] || `dp_${dpId}`;
  }

  /**
   * v5.2.15: Enhanced stubborn device handler with adaptive retry
   * For devices that don't respond to initial DP requests
   */
  async handleStubbornDevice() {
    this._log('[TUYA] [SYNC] Handling stubborn device with adaptive retry...');

    // Track retry state
    if (!this._stubbornRetryCount) {
      this._stubbornRetryCount = 0;
    }
    this._stubbornRetryCount++;

    // Max 5 retry cycles
    if (this._stubbornRetryCount > 5) {
      this._log('[TUYA] [WARN] Device remains unresponsive after 5 retry cycles');
      this._log('[TUYA] [INFO] Will rely on passive wake-up reports');
      this._stubbornRetryCount = 0;
      return false;
    }

    const backoffMs = Math.min(2000 * Math.pow(2, this._stubbornRetryCount - 1), 60000);
    this._log(`[TUYA] [TIME] Retry ${this._stubbornRetryCount}/5 with ${backoffMs}ms backoff`);

        await new Promise(resolve => this._setTimeout(resolve, backoffMs));

    // Critical DPs to request
    const criticalDPs = this.deviceInfo?.dps
      ? Object.keys(this.deviceInfo.dps).map(Number)
      : [1, 2, 4, 15]; // Fallback critical DPs

    let gotResponse = false;

    for (const dpId of criticalDPs) {
      try {
        await this.requestDP(dpId);
          await new Promise(resolve => this._setTimeout(resolve, 300));

        // Check if we got any data stored
        const lastData = await this.device.getStoreValue('last_data_received').catch(() => null);
        if (lastData && (Date.now() - lastData) < 5000) {
          gotResponse = true;
          break;
        }
      } catch (e) {
        // Continue to next DP
      }
    }

    if (gotResponse) {
      this._log('[TUYA] [OK] Stubborn device responded!');
      this._stubbornRetryCount = 0;
      return true;
    }

    // Schedule another retry if we still have attempts left
    if (this._stubbornRetryCount < 5) {
      this._log('[TUYA] [WAIT] Scheduling next retry attempt...');
        this._stubbornTimer = this._setTimeout(() => this.handleStubbornDevice(), backoffMs * 2);
    }

    return false;
  }

  /**
   * v5.2.15: Check device communication health
   */
  async checkDeviceHealth() {
    const health = {
      responding: false,
      lastData: null,
      lastDataAge: null,
      dpCount: 0
    };

    try {
      // Check last data received
      const lastData = await this.device.getStoreValue('last_data_received').catch(() => null);
      if (lastData) {
        health.lastData = new Date(lastData).toISOString();
        health.lastDataAge = Math.round((Date.now() - lastData) / 1000);
        health.responding = health.lastDataAge < 3600; // Consider healthy if data within 1 hour
      }

      // Count stored DP values
      const store = this.device.getStore ? this.device.getStore() : {};
      for (const key of Object.keys(store)) {
        if (key.startsWith('dp_') && key.endsWith('_value')) {
          health.dpCount++;
        }
      }

      this._log(`[TUYA] Health: ${health.responding ? '[OK]' : '[WARN]'} responding=${health.responding}, lastDataAge=${health.lastDataAge}s, dpCount=${health.dpCount}`);
    } catch (e) {
      this._log('[TUYA] Health check error:', e.message);
    }

    return health;
  }

  /**
   * v5.2.15: Force wake-up for sleepy devices
   * Sends multiple rapid requests to catch device during brief wake window
   */
  async forceWakeUp() {
    this._log('[TUYA] [BELL] Attempting to catch device wake window...');

    // Send rapid burst of requests
    const burst = async () => {
      for (let i = 0; i < 3; i++) {
        await this.requestDP(1);
      await new Promise(resolve => this._setTimeout(resolve, 100));
      }
    };

    // Try multiple bursts over 30 seconds
    for (let attempt = 0; attempt < 6; attempt++) {
      await burst();
        await new Promise(resolve => this._setTimeout(resolve, 5000));

      // Check if we got data
      const lastData = await this.device.getStoreValue('last_data_received').catch(() => null);
      if (lastData && (Date.now() - lastData) < 3000) {
        this._log('[TUYA] [OK] Device woke up and responded!');
        return true;
      }
    }

    this._log('[TUYA] [WAIT] Device did not respond during wake attempts');
    return false;
  }

  /**
   * v5.5.682: LocalTuya-inspired entity detection
   * Detects device type from received DPs and returns appropriate mappings
   */
  detectEntityType(receivedDPs) {
    if (!this.entityHandler) {return null;}
    const type = this.entityHandler.detectType(receivedDPs);
    this.detectedEntityType = type;
    this._log(`[TUYA-LT] [SCAN] Detected entity type: ${type}`);
    return { type, mapping: this.entityHandler.getMapping(type) };
  }

  /**
   * v5.5.682: LocalTuya-inspired DP conversion
   */
  convertDPValue(dpId, rawValue) {
    if (!this.entityHandler || !this.detectedEntityType) {return rawValue;}
    return this.entityHandler.convertDP(dpId, rawValue, this.detectedEntityType);
  }

  /**
   * Cleanup
   */
  cleanup() {
    const _t = ['dailySyncTimer', '_dpRequestTimer', '_dpRetryTimer', '_stubbornTimer', '_doubleSyncTimer', '_timeValidTimer'];
    for (const t of _t) {
      if (this[t]) { safeClearTimeout(this.device, this[t]); this[t] = null; }
    }
    if (this._watchdogTimer) {
      safeClearInterval(this.device || this.homey, this._watchdogTimer);
      this._watchdogTimer = null;
    }

    // v10.2.0: Cleanup fragmentation reassembly buffers
    this._cleanupFragments();

    // P3643: Detach every tracked cluster/endpoint listener and clear internal maps
    this._p3643DetachListeners();
    if (this._mcuSequenceTracker) { this._mcuSequenceTracker.clear(); }
    if (this._pendingConfirmations) {
      for (const entry of this._pendingConfirmations.values()) {
        if (entry && entry.timer) { safeClearTimeout(this.device, entry.timer); }
      }
      this._pendingConfirmations.clear();
    }
    if (this._dpStateDedup) { this._dpStateDedup.clear(); }

    // Remove listeners
    if (this.tuyaCluster) {
      try {
        this.tuyaCluster.removeAllListeners('dataReport');
        this.tuyaCluster.removeAllListeners('response');
        this.tuyaCluster.removeAllListeners('dp');
        this.tuyaCluster.removeAllListeners('reporting');
      } catch (_err) {
        // Ignore
      }
    }
    try { this.removeAllListeners(); } catch (_err) { /* soft */ }
  }
}

module.exports = TuyaEF00Manager;
module.exports.TIME_FORMATS = TIME_FORMATS;
module.exports.TIME_SYNC_COMMANDS = TIME_SYNC_COMMANDS;
module.exports.TUYA_EPOCH_OFFSET = TUYA_EPOCH_OFFSET;
module.exports.ZIGBEE_EPOCH_OFFSET = ZIGBEE_EPOCH_OFFSET;
module.exports.TIMEZONE_OFFSETS = TIMEZONE_OFFSETS;

#!/usr/bin/env node
'use strict';

/**
 * firmware-updates-gate.js (P194 / P2359 / P3722)
 *
 * Homey Device Updates (v13.2+ / homey-lib@3.2.0 / homey@4.10.0):
 * files[].name is a basename under drivers/<id>/assets/firmware/<name>.
 *
 * Checks every firmwareUpdates / driver.firmware.compose.json entry:
 *   - file exists under assets/firmware/ (.bin or .zigbee), no subdirectories
 *   - sha256/integrity format (homey-lib supported algorithms) + size match
 *   - OTA magic 0x0BEEF11E, headerVersion 0x0100, headerLength, totalImageSize === buf.length
 *   - no duplicate (manufacturerCode, imageType, fileVersion) inside one update.files[]
 *   - additionalProperties: false schema aligned with homey-lib@3.2.0
 *   - optional min/maxFileVersion and min/maxHardwareVersion (uint32, min <= max)
 *   - EXACT case-sensitive device.manufacturerName and productId subset of driver zigbee lists
 *   - no orphan bins in assets/firmware/ (ERROR) or leftover bins at driver root
 *   - plug/breaker images do not advertise button/curtain productIds
 *   - wakeInstruction present for ANY battery-powered OTA driver + SSOT list
 *   - coverage vs SSOT expected drivers (--coverage)
 *
 * Usage: node tools/ci/firmware-updates-gate.js [--json] [--coverage]
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const DRIVERS = path.join(ROOT, 'drivers');
const SSOT_PATH = path.join(ROOT, 'config', 'architecture', 'homey-device-updates.json');
const JSON_MODE = process.argv.includes('--json');
const COVERAGE = process.argv.includes('--coverage') || JSON_MODE;
const OTA_MAGIC = 0x0BEEF11E;
const OTA_HEADER_VERSION = 0x0100;
const FW_EXT = /\.(bin|zigbee)$/i;
const INTEGRITY_RE = /^(blake2b512|blake2s256|sha256|sha384|sha512|sha512-256|sha3-256|sha3-384|sha3-512):[0-9a-fA-F]+$/;

const ALLOWED_FW_KEYS = new Set([
  'updates', 'wakeInstruction', 'queryNextImageTimeout', 'minImageBlockPeriod',
  'maxImageBlockSize', 'imageBlockRequestTimeout', 'upgradeEndRequestTimeout',
  'upgradeEndDelay', 'postUpgradeAnnounceTimeout',
]);
const ALLOWED_UPDATE_KEYS = new Set(['changelog', 'device', 'files']);
const ALLOWED_DEVICE_KEYS = new Set(['manufacturerName', 'productId']);
const ALLOWED_FILE_KEYS = new Set([
  'fileVersion', 'imageType', 'manufacturerCode', 'minFileVersion', 'maxFileVersion',
  'minHardwareVersion', 'maxHardwareVersion', 'size', 'name', 'integrity',
]);

const BUTTON_PIDS = new Set(['TS0041', 'TS0042', 'TS0043', 'TS0044', 'TS004F', 'TS0215A']);
const COVER_PIDS = new Set(['TS130F']);
const errors = [];
const warnings = [];

function add(list, msg) { list.push(msg); }

function loadSsot() {
  try {
    return JSON.parse(fs.readFileSync(SSOT_PATH, 'utf8'));
  } catch {
    return { coveredDriversExpected: [], safety: { wakeInstructionRequiredFor: [] } };
  }
}

function listDrivers() {
  return fs.readdirSync(DRIVERS).filter((id) => {
    const dir = path.join(DRIVERS, id);
    return fs.statSync(dir).isDirectory() && !id.startsWith('.');
  });
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function otaPath(driverId, name) {
  return path.join(DRIVERS, driverId, 'assets', 'firmware', name);
}

function legacyPath(driverId, name) {
  return path.join(DRIVERS, driverId, name);
}

function parseHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 56 || buf.readUInt32LE(0) !== OTA_MAGIC) return null;
  return {
    headerVersion: buf.readUInt16LE(4),
    headerLength: buf.readUInt16LE(6),
    fieldControl: buf.readUInt16LE(8),
    manufacturerCode: buf.readUInt16LE(10),
    imageType: buf.readUInt16LE(12),
    fileVersion: buf.readUInt32LE(14),
    totalImageSize: buf.readUInt32LE(52),
  };
}

function checkAllowedKeys(obj, allowed, label) {
  if (!obj || typeof obj !== 'object') return;
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      add(errors, `${label}: unexpected key "${k}" (homey-lib 3.2.0 additionalProperties: false)`);
    }
  }
}

function isValidUint32(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xFFFFFFFF;
}

function checkRange(minVal, maxVal, minName, maxName, label) {
  if (minVal !== undefined && !isValidUint32(minVal)) {
    add(errors, `${label}: invalid ${minName} (${minVal})`);
  }
  if (maxVal !== undefined && !isValidUint32(maxVal)) {
    add(errors, `${label}: invalid ${maxName} (${maxVal})`);
  }
  if (minVal !== undefined && maxVal !== undefined && isValidUint32(minVal) && isValidUint32(maxVal) && minVal > maxVal) {
    add(errors, `${label}: ${minName} (${minVal}) > ${maxName} (${maxVal})`);
  }
}

function collectFirmwareMeta(driverId) {
  const compose = readJson(path.join(DRIVERS, driverId, 'driver.compose.json')) || {};
  const fwCompose = readJson(path.join(DRIVERS, driverId, 'driver.firmware.compose.json')) || {};
  const updates = []
    .concat((compose.firmwareUpdates && compose.firmwareUpdates.updates) || [])
    .concat(fwCompose.updates || []);
  const wakeInstruction = fwCompose.wakeInstruction
    || compose.firmwareUpdates?.wakeInstruction
    || null;
  const blocks = [];
  if (compose.firmwareUpdates) blocks.push(compose.firmwareUpdates);
  if (Object.keys(fwCompose).length) blocks.push(fwCompose);
  return { compose, fwCompose, updates, wakeInstruction, blocks };
}

function main() {
  const ssot = loadSsot();
  const drivers = listDrivers();
  const claimedBins = new Set();
  const covered = [];
  const updateCount = { drivers: 0, updates: 0, files: 0 };

  for (const driverId of drivers) {
    const { compose, fwCompose, updates, wakeInstruction, blocks } = collectFirmwareMeta(driverId);
    for (const blk of blocks) {
      checkAllowedKeys(blk, ALLOWED_FW_KEYS, `${driverId}.firmwareUpdates`);
    }
    if (!updates.length) {
      if (compose.firmwareUpdates || Object.keys(fwCompose || {}).length) {
        add(errors, `${driverId}: firmwareUpdates/wake without updates[] (Homey schema)`);
      }
      continue;
    }
    covered.push(driverId);
    updateCount.drivers += 1;
    updateCount.updates += updates.length;

    const mfrsExact = new Set((compose.zigbee && compose.zigbee.manufacturerName) || []);
    const pids = new Set((compose.zigbee && compose.zigbee.productId) || []);

    const isBattery = Array.isArray(compose.energy?.batteries) && compose.energy.batteries.length > 0;
    const wakeNeed = isBattery || (ssot.safety?.wakeInstructionRequiredFor || []).includes(driverId);
    if (wakeNeed && !(wakeInstruction && (wakeInstruction.en || typeof wakeInstruction === 'string'))) {
      add(errors, `${driverId}: sleepy/battery OTA driver missing wakeInstruction (Homey Device Updates)`);
    }

    for (let uIdx = 0; uIdx < updates.length; uIdx++) {
      const update = updates[uIdx];
      checkAllowedKeys(update, ALLOWED_UPDATE_KEYS, `${driverId}.updates[${uIdx}]`);
      const device = update.device || {};
      checkAllowedKeys(device, ALLOWED_DEVICE_KEYS, `${driverId}.updates[${uIdx}].device`);
      const mfrList = [].concat(device.manufacturerName || []);
      const pidList = [].concat(device.productId || []);
      if (!mfrList.length) add(errors, `${driverId}: OTA update missing device.manufacturerName`);
      if (!pidList.length) add(errors, `${driverId}: OTA update missing device.productId (sacred couple)`);

      for (const m of mfrList) {
        if (!mfrsExact.has(String(m))) {
          add(errors, `${driverId}: OTA mfr ${m} does not match driver zigbee.manufacturerName (exact case required by homey-lib 3.2.0)`);
        }
      }
      for (const p of pidList) {
        if (!pids.has(p)) add(errors, `${driverId}: OTA productId ${p} not in driver zigbee.productId`);
      }

      if (!update.changelog || !(update.changelog.en || typeof update.changelog === 'string')) {
        add(errors, `${driverId}: OTA update missing changelog.en`);
      }

      if (!Array.isArray(update.files) || update.files.length === 0) {
        add(errors, `${driverId}: OTA update[${uIdx}].files must include at least one file`);
        continue;
      }

      const fileName = ((update.files || [])[0] || {}).name;
      const imageHint = String(fileName || '').toLowerCase();
      const advertised = new Set(pidList);
      if (/plug|breaker/.test(imageHint)) {
        const bad = [...advertised].filter((p) => BUTTON_PIDS.has(p) || COVER_PIDS.has(p));
        if (bad.length) add(errors, `${driverId}: plug/breaker image advertises ${bad.join(',')} (brick risk)`);
      }

      const seenFileIds = new Set();
      for (let fIdx = 0; fIdx < update.files.length; fIdx++) {
        const f = update.files[fIdx];
        updateCount.files += 1;
        checkAllowedKeys(f, ALLOWED_FILE_KEYS, `${driverId}.updates[${uIdx}].files[${fIdx}]`);

        if (typeof f.name !== 'string' || !f.name || path.basename(f.name) !== f.name || /[\\/]/.test(f.name)) {
          add(errors, `${driverId}: file name cannot include (sub)directories (${f.name})`);
          continue;
        }
        // WHY(P2508): never ship Koenkk pvvx community replacements as Homey Device Updates
        if (/pvvx|TS0201W\.zigbee|ZG223Z\.zigbee/i.test(String(f.name || ''))) {
          add(errors, `${driverId}: pvvx/community OTA image forbidden (${f.name})`);
        }

        if (typeof f.integrity !== 'string' || !INTEGRITY_RE.test(f.integrity)) {
          add(errors, `${driverId}: ${f.name} invalid integrity format`);
        }

        checkRange(f.minFileVersion, f.maxFileVersion, 'minFileVersion', 'maxFileVersion', `${driverId}/${f.name}`);
        checkRange(f.minHardwareVersion, f.maxHardwareVersion, 'minHardwareVersion', 'maxHardwareVersion', `${driverId}/${f.name}`);

        const fid = `${f.manufacturerCode}-${f.imageType}-${f.fileVersion}`;
        if (seenFileIds.has(fid)) {
          add(errors, `${driverId}: duplicate file entry (${fid}) in updates[${uIdx}]`);
        }
        seenFileIds.add(fid);

        const dest = otaPath(driverId, f.name);
        const legacy = legacyPath(driverId, f.name);
        claimedBins.add(path.normalize(dest));
        if (!fs.existsSync(dest)) {
          if (fs.existsSync(legacy)) {
            add(errors, `${driverId}: ${f.name} is in the driver root; Homey looks in assets/firmware/`);
          } else {
            add(errors, `${driverId}: missing assets/firmware/${f.name}`);
          }
          continue;
        }
        const buf = fs.readFileSync(dest);
        const [algo, hex] = String(f.integrity || '').split(':');
        if (algo && hex && INTEGRITY_RE.test(f.integrity)) {
          try {
            const actual = crypto.createHash(algo).update(buf).digest('hex');
            if (actual !== hex.toLowerCase()) add(errors, `${driverId}: ${f.name} ${algo} mismatch`);
          } catch {
            add(errors, `${driverId}: ${f.name} unsupported integrity algo ${algo}`);
          }
        }
        if (Number(f.size) !== buf.length) add(errors, `${driverId}: ${f.name} size ${buf.length} != ${f.size}`);
        const header = parseHeader(buf);
        if (!header) add(errors, `${driverId}: ${f.name} missing OTA magic 0x0BEEF11E`);
        else {
          if (header.headerVersion !== OTA_HEADER_VERSION) {
            add(errors, `${driverId}: ${f.name} unsupported OTA headerVersion 0x${header.headerVersion.toString(16)}`);
          }
          if (header.headerLength < 56 || header.headerLength > header.totalImageSize) {
            add(errors, `${driverId}: ${f.name} invalid OTA headerLength ${header.headerLength}`);
          }
          if (header.totalImageSize !== buf.length) {
            add(errors, `${driverId}: ${f.name} totalImageSize ${header.totalImageSize} != file size ${buf.length}`);
          }
          if (header.manufacturerCode !== f.manufacturerCode) add(errors, `${driverId}: header mfr ${header.manufacturerCode} != ${f.manufacturerCode}`);
          if (header.imageType !== f.imageType) add(errors, `${driverId}: header imageType ${header.imageType} != ${f.imageType}`);
          if (header.fileVersion !== f.fileVersion) add(errors, `${driverId}: header fileVersion ${header.fileVersion} != ${f.fileVersion}`);
        }
      }
    }
  }

  for (const driverId of drivers) {
    for (const rel of ['assets/firmware', '.']) {
      const dir = path.join(DRIVERS, driverId, rel);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (!FW_EXT.test(name)) continue;
        const full = path.normalize(path.join(dir, name));
        if (rel === '.' && !claimedBins.has(path.normalize(otaPath(driverId, name)))) {
          add(warnings, `${driverId}: orphan OTA file at driver root (${name})`);
        }
        if (rel === 'assets/firmware' && !claimedBins.has(full)) {
          add(errors, `${driverId}: orphan OTA file in assets/firmware (${name})`);
        }
      }
    }
  }

  const expected = ssot.coveredDriversExpected || [];
  const missingExpected = expected.filter((id) => !covered.includes(id));
  for (const id of missingExpected) {
    add(warnings, `SSOT expected OTA driver missing coverage: ${id}`);
  }

  const report = {
    timestamp: new Date().toISOString(),
    patch: 'P3722',
    homeyLibSchema: '3.2.0',
    news: ssot._meta?.news || 'https://homey.app/en-fr/news/introducing-device-updates/',
    errors: errors.length,
    warnings: warnings.length,
    errorDetails: errors,
    warningDetails: warnings,
    coverage: {
      driversWithOta: covered.sort(),
      updateCount,
      expectedMissing: missingExpected,
      expectedHit: expected.filter((id) => covered.includes(id)),
      expectedTotal: expected.length,
      coveragePct: expected.length
        ? Math.round((expected.filter((id) => covered.includes(id)).length / expected.length) * 100)
        : 100,
    },
  };

  const stateDir = path.join(ROOT, '.github', 'state');
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'firmware-updates-gate.json'), `${JSON.stringify(report, null, 2)}\n`);
  } catch { /* ignore */ }

  if (JSON_MODE) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('===============================================');
    console.log('  Firmware / Device Updates gate (P194/P2359/P2508/P3722)');
    console.log('===============================================');
    if (COVERAGE) {
      console.log(`  Coverage: ${report.coverage.coveragePct}% SSOT (${report.coverage.expectedHit.length}/${report.coverage.expectedTotal})`);
      console.log(`  Drivers with OTA: ${covered.length} | updates: ${updateCount.updates} | files: ${updateCount.files}`);
    }
    for (const w of warnings) console.log(`  ~ ${w}`);
    if (errors.length) {
      for (const e of errors) console.log(`  X ${e}`);
      console.log(`\nFAILED: ${errors.length}`);
    } else console.log('  OK firmwareUpdates paths, headers, wakeInstruction, homey-lib 3.2.0 schema OK');
  }
  if (errors.length) process.exit(1);
}

main();

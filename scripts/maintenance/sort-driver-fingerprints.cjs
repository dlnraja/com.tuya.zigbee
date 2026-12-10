#!/usr/bin/env node
'use strict';
/**
 * GH#682: Deterministic case-insensitive sort + exact deduplication for
 * zigbee.manufacturerName in drivers/<id>/driver.compose.json (and matching
 * app.json entry). Preserves all case variants (Homey SDK3 Zigbee matching is
 * case-sensitive).
 *
 * Usage:
 *   node scripts/maintenance/sort-driver-fingerprints.cjs --check [--driver=<id>]
 *   node scripts/maintenance/sort-driver-fingerprints.cjs --write [--driver=<id>]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function sortUnique(arr) {
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    if (!seen.has(x)) {
      seen.add(x);
      out.push(x);
    }
  }
  out.sort((a, b) => {
    const la = String(a).toLowerCase();
    const lb = String(b).toLowerCase();
    if (la < lb) { return -1; }
    if (la > lb) { return 1; }
    if (a < b) { return -1; }
    if (a > b) { return 1; }
    return 0;
  });
  return out;
}

function run(argv) {
  const write = argv.includes('--write');
  const driverArg = (argv.find((a) => a.startsWith('--driver=')) || '').split('=')[1] || null;
  const driversDir = path.join(ROOT, 'drivers');
  const ids = driverArg
    ? [driverArg]
    : fs.readdirSync(driversDir).filter((d) => fs.existsSync(path.join(driversDir, d, 'driver.compose.json')));

  const appPath = path.join(ROOT, 'app.json');
  const appRaw = fs.readFileSync(appPath, 'utf8');
  const app = JSON.parse(appRaw);
  const appById = new Map((app.drivers || []).map((d) => [d.id, d]));

  let changed = 0;
  for (const id of ids) {
    const composePath = path.join(driversDir, id, 'driver.compose.json');
    if (!fs.existsSync(composePath)) { continue; }
    const doc = JSON.parse(fs.readFileSync(composePath, 'utf8'));
    const mfrs = doc.zigbee && doc.zigbee.manufacturerName;
    if (!Array.isArray(mfrs) || mfrs.length < 2) { continue; }
    const next = sortUnique(mfrs);
    if (JSON.stringify(mfrs) === JSON.stringify(next)) { continue; }
    changed++;
    if (write) {
      doc.zigbee.manufacturerName = next;
      fs.writeFileSync(composePath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
      const appDrv = appById.get(id);
      if (appDrv && appDrv.zigbee && Array.isArray(appDrv.zigbee.manufacturerName)) {
        appDrv.zigbee.manufacturerName = sortUnique(appDrv.zigbee.manufacturerName);
      }
    }
  }

  if (write && changed > 0) {
    const isMinified = !appRaw.includes('\n  "drivers"');
    fs.writeFileSync(appPath, isMinified ? JSON.stringify(app) : `${JSON.stringify(app, null, 2)}\n`, 'utf8');
  }
  console.log(`[sort-driver-fingerprints] ${write ? 'updated' : 'unsorted'} drivers: ${changed} / ${ids.length}`);
  return !write && changed > 0 ? 1 : 0;
}

if (require.main === module) {
  process.exitCode = run(process.argv.slice(2));
}
module.exports = { sortUnique, run };
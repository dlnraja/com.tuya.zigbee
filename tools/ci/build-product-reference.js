#!/usr/bin/env node
'use strict';
/**
 * build-product-reference.js (v9.0.375)
 * Builds data/product-reference.json: the merged product database used for
 * battery-type-aware curves, energy estimation and device identification.
 *
 * Sources (all LOCAL, free — no API, no cost):
 *   - data/blakadder/devices.json        (vendor, model, title, category, page)
 *   - data/mfs_db.json                   (driver routing, modelIds)
 *   - drivers/<id>/driver.compose.json   (energy.batteries, class)
 *   - data/community-sync/all-enriched.json (deviceType, capabilities)
 *   - data/energy-consumption-reference.json (nominal/standby W, typical battery)
 *
 * Image URLs are CANDIDATES (public CDN patterns, never fetched at build):
 *   - zigbee.blakadder.com device page
 *   - zigbee2mqtt.io images
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const load = (p, fb) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8')); } catch { return fb; } };

const blakadder = load('data/blakadder/devices.json', []);
const mfsDb = load('data/mfs_db.json', {});
const enriched = load('data/community-sync/all-enriched.json', []);
const energyRef = load('data/energy-consumption-reference.json', { drivers: {}, classes: {} });

// Sortie précédente : sert de fallback pour PRÉSERVER l'enrichissement
// (vendor/model/title/productPage/imageCandidates/variants) quand une source
// locale est absente — ex. data/blakadder/devices.json n'est pas tracké en git
// et manque donc sur les runners CI (régression housekeeping 2026-08-03).
const prevRef = load('data/product-reference.json', { reference: {} }).reference || {};
// Champs d'enrichissement préservés ; le routage (driverId, modelIds, batteries,
// energy, deviceClass) est toujours recalculé à frais.
const ENRICHED_FIELDS = ['vendor', 'model', 'title', 'category', 'description', 'productPage', 'imageCandidates', 'capabilities'];
const isEmpty = (v) => v == null || (Array.isArray(v) && v.length === 0);
// Index insensible à la casse (les clés de l'ancien fichier peuvent différer)
const prevByLc = new Map();
for (const [k, v] of Object.entries(prevRef)) {prevByLc.set(String(k).toLowerCase(), v);}

// Index blakadder par empreinte zigbee
const byMfr = new Map();
const blakArr = Array.isArray(blakadder) ? blakadder : Object.values(blakadder);
for (const dev of blakArr) {
  for (const zm of dev.zigbeeModels || []) {
    if (String(zm).startsWith('_')) {
      byMfr.set(String(zm).toLowerCase(), dev);
    }
  }
}

// Index enrichi par mfr
const enrichedByMfr = new Map();
const enrArr = Array.isArray(enriched) ? enriched : (enriched.devices || []);
for (const e of enrArr) {
  if (e.mfr) {enrichedByMfr.set(String(e.mfr).toLowerCase(), e);}
}

// Batteries + classe par driver (compose)
const driverInfo = new Map();
for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
  const p = path.join(ROOT, 'drivers', d, 'driver.compose.json');
  if (!fs.existsSync(p)) {continue;}
  try {
    const c = JSON.parse(fs.readFileSync(p, 'utf8'));
    driverInfo.set(d, {
      class: c.class || null,
      batteries: c.energy?.batteries || [],
      name: c.name?.en || d,
    });
  } catch { /* ignore */ }
}

// Rassemble toutes les empreintes connues (mfs_db + blakadder + drivers)
const allMfrs = new Set([...Object.keys(mfsDb), ...byMfr.keys()]);
for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
  const p = path.join(ROOT, 'drivers', d, 'driver.compose.json');
  if (!fs.existsSync(p)) {continue;}
  try {
    for (const m of (JSON.parse(fs.readFileSync(p, 'utf8')).zigbee?.manufacturerName || [])) {
      allMfrs.add(m);
    }
  } catch { /* ignore */ }
}

// Index mfr → driver depuis les composes (fallback quand mfs_db est incomplet)
const composeClaims = new Map(); // mfrLower -> Set<driverId>
for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
  const p = path.join(ROOT, 'drivers', d, 'driver.compose.json');
  if (!fs.existsSync(p)) {continue;}
  try {
    for (const m of (JSON.parse(fs.readFileSync(p, 'utf8')).zigbee?.manufacturerName || [])) {
      const lc = String(m).toLowerCase();
      if (!composeClaims.has(lc)) {composeClaims.set(lc, new Set());}
      composeClaims.get(lc).add(d);
    }
  } catch { /* ignore */ }
}

// WHY(P3552 / GH#682): one canonical key per manufacturer, not one per case form.
// The compose matrices carry up to 4 case forms of the same mfr (pairing must match
// whatever case the device reports), so allMfrs used to hold e.g. _tze204_f91miyhj,
// _TZE204_F91MIYHJ, _TZE204_f91miyhj and _tze204_F91MIYHJ as 4 separate keys with
// byte-identical content (16,811 keys for 4,334 real manufacturers). Consumers do
// case-insensitive lookups, so the extra keys are pure duplication. The canonical
// form is the wire-string style `_PREFIX_suffix` (uppercase prefix, lowercase
// suffix, e.g. _TZE204_f91miyhj) when present, else the first form sorted.
// Routing data (modelIds, driverId) is UNIONED across the forms: case forms can
// disagree (2,525 groups differ on modelIds, 60 on driverId) because each form was
// built from a different source snapshot, so picking one form would lose data.
const CANONICAL_RE = /^_[A-Z0-9]+_[a-z0-9]+$/;
const formsByLc = new Map(); // lc -> [forms in first-seen order]
for (const mfr of allMfrs) {
  const lc = String(mfr).toLowerCase();
  if (!formsByLc.has(lc)) {formsByLc.set(lc, []);}
  if (!formsByLc.get(lc).includes(mfr)) {formsByLc.get(lc).push(mfr);}
}
function canonicalForm(forms) {
  const wire = forms.filter((f) => CANONICAL_RE.test(f));
  if (wire.length === 1) {return wire[0];}
  if (wire.length > 1) {return wire.slice().sort()[0];}
  return forms.slice().sort()[0];
}
let driverConflicts = 0;
const reference = {};
let withBlak = 0, withBatteries = 0, withEnergy = 0;
for (const [lc, forms] of formsByLc) {
  if (!/^_t[zy][a-z0-9]{4,}_/i.test(lc) && !lc.startsWith('_ty')) {continue;}
  const mfr = canonicalForm(forms);

  // Merge the mfs_db rows of every case form (union, canonical form first).
  const entry = {};
  const modelIdSet = new Set();
  const driverIds = new Set();
  let source = null;
  for (const form of [mfr, ...forms.filter((f) => f !== mfr)]) {
    const row = mfsDb[form] || mfsDb[String(form).toLowerCase()] || {};
    for (const pid of (row.modelIds || (row.pid ? [row.pid] : []) || [])) {modelIdSet.add(pid);}
    if (row.driverId) {driverIds.add(row.driverId);}
    if (!source && row.source) {source = row.source;}
    if (!entry.driverId && row.driverId) {entry.driverId = row.driverId;}
  }
  if (driverIds.size > 1) {driverConflicts++;}
  const modelIds = [...modelIdSet].sort();
  entry.modelIds = modelIds.length ? modelIds : null;
  entry.source = source;
  // driverId : mfs_db prioritaire ; sinon le seul driver qui revendique le mfr
  let driverId = entry.driverId || null;
  if (!driverId) {
    const claims = composeClaims.get(lc);
    if (claims && claims.size === 1) {driverId = [...claims][0];}
  }
  const blak = byMfr.get(lc) || null;
  const enr = enrichedByMfr.get(lc) || null;
  const drv = driverId ? driverInfo.get(driverId) : null;

  const batteries = drv?.batteries?.length
    ? drv.batteries
    : (energyRef.drivers?.[driverId]?.batteryTypical ? [energyRef.drivers[driverId].batteryTypical] : []);

  const slug = blak?.slug || null;
  const model = blak?.model || null;
  reference[mfr] = {
    driverId,
    modelIds: entry.modelIds,
    vendor: blak?.vendor || null,
    model,
    title: blak?.title || null,
    category: blak?.category || enr?.deviceType || null,
    description: enr?.description || blak?.title || null,
    productPage: blak?.url ? `https://zigbee.blakadder.com${blak.url}` : null,
    imageCandidates: [
      slug ? `https://zigbee.blakadder.com/assets/images/devices/${slug.replace(/-html$/, '')}.jpg` : null,
      model ? `https://www.zigbee2mqtt.io/images/devices/${model}.jpg` : null,
    ].filter(Boolean),
    batteries,
    batteryTypical: batteries[0] || energyRef.drivers?.[driverId]?.batteryTypical || null,
    energy: energyRef.drivers?.[driverId]
      ? { nominalW: energyRef.drivers[driverId].nominalW ?? null, standbyW: energyRef.drivers[driverId].standbyW ?? null }
      : (energyRef.classes?.[drv?.class] || null),
    deviceClass: drv?.class || null,
    capabilities: enr?.capabilities || null,
    source: entry.source || (blak ? 'blakadder' : null),
  };
  // Préserve l'enrichissement existant quand la régénération ne peut pas le
  // reproduire (source blakadder absente ou empreinte absente du crawl).
  const prev = prevByLc.get(lc) || null;
  if (prev) {
    for (const f of ENRICHED_FIELDS) {
      if (isEmpty(reference[mfr][f]) && !isEmpty(prev[f])) {reference[mfr][f] = prev[f];}
    }
  }
  if (blak) {withBlak++;}
  if (batteries.length) {withBatteries++;}
  if (reference[mfr].energy) {withEnergy++;}
}

// Variantes : regroupe les empreintes pointant vers le même produit blakadder
const variantGroups = {};
for (const [mfr, info] of Object.entries(reference)) {
  const key = info.productPage || `${info.vendor}|${info.model}`;
  if (!key || key === '|') {continue;}
  variantGroups[key] = variantGroups[key] || [];
  variantGroups[key].push(mfr);
}
for (const group of Object.values(variantGroups)) {
  if (group.length < 2 || group.length > 60) {continue;} // cap: évite l'explosion O(n²)
  for (const mfr of group) {
    reference[mfr].variants = group.filter(m => m !== mfr).slice(0, 60);
  }
}

const OUT = path.join(ROOT, 'data', 'product-reference.json');
fs.writeFileSync(OUT, JSON.stringify({
  generated: new Date().toISOString(),
  count: Object.keys(reference).length,
  reference,
}, null, 1));
console.log(`[product-reference] ${Object.keys(reference).length} empreintes (1 cle canonique / fabricant) | blakadder: ${withBlak} | batteries: ${withBatteries} | énergie: ${withEnergy} | groupes de variants: ${Object.values(variantGroups).filter(g => g.length > 1).length} | conflits driver inter-casses: ${driverConflicts} (P3552 / GH#682, a resoudre en W4)`);

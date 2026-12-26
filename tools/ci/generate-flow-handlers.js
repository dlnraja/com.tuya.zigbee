#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * generate-flow-handlers.js
 * =============================================================================
 * Auto-generates `registerRunListener` blocks for drivers whose `driver.flow.compose.json`
 * declares action/condition cards but whose `driver.js` is empty (or previously generated).
 *
 * Strategy:
 *   1. Scan all drivers/.../driver.flow.compose.json
 *   2. For each, if driver.js is < 200 bytes (or --regenerate on an auto-generated driver.js)
 *      AND flow file has actions/conditions, generate registerRunListener blocks matching the card IDs.
 *   3. Action handlers invoke `triggerCapabilityListener` (NOT `setCapabilityValue`) so Homey SDK3
 *      actually runs the device capability listener and transmits the Zigbee command.
 *   4. Dry-run by default; use --apply to write.
 *
 * Usage:
 *   node tools/ci/generate-flow-handlers.js                          # dry-run
 *   node tools/ci/generate-flow-handlers.js --apply                  # write empty driver.js files
 *   node tools/ci/generate-flow-handlers.js --regenerate --apply     # update auto-generated driver.js files
 *   node tools/ci/generate-flow-handlers.js --driver=switch_1_gang   # single driver
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DRIVERS = path.join(ROOT, 'drivers');

const ARGS = process.argv.slice(2);
const APPLY = ARGS.includes('--apply');
const REGENERATE = ARGS.includes('--regenerate');
const SINGLE = (ARGS.find((a) => a.startsWith('--driver=')) || '').split('=')[1] || null;
const VERBOSE = ARGS.includes('--verbose') || ARGS.includes('-v');
const PREVIEW = ARGS.includes('--preview');

/**
 * Strip 5-char hex deduplication suffixes (e.g. _1a06d) from flow card IDs for pattern matching.
 */
function normalizeCardId(id) {
  return String(id || '').replace(/_[0-9a-f]{5}(?=_|$)/g, '');
}

/**
 * Normalize brightness/dim arg (0..100 % or 0..1) into Homey `dim` (0..1).
 */
function normalizeDimValue(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) { return null; }
  return Math.max(0, Math.min(1, n > 1 ? n / 100 : n));
}

/**
 * Normalize color temperature arg (2700..6500 K or 0..1) into Homey `light_temperature` (0=cool..1=warm).
 */
function normalizeColorTemperatureValue(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) { return null; }
  return Math.max(0, Math.min(1, n > 1 ? (6500 - n) / (6500 - 2700) : n));
}

/**
 * Convert #RRGGBB hex string into Homey { hue, saturation } in 0..1.
 */
function hexToHomeyHS(hex) {
  const m = String(hex || '').trim().match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) { return null; }
  const r = parseInt(m[1], 16) / 255;
  const g = parseInt(m[2], 16) / 255;
  const b = parseInt(m[3], 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) { h = ((g - b) / d + (g < b ? 6 : 0)) / 6; }
    else if (max === g) { h = ((b - r) / d + 2) / 6; }
    else { h = ((r - g) / d + 4) / 6; }
  }
  const s = max === 0 ? 0 : d / max;
  return { hue: Math.max(0, Math.min(1, h)), saturation: Math.max(0, Math.min(1, s)) };
}

/**
 * Map a flow card ID + args -> capability setter/getter.
 * Returns { capability, op, value, argName, scale, type } or null if can't infer.
 */
function inferCard(card) {
  const rawId = card.id || '';
  const id = normalizeCardId(rawId);
  const args = card.args || [];

  // Contact / door / window open state (never map to onoff) - FIRST
  if (/alarm_contact_active|contact_open|is_open|door.*open|window.*open|sensor_opened/.test(id)
      && !/turn_on|set_/.test(id)) {
    return { capability: 'alarm_contact', value: true, type: 'condition' };
  }
  if (/is_closed|contact_closed|door.*closed|window.*closed/.test(id) && !/set_/.test(id)) {
    return { capability: 'alarm_contact', value: false, type: 'condition' };
  }
  if (/tamper_active|alarm_tamper|tamper_true/.test(id)) {
    return { capability: 'alarm_tamper', value: true, type: 'condition' };
  }
  // is_on / is_off (switches) before turn_on/off action heuristics
  if (/_is_on$|^is_on$/.test(id)) {
    return { capability: 'onoff', value: true, type: 'condition' };
  }
  if (/_is_off$|^is_off$/.test(id)) {
    return { capability: 'onoff', value: false, type: 'condition' };
  }
  // Reset alarm action (must be matched before generic set_\w+ so "reset_alarm" does not match "set_alarm")
  if (/(?:^|_)reset_alarm$/i.test(id)) {
    return { capability: 'alarm_reset', value: false, type: 'action' };
  }
  // Cover open / close
  if (/move_open|_open$|open_cover|cover_open/i.test(id) && !/is_open|contact|door|window/.test(id)) {
    return { capability: 'windowcoverings_set', value: 1, type: 'action' };
  }
  if (/move_close|_close$|close_cover|cover_close/i.test(id) && !/is_closed|contact|door|window/.test(id)) {
    return { capability: 'windowcoverings_set', value: 0, type: 'action' };
  }
  // Child lock
  if (/enable_child_lock|child_lock_on|lock_child/i.test(id)) {
    return { capability: 'child_lock', value: true, type: 'action' };
  }
  if (/disable_child_lock|child_lock_off|unlock_child/i.test(id)) {
    return { capability: 'child_lock', value: false, type: 'action' };
  }
  // Per-gang on/off (wifi multi-channel)
  const gangOn = id.match(/turn_on_gang(\d+)/i);
  if (gangOn) {
    const g = Number(gangOn[1]);
    return { capability: g <= 1 ? 'onoff' : `onoff.${g}`, value: true, type: 'action' };
  }
  const gangOff = id.match(/turn_off_gang(\d+)/i);
  if (gangOff) {
    const g = Number(gangOff[1]);
    return { capability: g <= 1 ? 'onoff' : `onoff.${g}`, value: false, type: 'action' };
  }
  const gangToggle = id.match(/toggle_gang(\d+)/i);
  if (gangToggle) {
    const g = Number(gangToggle[1]);
    return { capability: g <= 1 ? 'onoff' : `onoff.${g}`, value: 'toggle', type: 'action' };
  }
  // Lock / unlock
  if (/_lock$|^lock_/i.test(id) && !/child_lock|unlock/.test(id)) {
    return { capability: 'locked', value: true, type: 'action' };
  }
  if (/unlock/i.test(id)) {
    return { capability: 'locked', value: false, type: 'action' };
  }
  // Feed / button press actions
  if (/_feed$|manual_feed|press_button/i.test(id)) {
    return { capability: 'button', value: true, type: 'action' };
  }
  // Alarm capability conditions
  if (/alarm_smoke_active|smoke_detected/.test(id)) {
    return { capability: 'alarm_smoke', value: true, type: 'condition' };
  }
  if (/alarm_water_active|water_detected|leak_detected/.test(id)) {
    return { capability: 'alarm_water', value: true, type: 'condition' };
  }
  if (/alarm_motion_active|has_presence|has_motion|motion_detected/.test(id)) {
    return { capability: 'alarm_motion', value: true, type: 'condition' };
  }
  if (/contact_open|door_open|window_open/.test(id) && !/turn_on|set_/.test(id)) {
    return { capability: 'alarm_contact', value: true, type: 'condition' };
  }
  // turn_on / turn_off / toggle
  if (/turn_on|turn-on|_turn_on$/i.test(id) && !/on_gang|on_switch|on_button|contact|alarm|tamper|is_on|is_off|is_open|is_closed/.test(id)) {
    return { capability: 'onoff', value: true, type: 'action' };
  }
  if (/turn_off|turn-off|_turn_off$/i.test(id) && !/off_gang|off_switch|off_button|contact|alarm|tamper|is_on|is_off|is_open|is_closed/.test(id)) {
    return { capability: 'onoff', value: false, type: 'action' };
  }
  if (/toggle/i.test(id) && !/contact|alarm|tamper/.test(id)) {
    return { capability: 'onoff', value: 'toggle', type: 'action' };
  }
  // Explicit set_* mappings using real Homey SDK3 capability names & scales
  if (/(?:^|_)set_(?:brightness|dim)$/i.test(id) && args.length > 0) {
    return { capability: 'dim', value: 'args', argName: args[0].name, scale: 'percent01', type: 'action' };
  }
  if (/(?:^|_)set_color_temperature$/i.test(id) && args.length > 0) {
    return { capability: 'light_temperature', value: 'args', argName: args[0].name, scale: 'kelvin01', type: 'action' };
  }
  if (/(?:^|_)set_color$/i.test(id) && args.length > 0) {
    return { capability: 'light_color_hex', value: 'args', argName: args[0].name, scale: 'hex_hs', type: 'action' };
  }
  if (/(?:^|_)set_(?:target_)?temperature$/i.test(id) && args.length > 0) {
    return { capability: 'target_temperature', value: 'args', argName: args[0].name, type: 'action' };
  }
  if (/(?:^|_)set_mode$/i.test(id) && args.length > 0) {
    return { capability: 'thermostat_mode', value: 'args', argName: args[0].name, type: 'action' };
  }
  if (/(?:^|_)set_position$/i.test(id) && args.length > 0) {
    return { capability: 'windowcoverings_set', value: 'args', argName: args[0].name, scale: 'percent01', type: 'action' };
  }
  // Generic set_<cap> (only when card actually declares an argument, and bounded by word start)
  const setMatch = id.match(/(?:^|_)set_(\w+)$/);
  if (setMatch && args.length > 0) {
    return { capability: setMatch[1], value: 'args', argName: args[0].name, type: 'action' };
  }
  // X_above / X_below
  const aboveBelow = id.match(/^(.+?)_(above|below|over|under)$/);
  if (aboveBelow) {
    return {
      capability: aboveBelow[1], op: aboveBelow[2] === 'above' || aboveBelow[2] === 'over' ? '>=' : '<=',
      value: 'args', type: 'condition',
    };
  }
  // battery / temperature / humidity / measure_X_changed
  const measureMatch = id.match(/^(measure_)?(\w+?)_(above|below|over|under|changed|low)$/);
  if (measureMatch) {
    const cap = measureMatch[1] ? `measure_${measureMatch[2]}` : measureMatch[2];
    return { capability: cap, type: 'condition' };
  }
  return null;
}

function pushTriggerCall(lines, cap, valExpr) {
  lines.push(`        if (typeof args.device.hasCapability === 'function' && !args.device.hasCapability('${cap}')) { return false; }`);
  lines.push(`        if (typeof args.device.triggerCapabilityListener === 'function') {`);
  lines.push(`          await args.device.triggerCapabilityListener('${cap}', ${valExpr}, {});`);
  lines.push(`        } else if (typeof args.device.setCapabilityValue === 'function') {`);
  lines.push(`          await args.device.setCapabilityValue('${cap}', ${valExpr});`);
  lines.push(`        }`);
}

function buildHandlers(flowData) {
  const lines = [];
  lines.push('      // === AUTO-GENERATED FLOW HANDLERS ===');
  lines.push('      // Generated by tools/ci/generate-flow-handlers.js');
  lines.push('      // Edit if you need custom behaviour.');
  lines.push('');

  // Conditions
  const conditions = flowData.conditions || [];
  for (const card of conditions) {
    const inferred = inferCard(card);
    const cardId = card.id;
    if (inferred && inferred.type !== 'condition') { continue; }
    if (inferred && inferred.capability) {
      const op = inferred.op || '===';
      const val = inferred.value === 'args' && (card.args || []).length > 0
        ? `args.${card.args[0].name}`
        : JSON.stringify(inferred.value !== undefined ? inferred.value : true);
      lines.push(`      this.homey.flow.getConditionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push('        if (!args.device) { return false; }');
      lines.push(`        return args.device.getCapabilityValue('${inferred.capability}') ${op} ${val};`);
      lines.push('      });');
    } else {
      lines.push(`      this.homey.flow.getConditionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push('        if (!args.device) { return false; }');
      lines.push(`        return true; // TODO: implement condition for ${cardId}`);
      lines.push('      });');
    }
  }

  // Actions
  const actions = flowData.actions || [];
  for (const card of actions) {
    const inferred = inferCard(card);
    const cardId = card.id;
    if (inferred && inferred.type !== 'action') { continue; }
    if (inferred && inferred.capability === 'alarm_reset') {
      lines.push(`      this.homey.flow.getActionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push('        if (!args.device) { return false; }');
      lines.push("        const caps = ['alarm_motion', 'alarm_contact', 'alarm_generic', 'alarm_tamper'];");
      lines.push('        for (const cap of caps) {');
      lines.push("          if (typeof args.device.hasCapability === 'function' && args.device.hasCapability(cap)) {");
      lines.push("            if (typeof args.device.setCapabilityValue === 'function') { await args.device.setCapabilityValue(cap, false); }");
      lines.push('          }');
      lines.push('        }');
      lines.push('        return true;');
      lines.push('      });');
    } else if (inferred && inferred.capability === 'light_color_hex') {
      const argExpr = `args.${inferred.argName || 'color'}`;
      lines.push(`      this.homey.flow.getActionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push('        if (!args.device) { return false; }');
      lines.push(`        const m = String(${argExpr} || '').trim().match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);`);
      lines.push('        if (!m) { return false; }');
      lines.push('        const r = parseInt(m[1], 16) / 255;');
      lines.push('        const g = parseInt(m[2], 16) / 255;');
      lines.push('        const b = parseInt(m[3], 16) / 255;');
      lines.push('        const max = Math.max(r, g, b);');
      lines.push('        const min = Math.min(r, g, b);');
      lines.push('        const d = max - min;');
      lines.push('        let h = 0;');
      lines.push('        if (d > 0) {');
      lines.push('          if (max === r) { h = ((g - b) / d + (g < b ? 6 : 0)) / 6; }');
      lines.push('          else if (max === g) { h = ((b - r) / d + 2) / 6; }');
      lines.push('          else { h = ((r - g) / d + 4) / 6; }');
      lines.push('        }');
      lines.push('        const s = max === 0 ? 0 : d / max;');
      lines.push("        if (typeof args.device.hasCapability !== 'function' || args.device.hasCapability('light_hue')) {");
      lines.push("          if (typeof args.device.triggerCapabilityListener === 'function') { await args.device.triggerCapabilityListener('light_hue', Math.max(0, Math.min(1, h)), {}); }");
      lines.push("          else if (typeof args.device.setCapabilityValue === 'function') { await args.device.setCapabilityValue('light_hue', Math.max(0, Math.min(1, h))); }");
      lines.push('        }');
      lines.push("        if (typeof args.device.hasCapability !== 'function' || args.device.hasCapability('light_saturation')) {");
      lines.push("          if (typeof args.device.triggerCapabilityListener === 'function') { await args.device.triggerCapabilityListener('light_saturation', Math.max(0, Math.min(1, s)), {}); }");
      lines.push("          else if (typeof args.device.setCapabilityValue === 'function') { await args.device.setCapabilityValue('light_saturation', Math.max(0, Math.min(1, s))); }");
      lines.push('        }');
      lines.push('        return true;');
      lines.push('      });');
    } else if (inferred && inferred.scale === 'percent01') {
      const argExpr = `args.${inferred.argName}`;
      lines.push(`      this.homey.flow.getActionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push('        if (!args.device) { return false; }');
      lines.push(`        const raw = Number(${argExpr});`);
      lines.push('        if (!Number.isFinite(raw)) { return false; }');
      lines.push('        const val = Math.max(0, Math.min(1, raw > 1 ? raw / 100 : raw));');
      pushTriggerCall(lines, inferred.capability, 'val');
      lines.push('        return true;');
      lines.push('      });');
    } else if (inferred && inferred.scale === 'kelvin01') {
      const argExpr = `args.${inferred.argName}`;
      lines.push(`      this.homey.flow.getActionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push('        if (!args.device) { return false; }');
      lines.push(`        const raw = Number(${argExpr});`);
      lines.push('        if (!Number.isFinite(raw)) { return false; }');
      lines.push('        const val = Math.max(0, Math.min(1, raw > 1 ? (6500 - raw) / (6500 - 2700) : raw));');
      pushTriggerCall(lines, inferred.capability, 'val');
      lines.push('        return true;');
      lines.push('      });');
    } else if (cardId === 'hvac_controller_set_fan_speed') {
      // P3701: hvac_controller has no 'fan_speed' capability; the device writes DP5 (fan enum).
      lines.push(`      this.homey.flow.getActionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push(`        if (!args.device) return false;`);
      lines.push(`        const dev = args.device;`);
      lines.push(`        if (typeof dev.setHvacFanSpeed === 'function') {`);
      lines.push(`          const ok = await dev.setHvacFanSpeed(args.fan_speed);`);
      lines.push(`          return ok !== false;`);
      lines.push(`        }`);
      lines.push(`        return false;`);
      lines.push(`      });`);
    } else if (inferred && inferred.capability && inferred.value !== 'toggle') {
      const val = inferred.value === 'args' && (card.args || []).length > 0
        ? `args.${card.args[0].name}`
        : JSON.stringify(inferred.value);
      lines.push(`      this.homey.flow.getActionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push('        if (!args.device) { return false; }');
      pushTriggerCall(lines, inferred.capability, val);
      lines.push('        return true;');
      lines.push('      });');
    } else if (inferred && inferred.value === 'toggle') {
      lines.push(`      this.homey.flow.getActionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push('        if (!args.device) { return false; }');
      lines.push(`        if (typeof args.device.hasCapability === 'function' && !args.device.hasCapability('${inferred.capability}')) { return false; }`);
      lines.push(`        const v = args.device.getCapabilityValue('${inferred.capability}');`);
      lines.push("        if (typeof args.device.triggerCapabilityListener === 'function') {");
      lines.push(`          await args.device.triggerCapabilityListener('${inferred.capability}', !v, {});`);
      lines.push("        } else if (typeof args.device.setCapabilityValue === 'function') {");
      lines.push(`          await args.device.setCapabilityValue('${inferred.capability}', !v);`);
      lines.push('        }');
      lines.push('        return true;');
      lines.push('      });');
    } else {
      lines.push(`      this.homey.flow.getActionCard('${cardId}')?.registerRunListener(async (args) => {`);
      lines.push('        if (!args.device) { return false; }');
      lines.push(`        this.log?.('[FLOW] Unmapped action ${cardId} - no-op');`);
      lines.push('        return true;');
      lines.push('      });');
    }
  }

  return lines.join('\n');
}

function generateDriver(driverName, flowData) {
  const className = driverName
    .split(/[_-]/)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join('') + 'Driver';
  const handlers = buildHandlers(flowData);
  return `// Auto-generated by tools/ci/generate-flow-handlers.js - review before commit.
'use strict';

const { Driver } = require('homey');

class ${className} extends Driver {

  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) { return; }
    this._flowCardsRegistered = true;

${handlers}
  }
}

module.exports = ${className};
`;
}

function processDriver(driverName) {
  const flowPath = path.join(DRIVERS, driverName, 'driver.flow.compose.json');
  const driverPath = path.join(DRIVERS, driverName, 'driver.js');
  if (!fs.existsSync(flowPath)) { return { skipped: true, reason: 'no flow compose' }; }
  if (!fs.existsSync(driverPath)) { return { skipped: true, reason: 'no driver.js' }; }
  const flowData = JSON.parse(fs.readFileSync(flowPath, 'utf8'));
  const driverJs = fs.readFileSync(driverPath, 'utf8');
  const isAutoGenerated = driverJs.includes('tools/ci/generate-flow-handlers.js');
  // Skip custom drivers unless regenerating previously auto-generated files
  if (!REGENERATE || !isAutoGenerated) {
    if (driverJs.includes('registerRunListener')) { return { skipped: true, reason: 'already has listener' }; }
    if (driverJs.length > 200) { return { skipped: true, reason: 'driver.js too large' }; }
  }
  const actions = (flowData.actions || []).length;
  const conditions = (flowData.conditions || []).length;
  if (actions === 0 && conditions === 0) { return { skipped: true, reason: 'no actions/conditions' }; }
  const generated = generateDriver(driverName, flowData);
  return { skipped: false, generated, actions, conditions };
}

function main() {
  const drivers = fs.readdirSync(DRIVERS).filter((d) => {
    try { return fs.statSync(path.join(DRIVERS, d)).isDirectory(); } catch (_err) { return false; }
  });
  let processed = 0;
  let skipped = 0;
  let errors = 0;
  const targets = SINGLE ? [SINGLE] : drivers;
  for (const d of targets) {
    try {
      const r = processDriver(d);
      if (r.skipped) {
        skipped++;
        if (VERBOSE) { console.log(`[SKIP] ${d}: ${r.reason}`); }
        continue;
      }
      if (PREVIEW) {
        console.log(`=== ${d} ===`);
        console.log(r.generated);
        console.log('');
        processed++;
        continue;
      }
      if (APPLY) {
        fs.writeFileSync(path.join(DRIVERS, d, 'driver.js'), r.generated);
        console.log(`[OK] ${d}: ${r.actions} actions / ${r.conditions} conditions - driver.js generated`);
      } else {
        console.log(`[DRY] ${d}: would generate ${r.actions} actions / ${r.conditions} conditions`);
      }
      processed++;
    } catch (e) {
      console.error(`[ERR] ${d}: ${e.message}`);
      errors++;
    }
  }
  console.log(`\n${APPLY ? '[APPLIED]' : '[DRY-RUN]'}: ${processed} drivers, ${skipped} skipped, ${errors} errors`);
  if (!APPLY && processed > 0) {
    console.log('Run with --apply to write driver.js files.');
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  normalizeCardId,
  normalizeDimValue,
  normalizeColorTemperatureValue,
  hexToHomeyHS,
  inferCard,
  buildHandlers,
  generateDriver,
};

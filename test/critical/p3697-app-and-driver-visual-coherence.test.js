'use strict';
/**
 * P3697 - Enforce cohesive studio App Store artwork, refined vector icon.svg,
 * compact upload sizes, and real category icons on upgraded driver families.
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const _nodeTest = typeof globalThis.describe === 'function' && typeof globalThis.it === 'function'
  ? null
  : require('node:test');
const describe = _nodeTest ? _nodeTest.describe : globalThis.describe;
const it = _nodeTest ? _nodeTest.it : globalThis.it;

const ROOT = path.join(__dirname, '..', '..');
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GENERIC_ICON_MD5 = new Set([
  'd5b6ee8173be5cb814275b2d2219c140',
  '2ef5905a1f95384fb6911e3be8a4f96a',
]);

function readPngDims(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length >= 24 && buf.subarray(0, 8).equals(SIG), `${filePath} must be a valid PNG`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

describe('P3697 app and driver visual coherence', () => {
  it('ships refined vector assets/icon.svg without legacy #00E6A0 solid disc fill', () => {
    const svg = fs.readFileSync(path.join(ROOT, 'assets', 'icon.svg'), 'utf8');
    assert.ok(svg.includes('<svg') && svg.includes('viewBox="0 0 100 100"'), 'must be a 100x100 SVG');
    assert.ok(Buffer.byteLength(svg, 'utf8') < 4096, 'assets/icon.svg must stay compact (< 4 KB)');
    assert.ok(!/fill="#00E6A0"/i.test(svg), 'legacy solid #00E6A0 disc fill must be replaced');
  });

  it('ships exact Homey App Store PNG dimensions under 250 KB combined', () => {
    const expected = [
      ['small.png', 250, 175],
      ['large.png', 500, 350],
      ['xlarge.png', 1000, 700],
    ];
    let total = 0;
    for (const [name, w, h] of expected) {
      const dims = readPngDims(path.join(ROOT, 'assets', 'images', name));
      assert.strictEqual(dims.width, w, `${name} width`);
      assert.strictEqual(dims.height, h, `${name} height`);
      total += dims.bytes;
    }
    assert.ok(total < 250 * 1024, `combined banner size ${total} B must be < 250 KB`);
  });

  it('no clear-category driver (plug/curtain/lock/siren/water_leak/smoke/radiator_valve) uses legacy generic square icons', () => {
    const driversDir = path.join(ROOT, 'drivers');
    const genericBufs = [];
    for (const ref of ['air_purifier_contact']) {
      const p = path.join(driversDir, ref, 'assets', 'icon.svg');
      if (fs.existsSync(p)) {
        genericBufs.push(crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex'));
      }
    }
    const genericSet = new Set([...GENERIC_ICON_MD5, ...genericBufs]);
    const offenders = [];
    for (const id of fs.readdirSync(driversDir).sort()) {
      if (id === 'air_purifier_contact') { continue; }
      if (!/^(plug|curtain|lock|siren|water_leak|smoke|radiator_valve)/i.test(id)) { continue; }
      const iconPath = path.join(driversDir, id, 'assets', 'icon.svg');
      if (!fs.existsSync(iconPath)) { continue; }
      const md5 = crypto.createHash('md5').update(fs.readFileSync(iconPath)).digest('hex');
      if (genericSet.has(md5)) { offenders.push(id); }
    }
    assert.deepStrictEqual(offenders, [], `generic icons remaining on: ${offenders.join(', ')}`);
  });
});

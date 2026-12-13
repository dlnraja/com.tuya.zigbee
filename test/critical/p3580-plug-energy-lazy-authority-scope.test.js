'use strict';
// P3580: stable-v5 plug_energy_monitor _p3574LazyAuthority referenced includesCI declared only inside
// onNodeInit's try block -> ReferenceError (swallowed by try/catch), so the P3574 lazy ZCL scale authority
// (#559 _TZ3210_w0qqde0g / _TZ3210_xzhnra8x) never attached. Guard: the helper must use a module-scope binding.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'drivers', 'plug_energy_monitor', 'device.js'), 'utf8');

test('P3580 plug_energy_monitor lazy authority uses a module-scope includesCI', () => {
  assert.match(SRC, /^const \{ includesCI: _includesCI \} = require\('\.\.\/\.\.\/lib\/utils\/TuyaNormalizer'\);$/m);
  const start = SRC.indexOf('_p3574LazyAuthority(capability) {');
  assert.ok(start > 0, '_p3574LazyAuthority present');
  const body = SRC.slice(start, start + 1500);
  assert.match(body, /_includesCI\(\['_TZ3210_xzhnra8x', '_TZ3210_w0qqde0g'\], mfr\)/);
  assert.doesNotMatch(body, /[^_]includesCI\(/);
});

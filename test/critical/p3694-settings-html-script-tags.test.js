'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { describe, it } = require('node:test');

const ROOT = path.resolve(__dirname, '..', '..');

describe('P3694 settings/index.html script tags are balanced and parse cleanly', () => {
  it('has no escaped closing script tags and every script block parses as valid JS', () => {
    const html = fs.readFileSync(path.join(ROOT, 'settings', 'index.html'), 'utf8');
    assert.strictEqual(html.includes('<\\/script>'), false, 'settings/index.html must not contain literal <\\/script>');

    const opens = (html.match(/<script\b/gi) || []).length;
    const closes = (html.match(/<\/script>/gi) || []).length;
    assert.ok(opens >= 2, `expected at least 2 <script> tags, found ${opens}`);
    assert.strictEqual(opens, closes, `mismatched <script> (${opens}) vs </script> (${closes})`);

    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    let count = 0;
    while ((m = re.exec(html)) !== null) {
      count += 1;
      if (/\bsrc\s*=/.test(m[1])) continue;
      assert.doesNotThrow(() => new Function(m[2]), `inline script #${count} must parse cleanly`);
    }
    assert.strictEqual(count, opens, 'regex matched every <script> block');
  });
});

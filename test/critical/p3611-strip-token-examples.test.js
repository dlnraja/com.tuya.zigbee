'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const { stripInertManifest } = require('../../scripts/maintenance/strip-inert-manifest.cjs');

describe('P3611 strip-inert-manifest upload shrink', () => {
  it('strips optional tokens[].example while preserving tokens[].type and normalizing punctuation', () => {
    const manifest = {
      drivers: [
        {
          id: 'test_driver',
          name: { en: 'Test \u2014 Sensor \u2018A\u2019 \u2026' },
          flow: {
            triggers: [
              {
                id: 'test_trigger',
                title: { en: 'Value \u201cchanged\u201d \u00d72' },
                tokens: [
                  { name: 'val', type: 'string', title: { en: 'Value' }, example: 'example-value' },
                  { name: 'num', type: 'number', title: { en: 'Count' }, example: 42 },
                ],
              },
            ],
          },
        },
      ],
    };
    const stats = stripInertManifest(manifest, { systemCaps: null });
    assert.ok(stats.bytes > 0);
    const tokens = manifest.drivers[0].flow.triggers[0].tokens;
    assert.equal(tokens[0].type, 'string');
    assert.equal('example' in tokens[0], false);
    assert.equal(tokens[1].type, 'number');
    assert.equal('example' in tokens[1], false);
    assert.equal(manifest.drivers[0].name.en, "Test - Sensor 'A' ...");
    assert.equal(manifest.drivers[0].flow.triggers[0].title.en, 'Value "changed" x2');
  });
});

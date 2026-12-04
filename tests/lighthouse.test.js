import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { buildLighthouseConfig } from '../scripts/lighthouse-config.js';
import { allRoutes } from '../scripts/stage-release.js';

test('Lighthouse config is generated from every release route', () => {
  const base = JSON.parse(fs.readFileSync('.lighthouserc.json', 'utf8'));
  const config = buildLighthouseConfig(base);
  const urls = config.ci.collect.url;
  assert.equal(urls.length, allRoutes().length);
  for (const route of ['/podgotovit-fotografii/', '/en/prepare-documents/', '/obrezat-foto/', '/en/sign-pdf/']) {
    assert.ok(urls.includes(`http://localhost${route}`), route);
  }
  assert.equal(new Set(urls).size, urls.length);
});

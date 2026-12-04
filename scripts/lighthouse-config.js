#!/usr/bin/env node
/**
 * Builds the Lighthouse CI config from the same ROUTE_PAIRS used by the
 * release stager. This prevents the audited page list from drifting when a new
 * route is added.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allRoutes } from './stage-release.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildLighthouseConfig(baseConfig = {}) {
  const config = structuredClone(baseConfig);
  config.ci ||= {};
  config.ci.collect ||= {};
  config.ci.collect.url = allRoutes().map(({ route }) => `http://localhost${route}`);
  return config;
}

function main() {
  const base = JSON.parse(fs.readFileSync(path.join(root, '.lighthouserc.json'), 'utf8'));
  const config = buildLighthouseConfig(base);
  const target = path.join(root, '.lighthouserc.generated.json');
  fs.writeFileSync(target, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  console.log(`Lighthouse routes: ${config.ci.collect.url.length}`);
  console.log(`Config: ${path.relative(root, target)}`);
}

const direct = process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (direct) main();

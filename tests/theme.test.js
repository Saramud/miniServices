import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../dist/styles.css', import.meta.url), 'utf8');

function luminance(hex) {
  const [red, green, blue] = hex.match(/\w\w/g).map(channel => {
    const value = Number.parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

test('text, actions and focus indicators have sufficient contrast in every palette', () => {
  const themes = [...css.matchAll(/:root\s*\{([^}]+)\}/g)].map(([, rules]) =>
    Object.fromEntries([...rules.matchAll(/--([\w-]+):\s*#([\da-f]{6});/gi)]
      .map(([, name, hex]) => [name, luminance(hex)])),
  );
  assert.ok(themes.length >= 1, 'at least one palette');
  for (const colors of themes) {
    for (const [foreground, background, minimum] of [
      ['ink', 'canvas', 4.5], ['muted', 'surface-secondary', 4.5],
      ['on-accent', 'accent', 4.5], ['on-accent', 'accent-strong', 4.5],
      ['danger', 'danger-bg', 4.5], ['success', 'success-bg', 4.5],
      ['warning', 'warning-bg', 4.5], ['accent-strong', 'accent-soft', 4.5],
      ['focus', 'surface', 3], ['focus', 'accent-pale', 3],
    ]) {
      const lighter = Math.max(colors[foreground], colors[background]);
      const darker = Math.min(colors[foreground], colors[background]);
      const ratio = (lighter + 0.05) / (darker + 0.05);
      assert.ok(ratio >= minimum, `${foreground} on ${background}: ${ratio.toFixed(2)}`);
    }
  }
});

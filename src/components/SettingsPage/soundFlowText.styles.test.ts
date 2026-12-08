// The settings pages' type scale (owner, 2026-12-09): a setting's name is 13 px, a description 12 px. The drawing is SVG
// scaled to its width, so its names are 13 px where it is drawn at full width: the whole drawing is drawn that much
// larger, its boxes, lines and switches with its text, and the line under it is a description.
import { describe, expect, it } from 'vitest';
import { compile } from 'sass';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = compile(resolve(__dirname, 'SettingsPage.scss')).css;
const rule = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\n|\\}|,)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
};
const px = (block: string, property: string) => Number(new RegExp(`(?:^|;|\\s)${property}:\\s*([\\d.]+)px`).exec(block)?.[1]);
const viewBoxWidth = Number(/viewBox="0 0 (\d+) \d+"/.exec(readFileSync(resolve(__dirname, '../Settings/sections/SoundFlow.tsx'), 'utf8'))![1]);

describe('the sound drawing’s text sizes', () => {
  it('draws its names at 13 px when drawn at full width', () => {
    const svg = rule('.sound-flow svg');
    expect(px(svg, 'max-width') * px(svg, 'font-size') / viewBoxWidth).toBeCloseTo(13, 1);
  });

  it('fits the wide settings column at full width', () => {
    expect(px(rule('.sound-flow svg'), 'max-width')).toBeLessThanOrEqual(900);
  });

  it('writes the line under it at the descriptions’ 12 px', () => {
    expect(px(rule('.sound-flow figcaption'), 'font-size')).toBe(12);
  });
});

// The drawing's switch is SVG, where the app's focus ring (an outline) cannot follow the pill's shape: its ring is a
// stroke rect. Its colour is the focus ring's own, so keyboard focus looks the same here as on every other control.
import { describe, expect, it } from 'vitest';
import { compile, compileString } from 'sass';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('the sound drawing switch focus ring', () => {
  it("is drawn in the colour of the app's focus ring", () => {
    const page = compile(resolve(__dirname, 'SettingsPage.scss')).css;
    const ring = compileString("@use 'Settings/shared/variables' as vars; a { @include vars.focus-ring; }", {
      loadPaths: [resolve(__dirname, '..')],
    }).css;
    const outline = /outline:\s*\S+\s+solid\s+([^;]+);/.exec(ring)![1].trim();
    const rule = /\.sound-flow__switch:focus-visible \.sound-flow__switch-ring\s*\{([^}]*)\}/.exec(page)![1];
    expect(/stroke:\s*([^;]+);/.exec(rule)![1].trim()).toBe(outline);
  });

  // Compiled, a literal of the same colour reads the same as the token; the token is what follows the focus ring when
  // its colour is changed, so the ring is held to the variable the mixin's outline uses.
  it("takes the colour from the variable the app's focus ring is made of, not a copy of its value", () => {
    const sheet = readFileSync(resolve(__dirname, 'SettingsPage.scss'), 'utf8');
    const variables = readFileSync(resolve(__dirname, '../Settings/shared/_variables.scss'), 'utf8');
    const mixin = /@mixin focus-ring\s*\{([^}]*)\}/.exec(variables)![1];
    const ringSource = /\.sound-flow__switch:focus-visible \.sound-flow__switch-ring\s*\{[^}]*\}|&:focus-visible &-ring\s*\{[^}]*\}/.exec(sheet)![0];
    const variableOf = (text: string, property: string) => new RegExp(`${property}:[^;]*?(?:vars\\.)?(\\$[\\w-]+)\\s*;`).exec(text)?.[1] ?? null;
    const outlineVariable = variableOf(mixin, 'outline');
    expect(outlineVariable).not.toBeNull();
    expect(variableOf(ringSource, 'stroke')).toBe(outlineVariable);
    expect(ringSource).not.toMatch(/stroke:\s*(?:#|rgb|hsl)/);
  });
});

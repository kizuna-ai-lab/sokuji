// The drawing's switch is SVG, where the app's focus ring (an outline) cannot follow the pill's shape: its ring is a
// stroke rect. Its colour is the focus ring's own, so keyboard focus looks the same here as on every other control.
import { describe, expect, it } from 'vitest';
import { compile, compileString } from 'sass';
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
});

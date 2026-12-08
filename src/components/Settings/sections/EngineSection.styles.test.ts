// The engine's card sits first in the native engine's boxed list on Local models and storage (`.models-group__list`,
// which has side padding only): it keeps the same 12px from the box's edge above it as below it and at its sides,
// instead of touching the box's top edge (owner, 2026-12-08).
import { describe, expect, it } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

const sheet = compile(resolve(__dirname, 'EngineSection.scss')).css;
const card = [...sheet.matchAll(/([^{}]+)\{([^}]*)\}/g)].find((m) => m[1].trim() === '.engine-section')?.[2] ?? '';

describe('the engine card inside its box', () => {
  it('keeps 12px above and below it', () => {
    expect(card).toMatch(/margin:\s*12px 0\s*;/);
    expect(card).not.toMatch(/margin-(top|bottom)/);
  });
});

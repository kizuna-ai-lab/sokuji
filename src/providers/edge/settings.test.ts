import { describe, it, expect } from 'vitest';
import { migrateEdgeSettings } from './settings';

const inputs = (legacy: Record<string, unknown>) => ({ legacy, credentials: {} });

describe('migrateEdgeSettings', () => {
  it("migrates each direction's Edge voice from the local settings", () => {
    expect(migrateEdgeSettings({}, inputs({
      'settings.localInference.voices': { 'en→ja': { edge: 'ja-JP-NanamiNeural', speaker: 3 }, 'ja→en': { speaker: 1 } },
    }))).toEqual({ voices: { 'en→ja': 'ja-JP-NanamiNeural' } });
  });

  it("keeps Edge's own stored voices over the local ones", () => {
    expect(migrateEdgeSettings({}, inputs({
      voices: { 'en→ja': 'ja-JP-KeitaNeural' },
      'settings.localInference.voices': { 'en→ja': { edge: 'ja-JP-NanamiNeural' } },
    }))).toEqual({ voices: { 'en→ja': 'ja-JP-KeitaNeural' } });
  });

  it('is the defaults with nothing stored anywhere', () => {
    expect(migrateEdgeSettings({}, inputs({}))).toEqual({ voices: {} });
  });

  it('never reads a stored speed: not its own, not the local provider\'s legacy ttsSpeed', () => {
    expect(migrateEdgeSettings({}, inputs({ speed: 0.8, 'settings.localInference.ttsSpeed': 1.2 }))).toEqual({ voices: {} });
    expect(migrateEdgeSettings({}, inputs({ voices: { 'a→b': 'v' }, speed: 0.8, 'settings.localInference.ttsSpeed': 1.5 }))).toEqual({ voices: { 'a→b': 'v' } });
  });

  it('drops what is not a voice name', () => {
    expect(migrateEdgeSettings({}, inputs({
      'settings.localInference.voices': { 'a→b': { edge: 5 }, 'c→d': 'x', 'e→f': { edge: '' }, 'g→h': { edge: 'ok' } },
    }))).toEqual({ voices: { 'g→h': 'ok' } });
    expect(migrateEdgeSettings({}, inputs({ voices: { 'a→b': 3, 'c→d': 'v' } }))).toEqual({ voices: { 'c→d': 'v' } });
    expect(migrateEdgeSettings({}, inputs({ 'settings.localInference.voices': ['x'] }))).toEqual({ voices: {} });
  });

  it("falls back to the local table's Edge voices when Edge's own voices hold no valid entry", () => {
    const local = { 'settings.localInference.voices': { 'a→b': { edge: 'x' } } };
    expect(migrateEdgeSettings({}, inputs({ voices: {}, ...local })).voices).toEqual({ 'a→b': 'x' });
    expect(migrateEdgeSettings({}, inputs({ voices: { 'a→b': 3, 'c→d': '' }, ...local })).voices).toEqual({ 'a→b': 'x' });
  });
});

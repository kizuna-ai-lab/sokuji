import { describe, expect, it } from 'vitest';
import { clampFocusView, FOCUS_DEFAULTS, FOCUS_RANGES, FOCUS_STORAGE_KEY } from './focusView';

describe('clampFocusView', () => {
  it.each([undefined, null, [], 'x', 42])('gives the surface defaults for %j', (raw) => {
    expect(clampFocusView(raw, 'conversation')).toEqual(FOCUS_DEFAULTS.conversation);
    expect(clampFocusView(raw, 'subtitle')).toEqual(FOCUS_DEFAULTS.subtitle);
  });

  it('has the main window defaults', () => {
    expect(FOCUS_DEFAULTS.conversation).toMatchObject({
      size: 22,
      smallScale: 70,
      weight: 500,
      emphasis: 'translation',
      header: 'label',
      mine: 'both',
      theirs: 'both',
      bigColor: null,
      smallColor: null,
      dimMine: false,
    });
  });

  it('has the caption mode defaults', () => {
    expect(FOCUS_DEFAULTS.subtitle).toMatchObject({
      size: 32,
      smallScale: 65,
      lines: 2,
      align: 'center',
      fadeOlder: true,
      bgColor: '#000000',
      bgOpacity: 80,
    });
  });

  it('names the stored keys', () => {
    expect(FOCUS_STORAGE_KEY).toEqual({
      conversation: 'settings.common.focusView.main',
      subtitle: 'settings.common.focusView.caption',
    });
    expect(FOCUS_RANGES.size).toEqual({ min: 12, max: 64, step: 2 });
  });

  it.each([
    [{ size: 7 }, 'size', 12],
    [{ size: 99 }, 'size', 64],
    [{ size: 23.4 }, 'size', 23],
    [{ smallScale: 72 }, 'smallScale', 70],
    [{ smallScale: 10 }, 'smallScale', 40],
    [{ lines: 0 }, 'lines', 1],
    [{ lines: 9 }, 'lines', 4],
    [{ bgOpacity: -5 }, 'bgOpacity', 0],
    [{ size: '30' }, 'size', 22],
    [{ size: Number.NaN }, 'size', 22],
  ])('clamps %j', (raw, field, want) => {
    expect(clampFocusView(raw, 'conversation')[field as keyof typeof raw]).toBe(want);
  });

  it.each([
    [{ weight: 600 }, 'weight', 500],
    [{ emphasis: 'both' }, 'emphasis', 'translation'],
    [{ header: 'big' }, 'header', 'label'],
    [{ mine: 'all' }, 'mine', 'both'],
    [{ align: 'right' }, 'align', 'center'],
    [{ dimMine: 'yes' }, 'dimMine', false],
  ])('drops the unknown enum value %j', (raw, field, want) => {
    expect(clampFocusView(raw, 'conversation')[field as keyof typeof raw]).toBe(want);
  });

  it('keeps a hex colour and drops anything else', () => {
    expect(clampFocusView({ bigColor: '#FFAA66' }, 'conversation').bigColor).toBe('#FFAA66');
    expect(clampFocusView({ bigColor: 'red' }, 'conversation').bigColor).toBeNull();
    expect(clampFocusView({ smallColor: '#12345' }, 'conversation').smallColor).toBeNull();
    expect(clampFocusView({ bgColor: 'nope' }, 'subtitle').bgColor).toBe('#000000');
  });

  it('drops fields this version does not know', () => {
    const out = clampFocusView({ ...FOCUS_DEFAULTS.subtitle, extra: 1 }, 'subtitle');
    expect(out).not.toHaveProperty('extra');
    expect(out).toEqual(FOCUS_DEFAULTS.subtitle);
  });

  it('keeps the valid fields of a partial object and fills the rest from the surface defaults', () => {
    const out = clampFocusView({ header: 'avatar', size: 30, theirs: 'translation', dimMine: true }, 'conversation');
    expect(out).toEqual({ ...FOCUS_DEFAULTS.conversation, header: 'avatar', size: 30, theirs: 'translation', dimMine: true });
    expect(clampFocusView({ lines: 3 }, 'subtitle')).toEqual({ ...FOCUS_DEFAULTS.subtitle, lines: 3 });
  });
});

import { describe, expect, it } from 'vitest';
import { commonWordPrefix } from './textTransition';

describe('commonWordPrefix', () => {
  it('keeps shared leading Vietnamese words anchored without splitting mid-word', () => {
    const prev = 'Trước tiên, tôi sẽ chia sẻ về lịch trình chuyển đổi';
    const next = 'Trước tiên, chúng tôi sẽ chia sẻ về lịch trình chuyển đổi Gevanni';
    const cut = commonWordPrefix(prev, next);
    expect(next.slice(0, cut)).toBe('Trước tiên, ');
    expect(next.slice(cut)).toBe('chúng tôi sẽ chia sẻ về lịch trình chuyển đổi Gevanni');
  });

  it('snaps back to the previous word boundary when characters match mid-word', () => {
    const prev = 'Vấn đề kiểm tra';
    const next = 'Vấn đề kiểm thử tích hợp';
    const cut = commonWordPrefix(prev, next);
    expect(next.slice(0, cut)).toBe('Vấn đề kiểm ');
    expect(next.slice(cut)).toBe('thử tích hợp');
  });

  it('keeps character-level prefixes for CJK text', () => {
    const prev = '来週の水曜日にテストします';
    const next = '来週の水曜日から結合テストを始めます';
    const cut = commonWordPrefix(prev, next);
    expect(next.slice(0, cut)).toBe('来週の水曜日');
    expect(next.slice(cut)).toBe('から結合テストを始めます');
  });

  it('returns 0 when strings are identical, empty, or share fewer than 2 chars', () => {
    expect(commonWordPrefix('', 'Xin chào')).toBe(0);
    expect(commonWordPrefix('Xin chào', 'Xin chào')).toBe(0);
    expect(commonWordPrefix('Án A', 'Phương án A')).toBe(0);
    expect(commonWordPrefix('Xin chào', 'Xin chào mọi người')).toBe('Xin chào'.length);
  });

  it('reads astral CJK code points across surrogate pairs', () => {
    const prev = '你好𠀀A';
    const next = '你好𠀀B';
    const cut = commonWordPrefix(prev, next);
    expect(cut).toBe(4);
    expect(next.slice(0, cut)).toBe('你好𠀀');
    expect(next.slice(cut)).toBe('B');

    // Backward scan stops after an astral CJK character and preserves its full surrogate pair.
    const scanCut = commonWordPrefix('hello 𠀀foo', 'hello 𠀀fob');
    expect('hello 𠀀fob'.slice(0, scanCut)).toBe('hello 𠀀');

    // Astral CJK immediately after the split also counts as CJK.
    expect(commonWordPrefix('ab𠀀', 'ab𠀁')).toBe(2);
    // A single astral code point is still fewer than 2 characters.
    expect(commonWordPrefix('𠀀A', '𠀀B')).toBe(0);
  });

  it('never splits non-CJK astral characters or emoji surrogate pairs', () => {
    // Two emojis sharing a high surrogate diverge at the whole code point, not mid-pair.
    const emojiNext = 'hello 😁';
    const emojiCut = commonWordPrefix('hello 😀', emojiNext);
    expect(emojiNext.slice(0, emojiCut)).toBe('hello ');
    expect(emojiNext.slice(emojiCut)).toBe('😁');

    // Non-CJK emoji followed by a changing Latin word snaps cleanly back to the space before the emoji.
    const wordNext = 'hello 😀word';
    const wordCut = commonWordPrefix('hello 😀world', wordNext);
    expect(wordNext.slice(0, wordCut)).toBe('hello ');
    expect(wordNext.slice(wordCut)).toBe('😀word');

    expect(commonWordPrefix('😀A', '😀B')).toBe(0);
  });
});

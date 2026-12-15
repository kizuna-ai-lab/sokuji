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
});

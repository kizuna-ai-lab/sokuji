import { describe, expect, it } from 'vitest';
import { isSilentPcm } from './silentPcm';

describe('isSilentPcm', () => {
  it('takes what stays under an RMS of 0.002 for silence', () => {
    // 0.002 of full scale is 65.5.
    expect(isSilentPcm(new Int16Array(240).fill(65))).toBe(true);
    expect(isSilentPcm(new Int16Array(240).fill(-66))).toBe(false);
    expect(isSilentPcm(new Int16Array(0))).toBe(true);
  });
});

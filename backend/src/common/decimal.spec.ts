import { parseUnits } from 'viem';
import { plainDecimal } from './decimal.js';

describe('plainDecimal', () => {
  it('keeps plain decimals', () => {
    expect(plainDecimal('3648.56976')).toBe('3648.56976');
    expect(plainDecimal(0.000004)).toBe('0.000004');
  });
  it('expands exponent form exactly (prices under 0.000001)', () => {
    expect(plainDecimal(4.02e-7)).toBe('0.000000402');
    expect(plainDecimal('1e-8')).toBe('0.00000001');
    expect(plainDecimal('1.5E+3')).toBe('1500');
    expect(plainDecimal('1.2345e2')).toBe('123.45');
    expect(parseUnits(plainDecimal(4.02e-7)!, 18)).toBe(402_000_000_000n);
  });
  it('rejects junk and negatives', () => {
    for (const v of ['', 'abc', '-1', '1e', 'NaN', null, undefined]) expect(plainDecimal(v)).toBeUndefined();
  });
});

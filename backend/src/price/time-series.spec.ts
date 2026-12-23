import { describe, expect, it } from 'vitest';
import { parseUnits } from 'viem';
import { TwelveDataError, parseTimeSeries } from './twelvedata.client.js';

describe('parseTimeSeries', () => {
  it('parses intraday candles (UTC) oldest first', () => {
    const c = parseTimeSeries({
      status: 'ok',
      values: [
        { datetime: '2026-12-18 04:00:00', open: '3678.56537', high: '3678.56537', low: '3671.20673', close: '3673.52991' },
        { datetime: '2026-12-18 03:00:00', open: '3679.22421', high: '3681.07193', low: '3676.60867', close: '3678.76828' },
      ],
    });
    expect(c).toHaveLength(2);
    expect(c[0].openTime.toISOString()).toBe('2026-12-18T03:00:00.000Z');
    expect(c[1].close).toBe(parseUnits('3673.52991', 18));
  });

  it('parses daily candles that have a date only', () => {
    const [c] = parseTimeSeries({ values: [{ datetime: '2026-12-17', open: '1', high: '2', low: '0.5', close: '1.5' }] });
    expect(c.openTime.toISOString()).toBe('2026-12-17T00:00:00.000Z');
  });

  it('skips malformed rows', () => {
    const c = parseTimeSeries({
      values: [
        { datetime: '2026-12-18 04:00:00', open: 'abc', high: '1', low: '1', close: '1' },
        { datetime: 'yesterday', open: '1', high: '1', low: '1', close: '1' },
        { datetime: '2026-12-18 05:00:00', open: '1', high: '1', low: '1', close: '1' },
      ],
    });
    expect(c).toHaveLength(1);
  });

  it('throws the provider error (e.g. not on this plan)', () => {
    expect(() => parseTimeSeries({ status: 'error', code: 404, message: 'available starting with the Grow plan' })).toThrow(
      TwelveDataError,
    );
  });
});

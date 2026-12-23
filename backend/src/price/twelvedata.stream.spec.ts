import { parseStreamMessage } from './twelvedata.stream.js';

describe('parseStreamMessage', () => {
  it('parses a price event to 18-decimal bigint', () => {
    const m = parseStreamMessage('{"event":"price","symbol":"XAU/USD","price":3690.99029,"timestamp":1797249480}');
    expect(m).toEqual({
      kind: 'price',
      symbol: 'XAU/USD',
      usdPrice: 3_690_990_290_000_000_000_000n,
      tickAt: new Date(1797249480 * 1000),
    });
  });

  it('parses subscribe status with failures', () => {
    const m = parseStreamMessage(
      '{"event":"subscribe-status","status":"warning","success":[{"symbol":"XAU/USD"}],"fails":[{"symbol":"XAG/USD"}]}',
    );
    expect(m).toEqual({ kind: 'subscribe', ok: ['XAU/USD'], failed: ['XAG/USD'] });
  });

  it('ignores junk, heartbeats and non-numeric prices', () => {
    expect(parseStreamMessage('not json').kind).toBe('other');
    expect(parseStreamMessage('{"event":"heartbeat","status":"ok"}').kind).toBe('other');
    expect(parseStreamMessage('{"event":"price","symbol":"X","price":"abc"}').kind).toBe('other');
    expect(parseStreamMessage('{"event":"price","symbol":"X","price":"-1"}').kind).toBe('other');
    // exponent form is a real price (sub-0.000001 coins): expanded exactly
    expect(parseStreamMessage('{"event":"price","symbol":"X","price":4.02e-7}')).toMatchObject({ kind: 'price', usdPrice: 402_000_000_000n });
  });
});

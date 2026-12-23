import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseUnits, recoverTypedDataAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ASSETS } from './assets.ts';
import { plainDecimal } from './decimal.ts';
import { applyShock, shockPercent } from './sim.ts';
import { loadConfig } from './config.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Credits, Refusal, checkSignable, parseRestQuote, parseWsPrice, type Quote } from './feed.ts';
import { PRICE_REPORT_TYPES, domain, signReport } from './report.ts';

const NOW = 1_800_000_000_000;
const q = (over: Partial<Quote> = {}): Quote => ({
  usdPrice: parseUnits('3677.5', 18),
  tickAt: NOW - 5_000,
  receivedAt: NOW - 1_000,
  marketOpen: true,
  source: 'rest',
  ...over,
});

test('asset ids are the code as text, like bytes32("XAU") on-chain', () => {
  assert.equal(ASSETS.XAU.id, '0x5841550000000000000000000000000000000000000000000000000000000000'); // cast format-bytes32-string XAU
  assert.equal(ASSETS.HG.symbol, 'HG1:Forex'); // copper spot (plain HG1 is a stock); not listed for now
  assert.equal(Object.keys(ASSETS).length, 74); // 73 listed + copper (not listed for now)
  assert.equal(ASSETS.BTC.id, '0x4254430000000000000000000000000000000000000000000000000000000000');
  assert.equal(ASSETS.EURGBP.symbol, 'EUR/GBP');
});

test('signs a fresh quote of an open market', () => {
  assert.doesNotThrow(() => checkSignable(q(), NOW, 180, 15));
});

test('refuses a closed market', () => {
  assert.throws(() => checkSignable(q({ marketOpen: false }), NOW, 180, 15), Refusal);
});

test('refuses a stale market quote', () => {
  assert.throws(() => checkSignable(q({ tickAt: NOW - 181_000 }), NOW, 180, 15), /stale/);
});

test('refuses a quote it received too long ago', () => {
  assert.throws(() => checkSignable(q({ receivedAt: NOW - 16_000 }), NOW, 180, 15), /not fresh/);
});

test('parses REST quotes and rejects junk', () => {
  const ok = parseRestQuote({ close: '1.07377', last_quote_at: 1_800_000_000, is_market_open: true }, NOW);
  assert.equal(ok?.usdPrice, parseUnits('1.07377', 18));
  assert.equal(ok?.marketOpen, true);
  assert.equal(parseRestQuote({ status: 'error', message: 'nope' }, NOW), undefined);
  assert.equal(parseRestQuote({ close: '-1', timestamp: 1 }, NOW), undefined);
  assert.equal(parseRestQuote({ close: '1e9', timestamp: 1 }, NOW)?.usdPrice, 10n ** 27n); // exponent form is expanded exactly
  assert.equal(parseRestQuote({ close: 'abc', timestamp: 1 }, NOW), undefined);
  assert.equal(parseRestQuote({ close: '1.1' }, NOW), undefined);
});

test('parses WS price events', () => {
  const m = parseWsPrice('{"event":"price","symbol":"XAU/USD","price":3677.42,"timestamp":1800000000}', NOW);
  assert.equal(m?.symbol, 'XAU/USD');
  assert.equal(m?.quote.usdPrice, parseUnits('3677.42', 18));
  assert.equal(parseWsPrice('{"event":"heartbeat"}', NOW), undefined);
  assert.equal(parseWsPrice('not json', NOW), undefined);
});

test('credit window', () => {
  const c = new Credits(2);
  assert.equal(c.take(0), true);
  assert.equal(c.take(1), true);
  assert.equal(c.take(2), false);
  assert.equal(c.take(60_001), true);
});

test('signature recovers to the signer under the engine domain', async () => {
  const acct = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
  const engine = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
  const r = await signReport(acct, 31337, engine, {
    asset: 'XAU',
    assetId: ASSETS.XAU.id,
    usdPrice: parseUnits('3677.5', 18),
    observedAt: 1_800_000_000,
    tickAt: 1_799_999_990,
    source: 'rest',
  });
  const who = await recoverTypedDataAddress({
    domain: domain(31337, engine),
    types: PRICE_REPORT_TYPES,
    primaryType: 'PriceReport',
    message: { assetId: ASSETS.XAU.id, usdPrice: BigInt(r.usdPrice), observedAt: 1_800_000_000n },
    signature: r.signature,
  });
  assert.equal(who, acct.address);
  // the same signature does not verify for another engine (no cross-deployment replay)
  const other = await recoverTypedDataAddress({
    domain: domain(31337, '0x0000000000000000000000000000000000000001'),
    types: PRICE_REPORT_TYPES,
    primaryType: 'PriceReport',
    message: { assetId: ASSETS.XAU.id, usdPrice: BigInt(r.usdPrice), observedAt: 1_800_000_000n },
    signature: r.signature,
  });
  assert.notEqual(other, acct.address);
});

test('expands tiny prices sent in exponent form', () => {
  const m = parseWsPrice(JSON.stringify({ event: 'price', symbol: 'X/USD', price: 4.02e-7, timestamp: 1 }), 1000);
  assert.equal(m?.quote.usdPrice, 402_000_000_000n);
  assert.equal(plainDecimal('1.5E+3'), '1500');
  assert.equal(plainDecimal('-1'), undefined);
});

test('simulation price shock: exact shift, bad files ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shock-'));
  const f = join(dir, 'shock.json');
  writeFileSync(f, JSON.stringify({ BTC: -12, XAU: 2.5, BAD: 'x', HUGE: -150, 'BTC@signer-3': 1 }));
  assert.equal(shockPercent(f, 'BTC', 'signer-3'), 1); // per-signer entry wins
  assert.equal(shockPercent(f, 'BTC', 'signer-1'), -12);
  assert.equal(shockPercent(f, 'BTC'), -12);
  assert.equal(shockPercent(f, 'ETH'), 0);
  assert.equal(shockPercent(f, 'BAD'), 0);
  assert.equal(shockPercent(f, 'HUGE'), 0);
  assert.equal(shockPercent(join(dir, 'missing.json'), 'BTC'), 0);
  assert.equal(shockPercent(undefined, 'BTC'), 0);
  assert.equal(applyShock(100n * 10n ** 18n, -12), 88n * 10n ** 18n);
  assert.equal(applyShock(4000n * 10n ** 18n, 2.5), 4100n * 10n ** 18n);
  assert.equal(applyShock(7n, 0), 7n);
});

test('simulation price shock is refused outside the local chain', () => {
  const base = {
    SIGNER_PRIVATE_KEY: '0x' + '11'.repeat(32),
    TRADING_ENGINE_ADDRESS: '0x' + '22'.repeat(20),
    TWELVEDATA_API_KEY: 'k',
    SIM_PRICE_SHOCK_FILE: '/tmp/x.json',
  };
  assert.throws(() => loadConfig({ ...base, CHAIN_ID: '137' }), /local test chain/);
  assert.equal(loadConfig({ ...base, CHAIN_ID: '31337' }).simShockFile, '/tmp/x.json');
  assert.equal(loadConfig({ ...base, CHAIN_ID: '137', SIM_PRICE_SHOCK_FILE: '' }).simShockFile, undefined);
});


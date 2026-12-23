import assert from 'node:assert/strict';
import { test } from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { stringToHex, type Hex } from 'viem';
import { Book } from './book.ts';
import { loadConfig } from './config.ts';
import { pickReports, wellFormed, type Report } from './reports.ts';

const e18 = 10n ** 18n;
const BTC = stringToHex('BTC', { size: 32 });
const ETH = stringToHex('ETH', { size: 32 });
const A = '0x1111111111111111111111111111111111111111' as const;
const S = [
  privateKeyToAccount(('0x' + '01'.repeat(32)) as Hex).address,
  privateKeyToAccount(('0x' + '02'.repeat(32)) as Hex).address,
  privateKeyToAccount(('0x' + '03'.repeat(32)) as Hex).address,
];
const NOW = 1_800_000_000;
/** A correctly formatted signature (v = 27, low s); the contract checks who signed, not this test. */
const SIG = ('0x' + 'aa'.repeat(32) + '11'.repeat(32) + '1b') as Hex;
const rep = (signer: string, price: bigint, observedAt = NOW - 2, assetId: Hex = BTC): Report => ({
  asset: 'BTC', assetId, usdPrice: price.toString(), observedAt, signer: signer as Hex, signature: SIG,
});
const rules = { assetId: BTC, signers: new Set(S.map((s) => s.toLowerCase())), threshold: 2, maxSpreadBps: 25, maxAgeSec: 15, nowSec: NOW };

test('book keeps only open leveraged trades and finds the ones due', () => {
  const b = new Book();
  b.apply(1n, { owner: A, status: 1, leverage: 10, assetId: BTC, liquidationUsd: 90_000n * e18 });
  b.apply(2n, { owner: A, status: 1, leverage: 5, assetId: BTC, liquidationUsd: 80_000n * e18 });
  b.apply(3n, { owner: A, status: 1, leverage: 1, assetId: BTC, liquidationUsd: 0n }); // 1x: never liquidated
  b.apply(4n, { owner: A, status: 2, leverage: 10, assetId: BTC, liquidationUsd: 95_000n * e18 }); // closed
  b.apply(5n, { owner: A, status: 1, leverage: 10, assetId: ETH, liquidationUsd: 3_000n * e18 });
  assert.equal(b.size, 3);
  assert.deepEqual(b.due(BTC, 95_000n * e18), []);
  assert.deepEqual(b.due(BTC, 90_000n * e18), [1n]); // at the level counts (contract: price > level skips)
  assert.deepEqual(b.due(BTC, 79_000n * e18), [1n, 2n]);
  assert.deepEqual(b.assets().sort(), [BTC, ETH].sort());
  assert.equal(b.headroomBps(BTC, 99_000n * e18), 1000); // 10% above the nearest level
  b.apply(1n, { owner: A, status: 3, leverage: 10, assetId: BTC, liquidationUsd: 90_000n * e18 }); // liquidated elsewhere
  assert.deepEqual(b.due(BTC, 79_000n * e18), [2n]);
});

test('picks reports the contract accepts: sorted by signer, contract median', () => {
  const p = pickReports([rep(S[2], 100_100n * e18), rep(S[0], 100_000n * e18), rep(S[1], 100_050n * e18)], rules);
  assert.ok(!('error' in p));
  const sorted = [...S].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  assert.deepEqual(p.signers, sorted);
  assert.equal(p.median, 100_050n * e18);
});

test('two reports: median is their average, like the contract', () => {
  const p = pickReports([rep(S[0], 100n * e18), rep(S[1], 100n * e18 + 2n * 10n ** 17n)], rules);
  assert.ok(!('error' in p));
  assert.equal(p.median, 100n * e18 + 10n ** 17n);
});

test('drops an outlier signer and keeps the two that agree', () => {
  const p = pickReports([rep(S[0], 100_000n * e18), rep(S[1], 100_010n * e18), rep(S[2], 90_000n * e18)], rules);
  assert.ok(!('error' in p));
  assert.equal(p.prices.length, 2);
  assert.ok(!p.signers.map((s) => s.toLowerCase()).includes(S[2].toLowerCase()));
});

test('refuses stale, future, unknown, wrong-asset and disagreeing reports', () => {
  const stranger = '0x9999999999999999999999999999999999999999';
  assert.ok('error' in pickReports([rep(S[0], 100n * e18, NOW - 20), rep(S[1], 100n * e18, NOW - 30)], rules)); // stale
  assert.ok('error' in pickReports([rep(S[0], 100n * e18, NOW + 20), rep(S[1], 100n * e18)], rules)); // future + 1
  assert.ok('error' in pickReports([rep(S[0], 100n * e18), rep(stranger, 100n * e18)], rules)); // unknown signer
  assert.ok('error' in pickReports([rep(S[0], 100n * e18), rep(S[1], 100n * e18, NOW - 2, ETH)], rules)); // other asset
  const far = pickReports([rep(S[0], 100n * e18), rep(S[1], 101n * e18)], rules); // 1% apart
  assert.ok('error' in far && /disagree/.test(far.error));
  // the same signer twice counts once
  assert.ok('error' in pickReports([rep(S[0], 100n * e18), rep(S[0], 100n * e18, NOW - 1)], rules));
});

test('config: key format, signer list, POL threshold', () => {
  const env = {
    BOT_PRIVATE_KEY: '0x' + 'ab'.repeat(32),
    RPC_URL: 'http://127.0.0.1:8545',
    CHAIN_ID: '31337',
    TRADING_ENGINE_ADDRESS: A,
    PRICE_SIGNER_URLS: 'http://127.0.0.1:4001/, http://127.0.0.1:4002,http://127.0.0.1:4003',
    MIN_POL: '0.5',
  };
  const c = loadConfig(env);
  assert.deepEqual(c.signerUrls, ['http://127.0.0.1:4001', 'http://127.0.0.1:4002', 'http://127.0.0.1:4003']);
  assert.equal(c.minPolWei, 5n * 10n ** 17n);
  assert.throws(() => loadConfig({ ...env, BOT_PRIVATE_KEY: 'abc' }), /32-byte/);
  assert.throws(() => loadConfig({ ...env, BOT_PRIVATE_KEY: '' }), /Missing env BOT_PRIVATE_KEY/);
  assert.throws(() => loadConfig({ ...env, PRICE_SIGNER_URLS: 'localhost:4001' }), /not a URL/);
});

test('drops reports the contract would refuse by format (v, high s, types)', () => {
  const ok = rep(S[0], 100n * e18);
  assert.equal(wellFormed(ok), true);
  assert.equal(wellFormed({ ...ok, signature: ('0x' + 'aa'.repeat(32) + '11'.repeat(32) + '00') as Hex }), false); // v = 0
  assert.equal(wellFormed({ ...ok, signature: ('0x' + 'aa'.repeat(32) + 'ff'.repeat(32) + '1b') as Hex }), false); // high s
  assert.equal(wellFormed({ ...ok, observedAt: String(NOW) as unknown as number }), false); // string time
  assert.equal(wellFormed({ ...ok, observedAt: NOW + 0.5 }), false);
  assert.equal(wellFormed({ ...ok, usdPrice: '1e21' }), false);
  assert.equal(wellFormed({ ...ok, usdPrice: '0' }), false);
  assert.equal(wellFormed(null), false);
  // a malformed third report is ignored: the two good ones are used
  const p = pickReports([rep(S[0], 100n * e18), rep(S[1], 100n * e18), { ...rep(S[2], 100n * e18), observedAt: String(NOW) as unknown as number }], rules);
  assert.ok(!('error' in p) && p.prices.length === 2);
});

test('a signer can be left out (after the contract refused its report)', () => {
  const all = [rep(S[0], 100n * e18), rep(S[1], 100n * e18), rep(S[2], 100n * e18)];
  const p = pickReports(all, { ...rules, exclude: new Set([S[2].toLowerCase()]) });
  assert.ok(!('error' in p));
  assert.equal(p.prices.length, 2);
  assert.ok(!p.signers.map((x) => x.toLowerCase()).includes(S[2].toLowerCase()));
});

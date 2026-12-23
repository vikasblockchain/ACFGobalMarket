import { ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseUnits, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ALL_ASSETS } from '../common/assets.js';
import { PRICE_REPORT_TYPES, PriceSignersService } from './price-signers.js';

/**
 * PriceSignersService.collect() against three simulated signers that sign with real keys.
 * Covers every case from the "2 of 3 within 0.25%" table, plus forged and stale reports.
 */
const CHAIN_ID = 31337;
const ENGINE: Address = '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0';
const NOW = 1_800_000_000;
const URLS = ['http://s1', 'http://s2', 'http://s3'];
const XAU = ALL_ASSETS.XAU;

const keys = [generatePrivateKey(), generatePrivateKey(), generatePrivateKey()];
const accounts = keys.map((k) => privateKeyToAccount(k));

type Behaviour = { price: string; at?: number; asset?: string } | 'offline' | 'error' | { forgeWith: Hex; price: string };

async function signed(acct: ReturnType<typeof privateKeyToAccount>, usd: string, at: number, assetId: Hex = XAU.id) {
  const usdPrice = parseUnits(usd, 18);
  const signature = await acct.signTypedData({
    domain: { name: 'ACF Trading', version: '1', chainId: CHAIN_ID, verifyingContract: ENGINE },
    types: PRICE_REPORT_TYPES,
    primaryType: 'PriceReport',
    message: { assetId, usdPrice, observedAt: BigInt(at) },
  });
  return { asset: 'XAU', assetId, usdPrice: usdPrice.toString(), observedAt: at, tickAt: at, source: 'ws', signer: acct.address, signature };
}

function setup(behaviours: Behaviour[], registered = accounts.map((a) => a.address)) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const i = URLS.findIndex((u) => url.startsWith(u));
      const b = behaviours[i];
      if (b === 'offline') throw new TypeError('fetch failed');
      if (b === 'error') return new Response(JSON.stringify({ error: 'market is closed' }), { status: 503 });
      if ('forgeWith' in b) {
        // an attacker signs with its own key but claims to be signer i
        const r = await signed(privateKeyToAccount(b.forgeWith), b.price, NOW);
        return Response.json({ ...r, signer: accounts[i].address });
      }
      const assetId = b.asset ? ALL_ASSETS[b.asset].id : XAU.id;
      return Response.json(await signed(accounts[i], b.price, b.at ?? NOW, assetId));
    }),
  );
  const cfg = { get: (k: string) => (k === 'PRICE_SIGNER_URLS' ? URLS : 2_000) };
  const chain = {
    chain: { id: CHAIN_ID },
    engine: ENGINE,
    chainTime: async () => BigInt(NOW),
    publicClient: {
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === 'getPriceSigners' ? registered : [2, 60, 25], // threshold 2, 60s, 0.25%
    },
  };
  return new PriceSignersService(cfg as never, chain as never);
}

const usd = (v: bigint) => Number(v / 10n ** 14n) / 10_000;

beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => vi.unstubAllGlobals());

describe('collect(): the 2-of-3 rule', () => {
  it('all three agree -> executes at the middle price', async () => {
    const r = await setup([{ price: '4000' }, { price: '4002' }, { price: '4001' }]).collect('XAU');
    expect(r.used).toHaveLength(3);
    expect(usd(r.median)).toBe(4001);
  });

  it('two agree, one far off -> outlier dropped, middle of the two', async () => {
    const r = await setup([{ price: '4000' }, { price: '4002' }, { price: '4500' }]).collect('XAU');
    expect(r.used.map((u) => u.url).sort()).toEqual(['http://s1', 'http://s2']);
    expect(usd(r.median)).toBe(4001);
    expect(r.rejected[0].reason).toMatch(/disagrees/);
  });

  it('one signer offline -> the other two still trade', async () => {
    const r = await setup([{ price: '4000' }, { price: '4002' }, 'offline']).collect('XAU');
    expect(r.used).toHaveLength(2);
    expect(usd(r.median)).toBe(4001);
    expect(r.rejected).toEqual([{ url: 'http://s3', reason: 'fetch failed' }]);
  });

  it('one signer offline, the two others 0.375% apart -> rejected', async () => {
    await expect(setup([{ price: '4000' }, { price: '4015' }, 'offline']).collect('XAU')).rejects.toThrow(
      /1 of 3 price signers agree, 2 needed/,
    );
  });

  it('no two within 0.25% -> rejected', async () => {
    await expect(setup([{ price: '4000' }, { price: '4050' }, { price: '4100' }]).collect('XAU')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('exactly 0.25% apart -> allowed; just over -> rejected', async () => {
    await expect(setup([{ price: '4000' }, { price: '4010' }, 'offline']).collect('XAU')).resolves.toBeDefined();
    await expect(setup([{ price: '4000' }, { price: '4010.01' }, 'offline']).collect('XAU')).rejects.toThrow();
  });

  it('two signers refuse (e.g. market closed) -> rejected', async () => {
    await expect(setup([{ price: '4000' }, 'error', 'error']).collect('XAU')).rejects.toThrow(/market is closed/);
  });

  it('all offline -> rejected', async () => {
    await expect(setup(['offline', 'offline', 'offline']).collect('XAU')).rejects.toThrow(/0 of 3/);
  });
});

describe('collect(): fake or unusable reports never count', () => {
  it('a forged signature does not count as that signer', async () => {
    await expect(
      setup([{ price: '4000' }, { forgeWith: generatePrivateKey(), price: '4000' }, 'offline']).collect('XAU'),
    ).rejects.toThrow(/signature does not match signer/);
  });

  it('a signer that is not registered on-chain does not count', async () => {
    const onlyTwo = [accounts[0].address, accounts[2].address];
    await expect(setup([{ price: '4000' }, { price: '4000' }, 'offline'], onlyTwo).collect('XAU')).rejects.toThrow(
      /not a registered price signer/,
    );
  });

  it('a report for another asset does not count', async () => {
    await expect(setup([{ price: '4000' }, { price: '4000', asset: 'XAG' }, 'offline']).collect('XAU')).rejects.toThrow(
      /another asset/,
    );
  });

  it('a stale report does not count (too old to land on-chain in time)', async () => {
    await expect(setup([{ price: '4000' }, { price: '4000', at: NOW - 50 }, 'offline']).collect('XAU')).rejects.toThrow(
      /too old/,
    );
  });

  it('quotes: reports must outlive the quote, and validUntil is when the oldest one expires on-chain', async () => {
    // 30s old: still accepted on-chain 30s from now, longer than a 25s quote window
    const r = await setup([{ price: '4000', at: NOW - 30 }, { price: '4000', at: NOW - 10 }, 'offline']).collect('XAU', 25);
    expect(r.validUntil).toBe(NOW - 30 + 60);
    // 40s old: would expire 20s from now, before a 25s quote does
    await expect(
      setup([{ price: '4000', at: NOW - 40 }, { price: '4000' }, 'offline']).collect('XAU', 25),
    ).rejects.toThrow(/too old/);
  });

  it('reports go to the contract sorted by signer address, as it requires', async () => {
    const r = await setup([{ price: '4000' }, { price: '4001' }, { price: '4002' }]).collect('XAU');
    const addrs = r.used.map((u) => BigInt(u.signer));
    expect([...addrs].sort((a, b) => (a < b ? -1 : 1))).toEqual(addrs);
    expect(r.prices).toHaveLength(3);
  });
});

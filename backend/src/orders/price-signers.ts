import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { isAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { ALL_ASSETS } from '../common/assets.js';
import { ChainService } from '../chain/chain.service.js';
import { tradingEngineAbi } from '../chain/abis.js';
import { AppConfig } from '../config/app-config.js';

/** Must match TradingEngine.PRICE_REPORT_TYPEHASH. */
export const PRICE_REPORT_TYPES = {
  PriceReport: [
    { name: 'assetId', type: 'bytes32' },
    { name: 'usdPrice', type: 'uint256' },
    { name: 'observedAt', type: 'uint256' },
  ],
} as const;

/** Default: reports must stay valid on-chain at least this long after collection. */
const DEFAULT_VALID_FOR_SEC = 15;
const ONCHAIN_CACHE_MS = 30_000;

export interface Report {
  url: string;
  signer: Address;
  usdPrice: bigint;
  observedAt: number;
  tickAt: number;
  source: string;
  signature: Hex;
}

/** What the contract takes: TradingEngine.SignedPrice[]. */
export interface SignedPrice {
  usdPrice: bigint;
  observedAt: bigint;
  signature: Hex;
}

export interface Collected {
  prices: SignedPrice[]; // sorted by signer, ready for TradingEngine.open / close
  median: bigint; // what the contract will use
  validUntil: number; // unix seconds: when the oldest report used expires on-chain
  used: Report[];
  rejected: { url: string; reason: string }[];
  threshold: number;
}

/** Same median as TradingEngine.verifyPrices. */
export function median(values: bigint[]): bigint {
  const v = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const n = v.length;
  return n % 2 === 1 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2n;
}

/**
 * Largest group of reports whose prices agree within `spreadBps` (as the contract checks it).
 * An outlier, e.g. one faulty or compromised signer, falls out of the group.
 */
export function agreeingGroup(reports: Report[], spreadBps: number): Report[] {
  const s = [...reports].sort((a, b) => (a.usdPrice < b.usdPrice ? -1 : a.usdPrice > b.usdPrice ? 1 : 0));
  let best: Report[] = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && (s[j + 1].usdPrice - s[i].usdPrice) * 10_000n <= s[i].usdPrice * BigInt(spreadBps)) j++;
    if (j - i + 1 > best.length) best = s.slice(i, j + 1);
  }
  return best;
}

const byAddress = (a: Report, b: Report) => {
  const x = BigInt(a.signer);
  const y = BigInt(b.signer);
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Collects signed prices from the independent signers. The backend cannot make a price up:
 * it can only pass on what a majority of signers signed, and the contract re-checks everything.
 */
@Injectable()
export class PriceSignersService {
  private readonly log = new Logger(PriceSignersService.name);
  private onchain?: { at: number; signers: Set<string>; threshold: number; maxAge: number; spreadBps: number };

  constructor(
    private readonly cfg: AppConfig,
    private readonly chain: ChainService,
  ) {}

  private async oracle() {
    if (this.onchain && Date.now() - this.onchain.at < ONCHAIN_CACHE_MS) return this.onchain;
    const [signers, [threshold, maxAge, spreadBps]] = await Promise.all([
      this.chain.publicClient.readContract({ address: this.chain.engine, abi: tradingEngineAbi, functionName: 'getPriceSigners' }),
      this.chain.publicClient.readContract({ address: this.chain.engine, abi: tradingEngineAbi, functionName: 'oracle' }),
    ]);
    this.onchain = {
      at: Date.now(),
      signers: new Set(signers.map((s) => s.toLowerCase())),
      threshold,
      maxAge,
      spreadBps,
    };
    return this.onchain;
  }

  /** `validForSec`: reports must still be accepted on-chain this many seconds from now. */
  async collect(code: string, validForSec = DEFAULT_VALID_FOR_SEC): Promise<Collected> {
    const asset = ALL_ASSETS[code];
    const o = await this.oracle();
    const now = Number(await this.chain.chainTime());
    const urls = this.cfg.get('PRICE_SIGNER_URLS');
    const rejected: { url: string; reason: string }[] = [];

    const results = await Promise.all(
      urls.map(async (url): Promise<Report | undefined> => {
        try {
          const res = await fetch(`${url}/v1/price/${code}`, { signal: AbortSignal.timeout(this.cfg.get('PRICE_SIGNER_TIMEOUT_MS')) });
          const body = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw new Error(String(body.error ?? `HTTP ${res.status}`));
          const r = this.parse(url, body, asset.id);
          const who = await recoverTypedDataAddress({
            domain: { name: 'ACF Trading', version: '1', chainId: this.chain.chain.id, verifyingContract: this.chain.engine },
            types: PRICE_REPORT_TYPES,
            primaryType: 'PriceReport',
            message: { assetId: asset.id, usdPrice: r.usdPrice, observedAt: BigInt(r.observedAt) },
            signature: r.signature,
          });
          if (who.toLowerCase() !== r.signer.toLowerCase()) throw new Error('signature does not match signer');
          if (!o.signers.has(who.toLowerCase())) throw new Error(`${who} is not a registered price signer`);
          if (r.observedAt > now + 10) throw new Error('report is from the future');
          if (now - r.observedAt > o.maxAge - validForSec) throw new Error('report is too old');
          return r;
        } catch (e) {
          rejected.push({ url, reason: (e as Error).message.split('\n')[0].slice(0, 160) });
          return undefined;
        }
      }),
    );

    // one report per signer
    const unique = new Map<string, Report>();
    for (const r of results) if (r && !unique.has(r.signer.toLowerCase())) unique.set(r.signer.toLowerCase(), r);

    const group = agreeingGroup([...unique.values()], o.spreadBps);
    for (const r of unique.values()) {
      if (!group.includes(r)) rejected.push({ url: r.url, reason: `price ${r.usdPrice} disagrees with the other signers` });
    }
    if (group.length < o.threshold) {
      const why = rejected.map((r) => `${r.url}: ${r.reason}`).join('; ');
      this.log.warn(`${code}: only ${group.length} of ${urls.length} price signers agree (need ${o.threshold}). ${why}`);
      throw new ServiceUnavailableException(
        `Price check failed for ${code}: ${group.length} of ${urls.length} price signers agree, ${o.threshold} needed` +
          // every distinct reason, without internal signer URLs
          (rejected.length ? ` (${[...new Set(rejected.map((r) => r.reason))].join('; ')})` : ''),
      );
    }

    const used = [...group].sort(byAddress);
    return {
      prices: used.map((r) => ({ usdPrice: r.usdPrice, observedAt: BigInt(r.observedAt), signature: r.signature })),
      median: median(used.map((r) => r.usdPrice)),
      validUntil: Math.min(...used.map((r) => r.observedAt)) + o.maxAge,
      used,
      rejected,
      threshold: o.threshold,
    };
  }

  private parse(url: string, b: Record<string, unknown>, assetId: Hex): Report {
    if (String(b.assetId).toLowerCase() !== assetId.toLowerCase()) throw new Error('report is for another asset');
    if (typeof b.signer !== 'string' || !isAddress(b.signer)) throw new Error('bad signer');
    if (typeof b.signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(b.signature)) throw new Error('bad signature');
    if (typeof b.usdPrice !== 'string' || !/^\d{1,40}$/.test(b.usdPrice)) throw new Error('bad price');
    if (!Number.isInteger(b.observedAt)) throw new Error('bad observedAt');
    return {
      url,
      signer: b.signer,
      usdPrice: BigInt(b.usdPrice),
      observedAt: b.observedAt as number,
      tickAt: Number(b.tickAt ?? 0),
      source: String(b.source ?? ''),
      signature: b.signature as Hex,
    };
  }
}

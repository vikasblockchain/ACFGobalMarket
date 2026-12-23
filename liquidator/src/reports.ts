import type { Address, Hex } from 'viem';

/** A signed price report as the price signers return it. */
export interface Report {
  asset: string;
  assetId: Hex;
  usdPrice: string; // 18 decimals
  observedAt: number; // unix seconds
  signer: Address;
  signature: Hex;
}

export interface Picked {
  /** Ready for TradingEngine.liquidate: sorted by signer address, as the contract requires. */
  prices: { usdPrice: bigint; observedAt: bigint; signature: Hex }[];
  /** The price the contract will use (same median as TradingEngine._verifyPrices). */
  median: bigint;
  signers: Address[];
  oldestAt: number;
}

/** secp256k1 n / 2: OpenZeppelin ECDSA rejects signatures with a larger s (malleable copies). */
const HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

/**
 * A report as the contract will accept its format: a whole-second observedAt, a plain integer price,
 * a 32-byte asset id and a 65-byte signature with v = 27/28 and low s (ECDSA.tryRecover rejects any
 * other form, which would revert the whole liquidation). Anything else from a signer is dropped.
 */
export function wellFormed(x: unknown): x is Report {
  if (!x || typeof x !== 'object') return false;
  const r = x as Record<string, unknown>;
  if (typeof r.observedAt !== 'number' || !Number.isSafeInteger(r.observedAt) || r.observedAt <= 0) return false;
  if (typeof r.usdPrice !== 'string' || !/^[1-9]\d{0,77}$/.test(r.usdPrice)) return false;
  if (typeof r.assetId !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(r.assetId)) return false;
  if (typeof r.signer !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(r.signer)) return false;
  if (typeof r.signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(r.signature)) return false;
  const v = parseInt(r.signature.slice(130, 132), 16);
  const sVal = BigInt('0x' + r.signature.slice(66, 130));
  return (v === 27 || v === 28) && sVal > 0n && sVal <= HALF_N;
}

export interface PickRules {
  assetId: Hex;
  signers: Set<string>; // lowercase addresses registered on the contract
  /** Signers to leave out (lowercase), e.g. one whose report the contract just refused. */
  exclude?: Set<string>;
  threshold: number;
  maxSpreadBps: number;
  maxAgeSec: number;
  nowSec: number;
}

/**
 * Chooses reports the contract will accept, mirroring TradingEngine._verifyPrices: registered
 * signers only, one report per signer, not stale and not from the future, at least `threshold` of
 * them, and all within `maxSpreadBps` of each other. Prefers using as many agreeing signers as
 * possible. Returns a reason when no valid set exists.
 */
export function pickReports(reports: Report[], r: PickRules): Picked | { error: string } {
  const bySigner = new Map<string, Report>();
  for (const rep of reports) {
    if (!wellFormed(rep)) continue;
    const s = rep.signer.toLowerCase();
    if (rep.assetId.toLowerCase() !== r.assetId.toLowerCase()) continue;
    if (!r.signers.has(s) || r.exclude?.has(s)) continue;
    if (!/^\d+$/.test(rep.usdPrice) || BigInt(rep.usdPrice) === 0n) continue;
    if (rep.observedAt + r.maxAgeSec < r.nowSec || rep.observedAt > r.nowSec + r.maxAgeSec) continue;
    const prev = bySigner.get(s);
    if (!prev || rep.observedAt > prev.observedAt) bySigner.set(s, rep); // newest per signer
  }
  const valid = [...bySigner.values()].sort((a, b) => cmp(BigInt(a.usdPrice), BigInt(b.usdPrice)));
  if (valid.length < r.threshold) {
    return { error: `${valid.length} usable report(s), ${r.threshold} needed` };
  }
  // the largest group of consecutive prices (in price order) whose spread the contract accepts
  for (let size = valid.length; size >= r.threshold; size--) {
    for (let i = 0; i + size <= valid.length; i++) {
      const group = valid.slice(i, i + size);
      const lo = BigInt(group[0].usdPrice);
      const hi = BigInt(group[size - 1].usdPrice);
      if ((hi - lo) * 10_000n > lo * BigInt(r.maxSpreadBps)) continue;
      const sorted = [...group].sort((a, b) => cmp(BigInt(a.signer), BigInt(b.signer)));
      const prices = group.map((g) => BigInt(g.usdPrice)); // already in price order
      const n = prices.length;
      const median = n % 2 === 1 ? prices[(n - 1) / 2] : (prices[n / 2 - 1] + prices[n / 2]) / 2n;
      return {
        prices: sorted.map((g) => ({ usdPrice: BigInt(g.usdPrice), observedAt: BigInt(g.observedAt), signature: g.signature })),
        median,
        signers: sorted.map((g) => g.signer),
        oldestAt: Math.min(...group.map((g) => g.observedAt)),
      };
    }
  }
  return { error: `signers disagree by more than ${r.maxSpreadBps / 100}%` };
}

const cmp = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

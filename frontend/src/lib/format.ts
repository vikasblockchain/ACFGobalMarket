import { formatUnits } from 'viem';

/** Format an 18-decimal bigint (or decimal string) with at most `dp` fraction digits. */
export function fmt(v: bigint | string | null | undefined, dp = 4, fixed = false): string {
  if (v === null || v === undefined || v === '') return '—';
  const s = formatUnits(BigInt(v), 18);
  const [i, f = ''] = s.split('.');
  const intPart = BigInt(i.replace('-', '')).toLocaleString('en-US');
  const sign = s.startsWith('-') ? '-' : '';
  const frac = fixed ? f.padEnd(dp, '0').slice(0, dp) : f.slice(0, dp).replace(/0+$/, '');
  return sign + intPart + (frac ? '.' + frac : '');
}

export const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const pnlClass = (v?: string | bigint | null) =>
  v == null ? '' : BigInt(v) > 0n ? 'pos' : BigInt(v) < 0n ? 'neg' : '';

export const randomNonce = () =>
  BigInt('0x' + [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join(''));

/** Mirrors TradingEngine maths. */
export const WAD = 10n ** 18n;
export const BPS = 10_000n;
export const toAcf = (usd: bigint, acfUsd: bigint) => (usd * WAD) / acfUsd;

const nfCache = new Map<string, Intl.NumberFormat>();
const nf = (min: number, max: number) => {
  const k = `${min}:${max}`;
  let f = nfCache.get(k);
  if (!f) nfCache.set(k, (f = new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max })));
  return f;
};

/** Plain number with thousands separators and a fixed number of decimals: 3,680.12 */
export const num = (v: number | undefined | null, dp = 2) => (v == null || !Number.isFinite(v) ? '—' : nf(dp, dp).format(v));

/** Short form for big amounts: 1.25K, 3.4M. Takes an 18-decimal bigint/string or a plain number. */
export function compact(v: bigint | string | number | null | undefined, dp = 2): string {
  if (v == null || v === '') return '—';
  const n = typeof v === 'number' ? v : Number(BigInt(v) / 10n ** 12n) / 1e6;
  const a = Math.abs(n);
  if (a >= 1e9) return nf(0, dp).format(n / 1e9) + 'B';
  if (a >= 1e6) return nf(0, dp).format(n / 1e6) + 'M';
  if (a >= 1e4) return nf(0, dp).format(n / 1e3) + 'K';
  return nf(0, dp).format(n);
}

/** +1.23% / −0.45% */
export const pctText = (p: number | undefined, dp = 2) =>
  p === undefined || !Number.isFinite(p) ? '—' : `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p).toFixed(dp)}%`;

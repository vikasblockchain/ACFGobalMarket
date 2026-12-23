import { readFileSync } from 'node:fs';

/**
 * LOCAL SIMULATION ONLY. Reads {"BTC": -12, "XAU": 3, "ETH@signer-3": 1} (percent; "@name" = only the
 * signer whose SIM_NAME is that name) and shifts this signer's observed
 * price by that much before signing, so liquidations can be tested without waiting for a real
 * crash. config.ts refuses the file on any chain but the local one (31337).
 */
export function shockPercent(file: string | undefined, code: string, name?: string): number {
  if (!file) return 0;
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return 0; // missing or half-written file: no shock
  }
  // "BTC@signer-3" shocks only that signer; "BTC" shocks every signer
  const d = data as Record<string, unknown>;
  const v = name && `${code}@${name}` in d ? d[`${code}@${name}`] : d[code];
  return typeof v === 'number' && Number.isFinite(v) && v > -100 && v < 1000 ? v : 0;
}

/** price x (1 + pct/100), in 1/10000 of a percent steps (exact for the test values we use). */
export function applyShock(usdPrice: bigint, pct: number): bigint {
  if (!pct) return usdPrice;
  const ppm = BigInt(Math.round(pct * 10_000)); // percent -> parts per million
  return (usdPrice * (1_000_000n + ppm)) / 1_000_000n;
}

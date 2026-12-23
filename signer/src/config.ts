import { isAddress, type Address, type Hex } from 'viem';
import { ASSETS } from './assets.ts';

export interface Config {
  port: number;
  host: string;
  signerKey: Hex;
  chainId: number;
  engine: Address;
  tdApiKey: string;
  tdBaseUrl: string;
  tdWsUrl: string;
  tdWsEnabled: boolean;
  creditsPerMin: number;
  assets: string[];
  /** Serve a cached quote for at most this long before fetching again. */
  freshSec: number;
  /** Refuse to sign if the market quote itself is older than this (closed or stalled market). */
  maxTickAgeSec: number;
  /** Per client IP. */
  requestsPerMin: number;
  /** LOCAL SIMULATION ONLY (chain 31337): JSON file of {"ASSET": percent} shifts applied to signed prices. */
  simShockFile?: string;
  /** LOCAL SIMULATION ONLY: this signer's name for per-signer shocks ("signer-3"). */
  simName?: string;
}

function req(env: NodeJS.ProcessEnv, k: string): string {
  const v = env[k]?.trim();
  if (!v) throw new Error(`Missing env ${k}`);
  return v;
}

function int(env: NodeJS.ProcessEnv, k: string, def: number, min = 0): number {
  const raw = env[k]?.trim();
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new Error(`Env ${k} must be an integer >= ${min}`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const signerKey = req(env, 'SIGNER_PRIVATE_KEY');
  if (!/^0x[0-9a-fA-F]{64}$/.test(signerKey)) throw new Error('SIGNER_PRIVATE_KEY must be a 32-byte hex key');
  const engine = req(env, 'TRADING_ENGINE_ADDRESS');
  if (!isAddress(engine)) throw new Error('TRADING_ENGINE_ADDRESS must be an address');

  const assets = (env.ASSETS ?? Object.keys(ASSETS).join(','))
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  for (const a of assets) if (!ASSETS[a]) throw new Error(`Unknown asset ${a}`);

  return {
    port: int(env, 'PORT', 4001, 1),
    host: env.HOST?.trim() || '127.0.0.1',
    signerKey: signerKey as Hex,
    chainId: int(env, 'CHAIN_ID', 0, 1),
    engine: engine as Address,
    tdApiKey: req(env, 'TWELVEDATA_API_KEY'),
    tdBaseUrl: env.TWELVEDATA_BASE_URL?.trim() || 'https://api.twelvedata.com',
    tdWsUrl: env.TWELVEDATA_WS_URL?.trim() || 'wss://ws.twelvedata.com',
    tdWsEnabled: (env.TWELVEDATA_WS_ENABLED ?? 'false') === 'true',
    creditsPerMin: int(env, 'TWELVEDATA_CREDITS_PER_MIN', 8, 1),
    assets,
    freshSec: int(env, 'FRESH_SEC', 15, 1),
    maxTickAgeSec: int(env, 'MAX_TICK_AGE_SEC', 180, 1),
    requestsPerMin: int(env, 'REQUESTS_PER_MIN', 120, 1),
    simShockFile: simShock(env),
    simName: env.SIM_NAME?.trim() || undefined,
  };
}

/** The price-shock file is a test tool for the local chain only: refuse it anywhere else. */
function simShock(env: NodeJS.ProcessEnv): string | undefined {
  const f = env.SIM_PRICE_SHOCK_FILE?.trim();
  if (!f) return undefined;
  if (env.CHAIN_ID?.trim() !== '31337') {
    throw new Error('SIM_PRICE_SHOCK_FILE is for the local test chain (31337) only: remove it');
  }
  return f;
}

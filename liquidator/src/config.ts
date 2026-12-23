import { isAddress, type Address, type Hex } from 'viem';

export interface Config {
  botKey: Hex;
  rpcUrl: string;
  chainId: number;
  engine: Address;
  /** Price signers, streaming ones first: the bot checks prices with the first `primarySigners`. */
  signerUrls: string[];
  primarySigners: number;
  signerTimeoutMs: number;
  /** How often prices are checked against open leveraged trades. */
  pollMs: number;
  /** How often every watched trade is re-read from the chain (closed by the owner, refunded…). */
  rescanMs: number;
  /** Trades per liquidate() transaction. */
  maxBatch: number;
  /** Ask signers for quotes at most this old (s) before sending, so they arrive on-chain in time. */
  freshSec: number;
  /** Warn below this POL balance (wei). */
  minPolWei: bigint;
  port: number;
  host: string;
}

function req(env: NodeJS.ProcessEnv, k: string): string {
  const v = env[k]?.trim();
  if (!v) throw new Error(`Missing env ${k}`);
  return v;
}

function int(env: NodeJS.ProcessEnv, k: string, def: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = env[k]?.trim();
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Env ${k} must be a whole number from ${min} to ${max}`);
  return n;
}

function addr(env: NodeJS.ProcessEnv, k: string): Address {
  const v = req(env, k);
  if (!isAddress(v)) throw new Error(`Env ${k} must be an address`);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const botKey = req(env, 'BOT_PRIVATE_KEY');
  if (!/^0x[0-9a-fA-F]{64}$/.test(botKey)) throw new Error('BOT_PRIVATE_KEY must be a 32-byte hex key (0x + 64 hex)');
  const signerUrls = req(env, 'PRICE_SIGNER_URLS')
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  for (const u of signerUrls) if (!/^https?:\/\//.test(u)) throw new Error(`PRICE_SIGNER_URLS: ${u} is not a URL`);
  const minPol = env.MIN_POL?.trim() || '1';
  if (!/^\d+(\.\d+)?$/.test(minPol)) throw new Error('MIN_POL must be a number of POL, e.g. 1 or 0.5');
  const [whole, frac = ''] = minPol.split('.');
  return {
    botKey: botKey as Hex,
    rpcUrl: req(env, 'RPC_URL'),
    chainId: int(env, 'CHAIN_ID', 0, 1),
    engine: addr(env, 'TRADING_ENGINE_ADDRESS'),
    signerUrls,
    primarySigners: int(env, 'PRIMARY_SIGNERS', 2, 1, 10),
    signerTimeoutMs: int(env, 'SIGNER_TIMEOUT_MS', 3_000, 200, 30_000),
    pollMs: int(env, 'POLL_MS', 3_000, 500, 60_000),
    rescanMs: int(env, 'RESCAN_MS', 30_000, 5_000, 3_600_000),
    maxBatch: int(env, 'MAX_BATCH', 50, 1, 500),
    freshSec: int(env, 'FRESH_SEC', 5, 2, 60),
    minPolWei: BigInt(whole) * 10n ** 18n + BigInt((frac + '0'.repeat(18)).slice(0, 18)),
    port: int(env, 'PORT', 4010, 1, 65_535),
    host: env.HOST?.trim() || '127.0.0.1',
  };
}

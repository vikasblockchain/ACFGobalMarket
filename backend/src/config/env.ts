import { z } from 'zod';

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x address');
const csv = z
  .string()
  .transform((s) => s.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean));

export const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),

  CHAIN_ID: z.coerce.number().int(),
  RPC_URL: z.url(),
  TRADING_ENGINE_ADDRESS: address,
  TREASURY_ADDRESS: address,
  ACF_ADDRESS: address,
  // Signs trade quotes: must be one of the contract's two quote keys. Sends no transactions, needs no POL.
  QUOTE_SIGNER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'must be a 32-byte hex key'),
  INDEXER_START_BLOCK: z.coerce.bigint().default(0n),
  // 'finalized' (Polygon: the chain's own finality) or 'confirmations' (local chains: INDEXER_CONFIRMATIONS deep)
  INDEXER_FINALITY: z.enum(['finalized', 'confirmations']).default('finalized'),
  INDEXER_CONFIRMATIONS: z.coerce.number().int().min(0).default(3),
  INDEXER_POLL_MS: z.coerce.number().int().min(250).default(3000),

  TWELVEDATA_API_KEY: z.string().min(1),
  TWELVEDATA_BASE_URL: z.url().default('https://api.twelvedata.com'),
  TWELVEDATA_WS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  TWELVEDATA_WS_URL: z.url().default('wss://ws.twelvedata.com'),
  TWELVEDATA_CREDITS_PER_MIN: z.coerce.number().int().positive().default(8),
  TWELVEDATA_CREDITS_PER_DAY: z.coerce.number().int().positive().default(800),
  PRICE_POLL_INTERVAL_SEC: z.coerce.number().int().min(0).default(300), // 0 = off
  ENABLED_ASSETS: csv.default(['XAU', 'EUR']),

  DEV_EXPLORER: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // Independent price signers (see /signer). The contract only accepts prices signed by a majority.
  PRICE_SIGNER_URLS: z
    .string()
    .transform((s) => s.split(',').map((x) => x.trim().replace(/\/+$/, '')).filter(Boolean))
    .pipe(z.array(z.url()).min(1, 'at least one signer URL')),
  PRICE_SIGNER_TIMEOUT_MS: z.coerce.number().int().positive().default(4_000),

  EXEC_PRICE_MAX_AGE_SEC: z.coerce.number().int().positive().default(10),
  MAX_TICK_AGE_SEC: z.coerce.number().int().positive().default(180),
  // How long the user has to send a quoted trade from their wallet. Short, so nobody can wait
  // to see where the market goes and then trade at the old price.
  QUOTE_TTL_SEC: z.coerce.number().int().min(5).max(40).default(20),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment:\n${issues}`);
  }
  return parsed.data;
}

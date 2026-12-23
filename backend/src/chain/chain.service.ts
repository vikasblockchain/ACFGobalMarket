import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  createPublicClient,
  defineChain,
  erc20Abi,
  http,
  type Address,
  type Chain,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type Transport,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygon, polygonAmoy, foundry } from 'viem/chains';
import { AppConfig } from '../config/app-config.js';
import { tradingEngineAbi, treasuryAbi } from './abis.js';

export interface EngineParams {
  openFeeBps: number;
  closeFeeBps: number;
  minHoldTime: number;
}

export interface LeverageParams {
  /** Stakes at or above this (ACF wei) may use highLeverage. */
  highLeverageFrom: bigint;
  lowLeverage: number;
  highLeverage: number;
  liquidationLossBps: number;
}

/** EIP-712 types the backend's quote key signs. Must match TradingEngine's typehashes exactly. */
export const QUOTE_TYPES = {
  OpenQuote: [
    { name: 'trader', type: 'address' },
    { name: 'assetId', type: 'bytes32' },
    { name: 'acfIn', type: 'uint256' },
    { name: 'leverage', type: 'uint256' },
    { name: 'usdPrice', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  CloseQuote: [
    { name: 'trader', type: 'address' },
    { name: 'tradeId', type: 'uint256' },
    { name: 'usdPrice', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

const CACHE_MS = 5_000;

@Injectable()
export class ChainService implements OnModuleInit {
  private readonly log = new Logger(ChainService.name);

  readonly chain: Chain;
  readonly publicClient: PublicClient<Transport, Chain>;
  /** Signs quotes only (one of the contract's two quote keys). Sends no transactions, needs no POL. Production: KMS. */
  readonly quoteSigner: LocalAccount;
  readonly engine: Address;
  /** Follows the engine: the admin can switch Treasuries (setTreasury). Starts from TREASURY_ADDRESS. */
  treasury: Address;
  readonly acf: Address;

  private cache = new Map<string, { at: number; value: unknown }>();

  constructor(private readonly cfg: AppConfig) {
    this.chain = resolveChain(cfg.get('CHAIN_ID'), cfg.get('RPC_URL'));
    const transport = http(cfg.get('RPC_URL'), { batch: true, retryCount: 3 });
    this.publicClient = createPublicClient({ chain: this.chain, transport, pollingInterval: 1_000 });
    this.quoteSigner = privateKeyToAccount(cfg.get('QUOTE_SIGNER_PRIVATE_KEY') as Hex);
    this.engine = cfg.get('TRADING_ENGINE_ADDRESS') as Address;
    this.treasury = cfg.get('TREASURY_ADDRESS') as Address;
    this.acf = cfg.get('ACF_ADDRESS') as Address;
  }

  async onModuleInit() {
    const chainId = await this.publicClient.getChainId();
    if (chainId !== this.chain.id) {
      throw new Error(`RPC chain id ${chainId} != CHAIN_ID ${this.chain.id}`);
    }
    const ok = await this.publicClient.readContract({
      address: this.engine,
      abi: tradingEngineAbi,
      functionName: 'isQuoteSigner',
      args: [this.quoteSigner.address],
    });
    if (!ok) this.log.warn(`Quote key ${this.quoteSigner.address} is NOT one of the contract's two quote keys: every trade will revert`);
    await this.currentTreasury();
    this.log.log(`Chain ${chainId}, engine ${this.engine}, treasury ${this.treasury}, quote key ${this.quoteSigner.address}`);
  }

  get domain() {
    return {
      name: 'ACF Trading',
      version: '1',
      chainId: this.chain.id,
      verifyingContract: this.engine,
    } as const;
  }

  // ───────────── cached reads ─────────────

  private cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return this.cachedFor(key, CACHE_MS, fn);
  }

  private async cachedFor<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.value as T;
    const value = await fn();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  params(): Promise<EngineParams> {
    return this.cached('params', async () => {
      const p = await this.publicClient.readContract({
        address: this.engine,
        abi: tradingEngineAbi,
        functionName: 'params',
      });
      return {
        openFeeBps: p[0],
        closeFeeBps: p[1],
        minHoldTime: p[2],
      };
    });
  }

  leverageParams(): Promise<LeverageParams> {
    return this.cached('leverageParams', async () => {
      const p = await this.publicClient.readContract({
        address: this.engine,
        abi: tradingEngineAbi,
        functionName: 'leverageParams',
      });
      return { highLeverageFrom: p[0], lowLeverage: p[1], highLeverage: p[2], liquidationLossBps: p[3] };
    });
  }

  /** Leverages allowed for a stake: always 1x, plus 5x below the threshold or 10x at/above it. */
  async allowedLeverages(acfIn: bigint): Promise<number[]> {
    const lp = await this.leverageParams();
    return [1, acfIn >= lp.highLeverageFrom ? lp.highLeverage : lp.lowLeverage];
  }

  liquidationPriceFor(entryUsd: bigint, leverage: number): Promise<bigint> {
    return this.publicClient.readContract({
      address: this.engine,
      abi: tradingEngineAbi,
      functionName: 'liquidationPriceFor',
      args: [entryUsd, BigInt(leverage)],
    });
  }

  acfUsdPrice(): Promise<bigint> {
    return this.cached('acfUsd', () =>
      this.publicClient.readContract({ address: this.engine, abi: tradingEngineAbi, functionName: 'acfUsdPrice' }),
    );
  }

  paused(): Promise<boolean> {
    return this.cached('paused', () =>
      this.publicClient.readContract({ address: this.engine, abi: tradingEngineAbi, functionName: 'paused' }),
    );
  }

  /** Uncached: whether the asset is listed, and total ACF open in it (no limit, monitoring only). */
  async assetState(assetId: Hex) {
    const [tradable, oi] = await Promise.all([
      this.publicClient.readContract({
        address: this.engine,
        abi: tradingEngineAbi,
        functionName: 'isTradable',
        args: [assetId],
      }),
      this.publicClient.readContract({
        address: this.engine,
        abi: tradingEngineAbi,
        functionName: 'openInterest',
        args: [assetId],
      }),
    ]);
    return { tradable, oi };
  }

  /**
   * Every listed asset with its tradable flag and open interest, in ONE contract read (getAssets),
   * cached 15 s. Public RPCs rate-limit hard: never read assets one by one for dashboards.
   */
  assetsOverview(): Promise<Map<string, { tradable: boolean; oi: bigint }>> {
    return this.cachedFor('assetsOverview', 15_000, async () => {
      const [ids, tradable, oi] = await this.publicClient.readContract({
        address: this.engine,
        abi: tradingEngineAbi,
        functionName: 'getAssets',
      });
      return new Map(ids.map((id, i) => [id.toLowerCase(), { tradable: tradable[i], oi: oi[i] }]));
    });
  }

  /** The contract's two quote keys by slot, or null on a contract without the getter. */
  async quoteSigners(): Promise<{ slot0: Address; slot1: Address } | null> {
    try {
      const [slot0, slot1] = await this.publicClient.readContract({
        address: this.engine,
        abi: tradingEngineAbi,
        functionName: 'quoteSigners',
      });
      return { slot0, slot1 };
    } catch {
      return null;
    }
  }

  /** The two liquidation bots by slot. */
  async liquidators(): Promise<{ slot0: Address; slot1: Address }> {
    const [slot0, slot1] = await this.publicClient.readContract({
      address: this.engine,
      abi: tradingEngineAbi,
      functionName: 'liquidators',
    });
    return { slot0, slot1 };
  }

  isBlacklisted(account: Address) {
    return this.publicClient.readContract({
      address: this.engine,
      abi: tradingEngineAbi,
      functionName: 'isBlacklisted',
      args: [account],
    });
  }

  nonceUsed(trader: Address, nonce: bigint) {
    return this.publicClient.readContract({
      address: this.engine,
      abi: tradingEngineAbi,
      functionName: 'nonceUsed',
      args: [trader, nonce],
    });
  }

  getTrade(tradeId: bigint) {
    return this.publicClient.readContract({
      address: this.engine,
      abi: tradingEngineAbi,
      functionName: 'getTrade',
      args: [tradeId],
    });
  }

  async acfBalanceAndAllowance(owner: Address) {
    const [balance, allowance] = await Promise.all([
      this.publicClient.readContract({ address: this.acf, abi: erc20Abi, functionName: 'balanceOf', args: [owner] }),
      this.publicClient.readContract({
        address: this.acf,
        abi: erc20Abi,
        functionName: 'allowance',
        args: [owner, this.engine],
      }),
    ]);
    return { balance, allowance };
  }

  /** The Treasury the engine pays from right now (cached briefly). Logs when it changes. */
  async currentTreasury(): Promise<Address> {
    const t = await this.cached('treasury', () =>
      this.publicClient.readContract({ address: this.engine, abi: tradingEngineAbi, functionName: 'treasury' }),
    );
    if (t.toLowerCase() !== this.treasury.toLowerCase()) {
      this.log.warn(`Treasury is now ${t} (was ${this.treasury}): following the contract; update TREASURY_ADDRESS`);
      this.treasury = t;
    }
    return t;
  }

  /** Nothing is locked for open trades any more: the whole balance is available to pay sells. */
  async treasuryState() {
    const address = await this.currentTreasury();
    const balance = await this.publicClient.readContract({ address, abi: treasuryAbi, functionName: 'balance' });
    return { address, balance };
  }

  async chainTime(): Promise<bigint> {
    const b = await this.publicClient.getBlock({ blockTag: 'latest' });
    return b.timestamp;
  }
}

function resolveChain(id: number, rpcUrl: string): Chain {
  const known = [polygon, polygonAmoy, foundry].find((c) => c.id === id);
  if (known) return known;
  return defineChain({
    id,
    name: `chain-${id}`,
    nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

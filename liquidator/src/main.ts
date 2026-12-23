/**
 * ACF liquidation bot.
 *
 * Watches every open leveraged trade straight from the chain (it needs no backend or database),
 * asks the independent price signers for signed prices, and calls TradingEngine.liquidate when an
 * asset's price reaches a trade's liquidation price (a 95% loss). The contract checks everything
 * again: who calls (only the 2 registered bots and the admin), the signed prices (2 of 3 signers,
 * at most 15 s old) and each trade's level. The bot cannot liquidate a healthy trade.
 *
 * It pays the POL gas for liquidations from its own wallet and holds nothing else.
 *
 *   GET /health   status (503 when the price loop has stalled): trades watched, POL, prices,
 *                 liquidations, pending transaction, last error
 */
import { createServer } from 'node:http';
import {
  BaseError,
  ContractFunctionRevertedError,
  TransactionReceiptNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  createPublicClient,
  createWalletClient,
  defineChain,
  formatUnits,
  hexToString,
  http,
  parseEventLogs,
  recoverTypedDataAddress,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { engineAbi } from './abi.ts';
import { Book } from './book.ts';
import { loadConfig } from './config.ts';
import { pickReports, wellFormed, type Picked, type Report } from './reports.ts';

const cfg = loadConfig();
const account = privateKeyToAccount(cfg.botKey);
const chain = defineChain({
  id: cfg.chainId,
  name: cfg.chainId === 137 ? 'Polygon' : cfg.chainId === 80002 ? 'Polygon Amoy' : `chain ${cfg.chainId}`,
  nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
  rpcUrls: { default: { http: [cfg.rpcUrl] } },
});
const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl, { retryCount: 3 }), pollingInterval: 1_000 });
const wallet = createWalletClient({ chain, account, transport: http(cfg.rpcUrl, { retryCount: 1 }) });
const engine = { address: cfg.engine, abi: engineAbi } as const;

const log = (msg: string) => console.log(`${new Date().toISOString()} [bot ${account.address.slice(0, 8)}] ${msg}`);
const code = (assetId: Hex) => hexToString(assetId, { size: 32 }).replace(/\0+$/, '') || assetId.slice(0, 10);
const usd = (v: bigint) => formatUnits(v, 18);
const nowSec = () => Math.floor(Date.now() / 1000);

/** Signers refuse batches above this; bigger asset lists are split. */
const BATCH_ASSETS = 100;
/** Ignore a signer response larger than this (a healthy one is a few KB). */
const MAX_RESPONSE_BYTES = 1_000_000;
/** After a signer says the market is closed, don't ask about that asset again for this long. */
const CLOSED_BACKOFF_MS = 120_000;
/** On every rescan, also re-read this many of the newest trade ids (a reorg can change them). */
const REORG_WINDOW = 100n;
/** A replacement must pay at least 12.5% more (Polygon); we bump 30%. */
const FEE_BUMP_PCT = 130n;

// ───────────── state ─────────────
const book = new Book();
let scannedTo = 1n; // next trade id not yet read
let rules = { threshold: 2, maxReportAge: 60, maxSpreadBps: 25, liqAge: 15, signers: new Set<string>() };
let isLiquidator = false;
let paused = false;
let pol = 0n;
let lastRescan = 0;
let lastPricePass = 0;
const closedUntil = new Map<string, number>(); // asset code -> ms
const retryAt = new Map<Hex, number>(); // asset -> ms: back off after a failed liquidation
const failures = new Map<Hex, number>();
let lastGuardLog = 0;
/** Our own transaction that has not been mined yet: the next send replaces it at the same nonce. */
let pending: { nonce: number; hash: Hex; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; sentAt: number } | undefined;
const status = {
  startedAt: new Date().toISOString(),
  lastCheckAt: null as string | null,
  liquidations: 0,
  txs: [] as { at: string; asset: string; trades: string[]; tx: Hex }[],
  lastError: null as string | null,
  prices: {} as Record<string, { median: string | null; headroomPct: number | null; at: string; note?: string }>,
};

// ───────────── chain reads ─────────────
async function refreshRules() {
  const [o, signers, liq, p, bal] = await Promise.all([
    pub.readContract({ ...engine, functionName: 'oracle' }),
    pub.readContract({ ...engine, functionName: 'getPriceSigners' }),
    pub.readContract({ ...engine, functionName: 'isLiquidator', args: [account.address] }),
    pub.readContract({ ...engine, functionName: 'paused' }),
    pub.getBalance({ address: account.address }),
  ]);
  if (o[3] - 3 < cfg.freshSec && o[3] !== rules.liqAge) {
    log(`note: liquidation report age is ${o[3]} s; asking signers for quotes under ${Math.max(2, Math.min(cfg.freshSec, o[3] - 3))} s`);
  }
  rules = { threshold: o[0], maxReportAge: o[1], maxSpreadBps: o[2], liqAge: o[3], signers: new Set(signers.map((s) => s.toLowerCase())) };
  if (liq !== isLiquidator) log(liq ? 'registered as a liquidator: active' : 'NOT a registered liquidator: liquidations will be refused (admin: setLiquidator)');
  isLiquidator = liq;
  if (p !== paused) log(p ? 'trading is PAUSED: liquidations wait' : 'trading resumed');
  paused = p;
  if (bal < cfg.minPolWei && (pol >= cfg.minPolWei || pol === 0n)) log(`LOW POL: ${formatUnits(bal, 18)} POL left for gas (warn below ${formatUnits(cfg.minPolWei, 18)})`);
  pol = bal;
}

/** Reads `count` trades from `from` and applies every one to the book (open leveraged: kept; else dropped). */
async function readRange(from: bigint, count: bigint) {
  const got = await pub.readContract({ ...engine, functionName: 'getTrades', args: [from, count] });
  got.forEach((t, i) => book.apply(from + BigInt(i), t));
  return got.length;
}

/** New trades every pass; every rescanMs, every watched trade plus the newest ids again (reorgs). */
async function syncTrades() {
  const next = await pub.readContract({ ...engine, functionName: 'nextTradeId' });
  if (next < scannedTo) scannedTo = next; // a reorg removed trades: read them again when they reappear
  while (scannedTo < next) {
    const n = await readRange(scannedTo, 200n);
    if (!n) break;
    scannedTo += BigInt(n);
  }
  if (Date.now() - lastRescan < cfg.rescanMs) return;
  lastRescan = Date.now();
  const tail = next > REORG_WINDOW ? next - REORG_WINDOW : 1n;
  if (tail < next) await readRange(tail, next - tail);
  // closed by their owner, refunded or liquidated by the other bot: re-read in ranges of up to 500 ids
  const ids = book.ids().filter((id) => id < tail);
  for (let i = 0; i < ids.length; ) {
    const from = ids[i];
    let to = from;
    while (i < ids.length && ids[i] - from < 500n) to = ids[i++];
    await readRange(from, to - from + 1n);
  }
}

// ───────────── prices ─────────────
interface Fetched {
  reports: Report[];
  closed: Set<string>; // asset codes a signer said are closed
}

/**
 * Signed reports for `codes` from each signer (batched, at most BATCH_ASSETS per request). Keeps only
 * well-formed reports for the requested assets from registered signers, one per signer and asset,
 * whose signature really recovers to the signer they name.
 */
async function fetchReports(urls: string[], codes: string[], maxAge?: number): Promise<Fetched> {
  const wanted = new Set(codes);
  const out: Report[] = [];
  const closed = new Set<string>();
  const jobs: Promise<void>[] = [];
  for (const u of urls) {
    for (let i = 0; i < codes.length; i += BATCH_ASSETS) {
      const chunk = codes.slice(i, i + BATCH_ASSETS);
      jobs.push(
        (async () => {
          try {
            const res = await fetch(`${u}/v1/prices?assets=${chunk.map(encodeURIComponent).join(',')}${maxAge ? `&maxAge=${maxAge}` : ''}`, {
              signal: AbortSignal.timeout(cfg.signerTimeoutMs),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const text = await res.text();
            if (text.length > MAX_RESPONSE_BYTES) throw new Error('response too large');
            const body = JSON.parse(text) as { reports?: unknown; errors?: unknown };
            const reps = Array.isArray(body.reports) ? body.reports.slice(0, chunk.length) : [];
            for (const r of reps) if (wellFormed(r) && wanted.has(r.asset)) out.push(r);
            if (body.errors && typeof body.errors === 'object') {
              for (const [c, msg] of Object.entries(body.errors as Record<string, unknown>)) {
                if (wanted.has(c) && typeof msg === 'string' && /closed/i.test(msg)) closed.add(c);
              }
            }
          } catch (e) {
            log(`signer ${u}: ${(e as Error).message}`);
          }
        })(),
      );
    }
  }
  await Promise.all(jobs);

  // registered signers only, one report per (signer, asset): the newest
  const best = new Map<string, Report>();
  for (const r of out) {
    const s = r.signer.toLowerCase();
    if (!rules.signers.has(s)) continue;
    const k = `${s}:${r.assetId.toLowerCase()}`;
    const prev = best.get(k);
    if (!prev || r.observedAt > prev.observedAt) best.set(k, r);
  }
  const candidates = [...best.values()];
  const ok = await Promise.all(
    candidates.map(async (r) => {
      try {
        const who = await recoverTypedDataAddress({
          domain: { name: 'ACF Trading', version: '1', chainId: cfg.chainId, verifyingContract: cfg.engine },
          types: { PriceReport: [{ name: 'assetId', type: 'bytes32' }, { name: 'usdPrice', type: 'uint256' }, { name: 'observedAt', type: 'uint256' }] },
          primaryType: 'PriceReport',
          message: { assetId: r.assetId, usdPrice: BigInt(r.usdPrice), observedAt: BigInt(r.observedAt) },
          signature: r.signature,
        });
        return who.toLowerCase() === r.signer.toLowerCase();
      } catch {
        return false;
      }
    }),
  );
  return { reports: candidates.filter((_, i) => ok[i]), closed };
}

const pick = (reports: Report[], assetId: Hex, maxAgeSec: number, exclude?: Set<string>) =>
  pickReports(reports, { assetId, signers: rules.signers, exclude, threshold: rules.threshold, maxSpreadBps: rules.maxSpreadBps, maxAgeSec, nowSec: nowSec() });

/** Report age the bot asks for, and the oldest it will send: both inside the contract's limit. */
const askAge = () => Math.max(2, Math.min(cfg.freshSec, rules.liqAge - 3));
const sendAge = () => Math.max(2, rules.liqAge - 3); // 3 s for the transaction to land

// ───────────── the loop ─────────────
async function check() {
  await syncTrades();
  if (!book.size || paused) {
    lastPricePass = Date.now();
    status.prices = {};
    status.lastCheckAt = new Date().toISOString();
    return;
  }

  // 1. a cheap look with the streaming signers (no provider credits), the others only if needed
  const now = Date.now();
  const assetIds = book.assets().filter((a) => (closedUntil.get(code(a)) ?? 0) <= now);
  const primary = cfg.signerUrls.slice(0, cfg.primarySigners);
  const first = await fetchReports(primary, assetIds.map(code));
  let reports = first.reports;
  const unclear = assetIds.filter((a) => !first.closed.has(code(a)) && 'error' in pick(reports, a, rules.maxReportAge));
  if (unclear.length && cfg.signerUrls.length > primary.length) {
    reports = reports.concat((await fetchReports(cfg.signerUrls.slice(primary.length), unclear.map(code))).reports);
  }

  const prices: typeof status.prices = {};
  const dueAssets: Hex[] = [];
  let priced = 0;
  for (const a of book.assets()) {
    const c = code(a);
    const at = new Date().toISOString();
    if ((closedUntil.get(c) ?? 0) > now) {
      prices[c] = { median: null, headroomPct: null, at, note: 'market closed' };
      continue;
    }
    if (first.closed.has(c)) {
      closedUntil.set(c, now + CLOSED_BACKOFF_MS);
      prices[c] = { median: null, headroomPct: null, at, note: 'market closed' };
      continue;
    }
    const p = pick(reports, a, rules.maxReportAge);
    if ('error' in p) {
      prices[c] = { median: null, headroomPct: null, at, note: p.error };
      continue;
    }
    priced++;
    const head = book.headroomBps(a, p.median);
    prices[c] = { median: usd(p.median), headroomPct: head === undefined ? null : head / 100, at };
    if (book.due(a, p.median).length && (retryAt.get(a) ?? 0) <= now) dueAssets.push(a);
  }
  status.prices = prices;
  status.lastCheckAt = new Date().toISOString();
  if (priced > 0 || !assetIds.length) lastPricePass = Date.now();
  if (!dueAssets.length) return;

  // 2. liquidate, one asset at a time, fresh prices for every batch
  if (!isLiquidator || pol === 0n) {
    if (Date.now() - lastGuardLog > 60_000) {
      lastGuardLog = Date.now();
      log(`${dueAssets.map(code).join(', ')}: trades at their liquidation price, but ${!isLiquidator ? 'this wallet is not a registered liquidator' : 'there is no POL for gas'}`);
    }
    return;
  }
  for (const a of dueAssets) {
    const ok = await liquidateAsset(a);
    if (ok) {
      failures.delete(a);
      retryAt.delete(a);
    } else {
      const n = (failures.get(a) ?? 0) + 1;
      failures.set(a, n);
      retryAt.set(a, Date.now() + Math.min(60_000, 2 ** n * cfg.pollMs)); // back off, up to a minute
    }
  }
}

/** Liquidates every due trade on one asset, batch by batch. Returns false if it gave up. */
async function liquidateAsset(a: Hex): Promise<boolean> {
  const name = code(a);
  for (let round = 0; round < 20; round++) {
    const exclude = new Set<string>();
    // up to 3 tries: a signer whose report the contract refuses is left out the next time
    for (let attempt = 0; attempt < 3; attempt++) {
      const { reports } = await fetchReports(cfg.signerUrls, [name], askAge());
      const p = pick(reports, a, sendAge(), exclude);
      if ('error' in p) {
        log(`${name}: price at a liquidation level, but no valid fresh prices: ${p.error}`);
        return false;
      }
      const ids = book.due(a, p.median).slice(0, cfg.maxBatch);
      if (!ids.length) return true; // the price moved back, or all done
      const r = await send(a, ids, p);
      if (r.kind === 'done') break; // next batch with fresh prices
      if (r.kind === 'pending') return true; // replaced on the next pass with fresh prices and a higher fee
      if (r.kind === 'none') return true;
      if (r.kind === 'badSigner' && r.signer) {
        exclude.add(r.signer.toLowerCase());
        continue;
      }
      return false;
    }
  }
  return true;
}

type SendResult = { kind: 'done' | 'pending' | 'none' | 'failed' } | { kind: 'badSigner'; signer?: string };

async function send(assetId: Hex, ids: bigint[], p: Picked): Promise<SendResult> {
  const name = code(assetId);
  let sim;
  try {
    // dry run first: no gas is spent if the other bot was faster or the price moved back
    sim = await pub.simulateContract({ ...engine, account, functionName: 'liquidate', args: [assetId, ids, p.prices] });
  } catch (e) {
    const bad = refusedSigner(e, p);
    status.lastError = `${new Date().toISOString()} ${name}: dry run failed: ${revertReason(e)}`;
    log(status.lastError.slice(25));
    return bad ? { kind: 'badSigner', signer: bad } : { kind: 'failed' };
  }
  if (sim.result === 0n) {
    // nothing to do (closed or liquidated meanwhile): re-read them rather than guess
    for (const id of ids) await readRange(id, 1n);
    return { kind: 'none' };
  }

  // never queue behind our own stuck transaction: send at the latest nonce, replacing it if pending
  const nonce = await pub.getTransactionCount({ address: account.address, blockTag: 'latest' });
  const est = await pub.estimateFeesPerGas();
  let maxFeePerGas = est.maxFeePerGas;
  let maxPriorityFeePerGas = est.maxPriorityFeePerGas;
  if (pending && pending.nonce === nonce) {
    const bump = (v: bigint) => (v * FEE_BUMP_PCT) / 100n;
    if (maxFeePerGas < bump(pending.maxFeePerGas)) maxFeePerGas = bump(pending.maxFeePerGas);
    if (maxPriorityFeePerGas < bump(pending.maxPriorityFeePerGas)) maxPriorityFeePerGas = bump(pending.maxPriorityFeePerGas);
    log(`${name}: replacing stuck transaction ${pending.hash} (nonce ${nonce}) with fresh prices and a higher fee`);
  } else if (pending) {
    pending = undefined; // it was mined (or dropped): the nonce moved on
  }

  log(`${name} at $${usd(p.median)} (signers ${p.signers.map((s) => s.slice(0, 8)).join(', ')}): liquidating ${sim.result} trade(s) #${ids.join(', #')}`);
  let hash: Hex;
  try {
    hash = await wallet.writeContract({
      ...engine,
      functionName: 'liquidate',
      args: [assetId, ids, p.prices],
      chain,
      nonce,
      maxFeePerGas,
      maxPriorityFeePerGas,
    });
  } catch (e) {
    const msg = revertReason(e);
    status.lastError = `${new Date().toISOString()} ${name}: send failed: ${msg}`;
    log(status.lastError.slice(25));
    if (/nonce too low|already known/i.test(msg)) pending = undefined;
    return { kind: 'failed' };
  }
  pending = { nonce, hash, maxFeePerGas, maxPriorityFeePerGas, sentAt: Date.now() };

  try {
    // the reports expire after liqAge seconds: waiting longer than that is pointless
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: (rules.liqAge + 5) * 1000 });
    pending = undefined;
    if (rc.status !== 'success') {
      status.lastError = `${new Date().toISOString()} ${name}: transaction ${hash} reverted`;
      log(status.lastError.slice(25));
      for (const id of ids) await readRange(id, 1n);
      return { kind: 'failed' };
    }
    const done = parseEventLogs({ abi: engineAbi, logs: rc.logs, eventName: 'TradeLiquidated' }).map((e) => e.args.tradeId);
    done.forEach((id) => book.remove(id));
    status.liquidations += done.length;
    status.txs = [{ at: new Date().toISOString(), asset: name, trades: done.map(String), tx: hash }, ...status.txs].slice(0, 20);
    log(`${name}: liquidated #${done.join(', #')} in block ${rc.blockNumber}, gas ${rc.gasUsed} (${formatUnits(rc.gasUsed * rc.effectiveGasPrice, 18)} POL), tx ${hash}`);
    return { kind: 'done' };
  } catch (e) {
    if (e instanceof WaitForTransactionReceiptTimeoutError || e instanceof TransactionReceiptNotFoundError) {
      log(`${name}: transaction ${hash} not mined within ${rules.liqAge + 5} s; it will be replaced with fresh prices`);
      return { kind: 'pending' };
    }
    status.lastError = `${new Date().toISOString()} ${name}: ${revertReason(e)}`;
    log(status.lastError.slice(25));
    return { kind: 'failed' };
  }
}

/** The signer whose report made the contract refuse the prices, if the revert names one. */
function refusedSigner(e: unknown, p: Picked): string | undefined {
  if (!(e instanceof BaseError)) return undefined;
  const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
  if (!(r instanceof ContractFunctionRevertedError) || !r.data) return undefined;
  const args = (r.data.args ?? []) as readonly unknown[];
  switch (r.data.errorName) {
    case 'InvalidPriceReportSignature':
    case 'PriceSignersNotSorted':
      return p.signers[Number(args[0])];
    case 'UnknownPriceSigner':
      return String(args[0]);
    case 'PriceReportStale':
    case 'PriceReportFromFuture': {
      const i = p.prices.findIndex((x) => x.observedAt === args[0]);
      return i >= 0 ? p.signers[i] : undefined;
    }
    default:
      return undefined;
  }
}

function revertReason(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) return `reverted ${r.data?.errorName ?? r.reason ?? ''}${r.data?.args ? ` (${r.data.args.join(', ')})` : ''}`;
    return e.shortMessage;
  }
  return (e as Error).message;
}

// ───────────── run ─────────────
let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    await check();
  } catch (e) {
    status.lastError = `${new Date().toISOString()} ${revertReason(e)}`;
    log(`check failed: ${status.lastError.slice(25)}`);
  } finally {
    busy = false;
  }
}

const server = createServer((req, res) => {
  if (req.url !== '/health') {
    res.writeHead(404).end();
    return;
  }
  // unhealthy when trades are watched but no asset has been priced for a while (signers or RPC down)
  const stalled = book.size > 0 && Date.now() - lastPricePass > Math.max(5 * cfg.pollMs, 30_000);
  res.writeHead(stalled ? 503 : 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(
    JSON.stringify({
      ok: !stalled,
      bot: account.address,
      chainId: cfg.chainId,
      engine: cfg.engine,
      registeredLiquidator: isLiquidator,
      paused,
      pol: formatUnits(pol, 18),
      watching: { leveragedTrades: book.size, assets: book.assets().map(code), scannedUpTo: (scannedTo - 1n).toString() },
      rules: { threshold: rules.threshold, maxSpreadBps: rules.maxSpreadBps, liquidationReportMaxAgeSec: rules.liqAge, signers: [...rules.signers] },
      pendingTx: pending ? { hash: pending.hash, nonce: pending.nonce, sentSecAgo: Math.round((Date.now() - pending.sentAt) / 1000) } : null,
      ...status,
    }),
  );
});

async function start() {
  const id = await pub.getChainId();
  if (id !== cfg.chainId) throw new Error(`RPC is chain ${id}, CHAIN_ID is ${cfg.chainId}`);
  await refreshRules();
  log(`watching engine ${cfg.engine} on chain ${id} · ${cfg.signerUrls.length} signer URLs, ${rules.threshold} of ${rules.signers.size} registered signers needed · POL ${formatUnits(pol, 18)}`);
  server.listen(cfg.port, cfg.host, () => log(`status on http://${cfg.host}:${cfg.port}/health`));
  setInterval(() => void refreshRules().catch((e: Error) => log(`rules refresh failed: ${e.message}`)), 15_000);
  setInterval(() => void tick(), cfg.pollMs);
  void tick();
}

start().catch((e: Error) => {
  console.error(`bot failed to start: ${e.message}`);
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => process.exit(0)));

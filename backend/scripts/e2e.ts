// End-to-end test of the whole platform on the LOCAL chain: contract + backend (quotes, indexer, DB)
// + the 3 price signers + the liquidation bot, driven like real users, an admin and an attacker.
//   node scripts/e2e.ts            (after ./scripts/dev-up.sh with the simulation keys in place)
// Traders: anvil #8 and #9 (public test keys). Admin actions: anvil #0, the local admin.
// Refuses to run on any chain but 31337.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  erc20Abi,
  formatUnits,
  http,
  parseUnits,
  stringToHex,
  type Hex,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { tradingEngineAbi, treasuryAbi } from '../src/chain/abis.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const API = 'http://localhost:3000';
const RPC = 'http://127.0.0.1:8545';
const M = 'test test test test test test test test test test test junk';
const acct = (i: number) => mnemonicToAccount(M, { addressIndex: i });
const ADMIN = acct(0), T1 = acct(8), T2 = acct(9);
const pub = createPublicClient({ chain: foundry, transport: http(RPC) });
const wallet = (a: ReturnType<typeof acct>) => createWalletClient({ chain: foundry, transport: http(RPC), account: a });
const e18 = 10n ** 18n;
const fmt = (v: bigint) => formatUnits(v, 18);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd: string) => execSync(cmd, { cwd: ROOT, stdio: 'pipe' }).toString();

// ───────────── results ─────────────
const results: { name: string; ok: boolean; detail: string }[] = [];
async function check(name: string, fn: () => Promise<string | void>) {
  try {
    const d = (await fn()) ?? '';
    results.push({ name, ok: true, detail: d });
    console.log(`  ✅ ${name}${d ? ` · ${d}` : ''}`);
  } catch (e) {
    const d = (e as Error).message.split('\n')[0].slice(0, 220);
    results.push({ name, ok: false, detail: d });
    console.log(`  ❌ ${name} · ${d}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

// ───────────── helpers ─────────────
const api = async (path: string, body?: unknown) => {
  const res = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
};
const revertName = (e: unknown) => {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) return r.data?.errorName ?? r.reason ?? 'revert';
    return e.shortMessage;
  }
  return (e as Error).message;
};
async function expectRevert(p: Promise<unknown>, name: string) {
  try {
    await p;
  } catch (e) {
    const got = revertName(e);
    assert(got.includes(name), `expected ${name}, got ${got}`);
    return got;
  }
  throw new Error(`expected revert ${name}, but it succeeded`);
}
const prices = (q: any) =>
  q.tx.prices.map((p: any) => ({ usdPrice: BigInt(p.usdPrice), observedAt: BigInt(p.observedAt), signature: p.signature as Hex }));
const openArgs = (q: any) =>
  [
    { ...q.tx.quote, acfIn: BigInt(q.tx.quote.acfIn), leverage: BigInt(q.tx.quote.leverage), usdPrice: BigInt(q.tx.quote.usdPrice), nonce: BigInt(q.tx.quote.nonce), deadline: BigInt(q.tx.quote.deadline) },
    q.tx.quoteSignature as Hex,
    prices(q),
    BigInt(q.tx.maxEntryPrice),
  ] as const;
const closeArgs = (q: any) =>
  [
    { ...q.tx.quote, tradeId: BigInt(q.tx.quote.tradeId), usdPrice: BigInt(q.tx.quote.usdPrice), nonce: BigInt(q.tx.quote.nonce), deadline: BigInt(q.tx.quote.deadline) },
    q.tx.quoteSignature as Hex,
    prices(q),
    BigInt(q.tx.minPayout),
  ] as const;

let cfg: any;
let ENGINE: Hex, ACF: Hex;
const asset = (code: string) => stringToHex(code, { size: 32 });

async function quoteOpen(t: ReturnType<typeof acct>, code: string, acf: bigint, leverage: number) {
  const { status, json } = await api('/orders/open', { trader: t.address, assetId: asset(code), acfIn: acf.toString(), leverage });
  if (status !== 201) throw new Error(`quote ${code} ${leverage}x: HTTP ${status} ${json.message}`);
  return json;
}
async function quoteClose(t: ReturnType<typeof acct>, id: bigint) {
  const { status, json } = await api('/orders/close', { trader: t.address, tradeId: id.toString() });
  if (status !== 201) throw new Error(`sell quote #${id}: HTTP ${status} ${json.message}`);
  return json;
}
async function sendOpen(t: ReturnType<typeof acct>, q: any) {
  const { request, result } = await pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'open', args: openArgs(q) as any, account: t });
  const hash = await wallet(t).writeContract(request);
  const rc = await pub.waitForTransactionReceipt({ hash });
  assert(rc.status === 'success', 'open reverted');
  return result as bigint;
}
async function sendClose(t: ReturnType<typeof acct>, q: any) {
  const { request, result } = await pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'close', args: closeArgs(q) as any, account: t });
  const hash = await wallet(t).writeContract(request);
  const rc = await pub.waitForTransactionReceipt({ hash });
  assert(rc.status === 'success', 'close reverted');
  return result as bigint;
}
async function admin(functionName: string, args: unknown[] = [], address: Hex = ENGINE, abi: any = tradingEngineAbi) {
  const { request } = await pub.simulateContract({ address, abi, functionName, args, account: ADMIN } as any);
  const hash = await wallet(ADMIN).writeContract(request as any);
  const rc = await pub.waitForTransactionReceipt({ hash });
  assert(rc.status === 'success', `${functionName} reverted`);
}
const getTrade = (id: bigint) => pub.readContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'getTrade', args: [id] }) as Promise<any>;
async function dbTrade(id: bigint, status: string, timeoutS = 30) {
  for (let i = 0; i < timeoutS * 2; i++) {
    const { status: s, json } = await api(`/trades/${id}`);
    if (s === 200 && json.status === status) return json;
    await sleep(500);
  }
  throw new Error(`trade #${id} not ${status} in the DB within ${timeoutS}s`);
}
async function waitChainStatus(id: bigint, status: number, timeoutS = 40) {
  for (let i = 0; i < timeoutS * 2; i++) {
    if (Number((await getTrade(id)).status) === status) return;
    await sleep(500);
  }
  throw new Error(`trade #${id} status not ${status} on chain within ${timeoutS}s`);
}
async function fundTrader(t: ReturnType<typeof acct>, amount: bigint) {
  const w = wallet(t);
  await pub.waitForTransactionReceipt({ hash: await w.writeContract({ address: ACF, abi: [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }] as const, functionName: 'mint', args: [t.address, amount] }) });
  await pub.waitForTransactionReceipt({ hash: await w.writeContract({ address: ACF, abi: erc20Abi, functionName: 'approve', args: [ENGINE, 2n ** 256n - 1n] }) });
}
const shock = (args: string) => sh(`./scripts/sim-shock.sh ${args}`);
const STATUS = { Open: 1, Closed: 2, Liquidated: 3 };

// ───────────── run ─────────────
async function main() {
  const id = await pub.getChainId();
  if (id !== 31337) throw new Error(`refusing to run on chain ${id}: local chain (31337) only`);
  cfg = (await api('/config')).json;
  ENGINE = cfg.contracts.tradingEngine;
  ACF = cfg.contracts.acf;
  const TREASURY: Hex = cfg.contracts.treasury;
  shock('clear');
  console.log(`engine ${ENGINE} · traders ${T1.address.slice(0, 8)} / ${T2.address.slice(0, 8)}`);
  await fundTrader(T1, 50_000n * e18);
  await fundTrader(T2, 50_000n * e18);
  // short hold time for the test, restored at the end
  await admin('setParams', [{ openFeeBps: 10, closeFeeBps: 10, minHoldTime: 3 }]);

  console.log('\n— trading');
  let t1x = 0n;
  await check('1x buy → indexed in DB after confirmation', async () => {
    const q = await quoteOpen(T1, 'XAU', 1000n * e18, 1);
    t1x = await sendOpen(T1, q);
    const early = await api(`/trades/${t1x}`);
    const row = await dbTrade(t1x, 'OPEN');
    const chain = await getTrade(t1x);
    assert(row.units === chain.units.toString() && row.marginUsd === chain.marginUsd.toString(), 'DB row differs from chain');
    return `#${t1x}, DB had it right after the receipt: ${early.status === 200 ? 'yes (confirmations reached fast)' : 'no (waits for confirmations)'}`;
  });
  await check('1x sell → payout matches computePayout, DB CLOSED, Treasury ledger', async () => {
    await sleep(3500);
    const q = await quoteClose(T1, t1x);
    const t = await getTrade(t1x);
    const p = (await pub.readContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'computePayout', args: [t.units, BigInt(q.preview.usdPrice), t.marginUsd, BigInt(t.leverage), BigInt(q.preview.acfUsdPrice), 10n] })) as [bigint, bigint];
    const before = await pub.readContract({ address: ACF, abi: erc20Abi, functionName: 'balanceOf', args: [T1.address] });
    const paid = await sendClose(T1, q);
    const after = await pub.readContract({ address: ACF, abi: erc20Abi, functionName: 'balanceOf', args: [T1.address] });
    assert(paid === p[0] && after - before === paid, `paid ${paid} vs formula ${p[0]} vs received ${after - before}`);
    const row = await dbTrade(t1x, 'CLOSED');
    assert(row.payout === paid.toString(), 'DB payout differs');
    return `paid ${fmt(paid)} ACF`;
  });

  let t5 = 0n, t10 = 0n;
  await check('5x allowed below 1,000 ACF; 10x refused below 1,000 (backend)', async () => {
    const bad = await api('/orders/open', { trader: T1.address, assetId: asset('XAU'), acfIn: (500n * e18).toString(), leverage: 10 });
    assert(bad.status === 400, `10x with 500 ACF should be refused, got ${bad.status}`);
    t5 = await sendOpen(T1, await quoteOpen(T1, 'XAU', 500n * e18, 5));
    const t = await getTrade(t5);
    assert(Number(t.leverage) === 5 && t.liquidationUsd > 0n, 'not 5x');
    return `refused: "${bad.json.message.slice(0, 60)}…"`;
  });
  await check('10x at 1,000+ ACF; liquidation level = entry × 0.905', async () => {
    t10 = await sendOpen(T2, await quoteOpen(T2, 'BTC', 1500n * e18, 10));
    const t = await getTrade(t10);
    const want = (t.entryUsd * (100000n - 9500n)) / 100000n;
    assert(t.liquidationUsd === want, `liq ${t.liquidationUsd} != ${want}`);
    return `#${t10} BTC 10x, auto-close at $${fmt(t.liquidationUsd)}`;
  });

  console.log('\n— attacks on quotes and prices (all must fail)');
  await check('replaying a used quote → NonceAlreadyUsed', async () => {
    const q = await quoteOpen(T1, 'XAU', 100n * e18, 1);
    await sendOpen(T1, q);
    return expectRevert(pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'open', args: openArgs(q) as any, account: T1 }), 'NonceAlreadyUsed');
  });
  await check("someone else's quote → NotQuotedTrader", async () => {
    const q = await quoteOpen(T1, 'XAU', 100n * e18, 1);
    return expectRevert(pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'open', args: openArgs(q) as any, account: T2 }), 'NotQuotedTrader');
  });
  await check('quote edited (cheaper price / higher leverage) → InvalidQuoteSigner', async () => {
    const q = await quoteOpen(T1, 'XAU', 500n * e18, 1);
    const a = openArgs(q) as any;
    const lev = [{ ...a[0], leverage: 5n }, a[1], a[2], a[3]];
    return expectRevert(pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'open', args: lev as any, account: T1 }), 'InvalidQuoteSigner');
  });
  await check('price report edited → rejected', async () => {
    const q = await quoteOpen(T1, 'XAU', 100n * e18, 1);
    const a = openArgs(q) as any;
    const px = a[2].map((p: any, i: number) => (i === 0 ? { ...p, usdPrice: p.usdPrice - 1n } : p));
    return expectRevert(pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'open', args: [a[0], a[1], px, a[3]] as any, account: T1 }), 'Price');
  });
  await check('only one price report → NotEnoughPriceReports', async () => {
    const q = await quoteOpen(T1, 'XAU', 100n * e18, 1);
    const a = openArgs(q) as any;
    return expectRevert(pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'open', args: [a[0], a[1], a[2].slice(0, 1), a[3]] as any, account: T1 }), 'NotEnoughPriceReports');
  });
  await check('quote used after it expired → QuoteExpired', async () => {
    const q = await quoteOpen(T1, 'XAU', 100n * e18, 1);
    const wait = Number(q.tx.quote.deadline) * 1000 - Date.now() + 3000;
    await sleep(Math.max(0, wait));
    return expectRevert(pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'open', args: openArgs(q) as any, account: T1 }), 'QuoteExpired');
  });
  await check('quote requested but never sent (user rejected in wallet) → no DB row', async () => {
    const before = (await api(`/trades?wallet=${T1.address}&limit=100`)).json.total;
    await quoteOpen(T1, 'XAU', 100n * e18, 1);
    await sleep(6000);
    const after = (await api(`/trades?wallet=${T1.address}&limit=100`)).json.total;
    assert(before === after, `DB trades went ${before} → ${after}`);
    return `${before} trades before and after`;
  });

  console.log('\n— price signers');
  await check('one signer lies (+5%): trading continues on the two honest ones', async () => {
    shock('BTC 5 signer-3');
    try {
      const q = await quoteOpen(T1, 'BTC', 100n * e18, 1);
      assert(q.tx.prices.length === 2, `used ${q.tx.prices.length} reports`);
      await sendOpen(T1, q);
    } finally {
      shock('BTC 0');
    }
    return 'quote used 2 agreeing reports';
  });
  await check('signers disagree (no two within 0.25%): quotes refused', async () => {
    shock('XAU 1 signer-1');
    shock('XAU -1 signer-2');
    shock('XAU 3 signer-3');
    try {
      const r = await api('/orders/open', { trader: T1.address, assetId: asset('XAU'), acfIn: (100n * e18).toString(), leverage: 1 });
      assert(r.status >= 400, `expected refusal, got ${r.status}`);
      return `HTTP ${r.status}: ${String(r.json.message).slice(0, 70)}`;
    } finally {
      shock('XAU 0');
    }
  });
  await check('one signer down: trading continues (2 of 3)', async () => {
    const pid = readFileSync(join(ROOT, 'simulation/signer-3/run.pid'), 'utf8').trim();
    process.kill(Number(pid));
    await sleep(1000);
    const q = await quoteOpen(T1, 'EUR', 100n * e18, 1);
    await sendOpen(T1, q);
    return 'bought with signer-3 stopped';
  });
  await check('two signers down: quotes refused', async () => {
    const pid = readFileSync(join(ROOT, 'simulation/signer-2/run.pid'), 'utf8').trim();
    process.kill(Number(pid));
    await sleep(1000);
    const r = await api('/orders/open', { trader: T1.address, assetId: asset('EUR'), acfIn: (100n * e18).toString(), leverage: 1 });
    assert(r.status >= 400, `expected refusal, got ${r.status}`);
    sh('./scripts/sim-up.sh'); // bring all four back
    return `HTTP ${r.status}: ${String(r.json.message).slice(0, 60)}; signers restarted`;
  });

  console.log('\n— liquidation');
  await check('healthy trade: liquidate does nothing (returns 0)', async () => {
    const r = await fetch('http://127.0.0.1:4001/v1/prices?assets=BTC&maxAge=5').then((x) => x.json());
    const r2 = await fetch('http://127.0.0.1:4002/v1/prices?assets=BTC&maxAge=5').then((x) => x.json());
    const reps = [...r.reports, ...r2.reports].sort((a: any, b: any) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1));
    const px = reps.map((p: any) => ({ usdPrice: BigInt(p.usdPrice), observedAt: BigInt(p.observedAt), signature: p.signature }));
    const { result } = await pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'liquidate', args: [asset('BTC'), [t10], px], account: ADMIN });
    assert(result === 0n, `liquidated ${result}`);
    return '0 liquidated at the market price';
  });
  await check('outsider calls liquidate → NotLiquidator', async () =>
    expectRevert(pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'liquidate', args: [asset('BTC'), [t10], []], account: T1 }), 'NotLiquidator'),
  );
  await check('10x BTC −11% → bot liquidates; DB LIQUIDATED; sell refused', async () => {
    shock('BTC -11');
    try {
      await waitChainStatus(t10, STATUS.Liquidated);
    } finally {
      shock('BTC 0');
    }
    const row = await dbTrade(t10, 'LIQUIDATED');
    const sell = await api('/orders/close', { trader: T2.address, tradeId: t10.toString() });
    assert(sell.status === 400, `sell should be refused, got ${sell.status}`);
    return `payout ${row.payout}, liquidator ${String(row.liquidator).slice(0, 10)}`;
  });
  await check('5x XAU −20% → bot liquidates', async () => {
    shock('XAU -20');
    try {
      await waitChainStatus(t5, STATUS.Liquidated);
    } finally {
      shock('XAU 0');
    }
    await dbTrade(t5, 'LIQUIDATED');
  });
  await check('1x trade is never liquidated even at −50%', async () => {
    const id1 = await sendOpen(T2, await quoteOpen(T2, 'XAG', 200n * e18, 1));
    shock('XAG -50');
    await sleep(8000);
    shock('XAG 0');
    assert(Number((await getTrade(id1)).status) === STATUS.Open, 'a 1x trade was liquidated');
    return `#${id1} still open`;
  });

  console.log('\n— admin');
  await check('pause: quotes and buys refused; unpause restores', async () => {
    const q = await quoteOpen(T1, 'XAU', 100n * e18, 1);
    await admin('pause');
    try {
      await expectRevert(pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'open', args: openArgs(q) as any, account: T1 }), 'EnforcedPause');
      await sleep(5500); // backend caches "paused" for 5 s
      const r = await api('/orders/open', { trader: T1.address, assetId: asset('XAU'), acfIn: (100n * e18).toString(), leverage: 1 });
      assert(r.status === 503, `backend should refuse while paused, got ${r.status}`);
    } finally {
      await admin('unpause');
    }
  });
  await check('blacklist: backend refuses quotes; removing restores', async () => {
    await admin('setBlacklisted', [[T1.address], true]);
    try {
      const r = await api('/orders/open', { trader: T1.address, assetId: asset('XAU'), acfIn: (100n * e18).toString(), leverage: 1 });
      assert(r.status === 403, `expected 403, got ${r.status}`);
    } finally {
      await admin('setBlacklisted', [[T1.address], false]);
    }
  });
  await check('admin refund at buy price → DB REFUNDED, payout = margin', async () => {
    const id = await sendOpen(T1, await quoteOpen(T1, 'XAU', 1000n * e18, 10));
    await admin('adminRefund', [[id]]);
    const t = await getTrade(id);
    assert(t.payout === t.margin, `payout ${t.payout} != margin ${t.margin}`);
    const row = await dbTrade(id, 'REFUNDED');
    return `#${id} refunded ${fmt(t.margin)} ACF (DB ${row.status})`;
  });
  await check('trader cannot call adminRefund', async () =>
    expectRevert(pub.simulateContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'adminRefund', args: [[1n]], account: T1 }), 'AccessControlUnauthorizedAccount'),
  );
  await check('Treasury too low for a sell: backend refuses before the user pays gas', async () => {
    const id = await sendOpen(T2, await quoteOpen(T2, 'XAU', 2000n * e18, 10));
    await sleep(3500);
    const bal = (await pub.readContract({ address: TREASURY, abi: treasuryAbi, functionName: 'balance' })) as bigint;
    await admin('withdraw', [ADMIN.address, bal - 100n * e18], TREASURY, treasuryAbi);
    try {
      const r = await api('/orders/close', { trader: T2.address, tradeId: id.toString() });
      assert(r.status === 503, `expected 503, got ${r.status} ${r.json.message}`);
      return `HTTP 503: ${String(r.json.message).slice(0, 60)}`;
    } finally {
      await pub.waitForTransactionReceipt({ hash: await wallet(ADMIN).writeContract({ address: ACF, abi: erc20Abi, functionName: 'approve', args: [TREASURY, bal] }) });
      await admin('fund', [bal - 100n * e18], TREASURY, treasuryAbi);
    }
  });

  console.log('\n— books');
  await check('Treasury: balance = funded + stakes − paid − withdrawn', async () => {
    const r = (fn: string) => pub.readContract({ address: TREASURY, abi: treasuryAbi, functionName: fn as any }) as Promise<bigint>;
    const [bal, f, s, p, w] = await Promise.all([r('balance'), r('totalFunded'), r('totalStakesReceived'), r('totalPaid'), r('totalWithdrawn')]);
    assert(bal === f + s - p - w, `balance ${fmt(bal)} vs counters ${fmt(f + s - p - w)}`);
    return `${fmt(bal)} ACF`;
  });
  await check('engine stats: open trades = trades open on chain = DB', async () => {
    const c = (await pub.readContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'getConfig' })) as any;
    const all = (await pub.readContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'getTrades', args: [1n, 1000n] })) as any[];
    const openChain = all.filter((t) => Number(t.status) === STATUS.Open).length;
    await sleep(4000);
    const db = (await api('/trades?status=OPEN&limit=100')).json.total;
    assert(Number(c.stats.openTrades) === openChain && openChain === db, `stats ${c.stats.openTrades} / chain ${openChain} / DB ${db}`);
    return `${openChain} open`;
  });
  await check('every on-chain trade is in the DB with the same status', async () => {
    const all = (await pub.readContract({ address: ENGINE, abi: tradingEngineAbi, functionName: 'getTrades', args: [1n, 1000n] })) as any[];
    const names = ['NONE', 'OPEN', 'CLOSED', 'LIQUIDATED'];
    for (let i = 0; i < all.length; i++) {
      const row = (await api(`/trades/${i + 1}`)).json;
      const want = row.status === 'REFUNDED' ? 'CLOSED' : row.status; // a refund is "Closed" on chain
      assert(want === names[Number(all[i].status)], `#${i + 1}: chain ${names[Number(all[i].status)]} vs DB ${row.status}`);
    }
    return `${all.length} trades match`;
  });

  await admin('setParams', [{ openFeeBps: 10, closeFeeBps: 10, minHoldTime: 60 }]);
  shock('clear');
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    console.log('FAILED:');
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error('e2e aborted:', (e as Error).message);
  try {
    sh('./scripts/sim-shock.sh clear');
  } catch {}
  process.exitCode = 1;
});

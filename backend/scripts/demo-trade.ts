// End-to-end demo: acts as a user wallet against a running backend.
//   TRADER_KEY=0x... [API_URL=http://localhost:3000] [RPC_URL=http://127.0.0.1:8545] node scripts/demo-trade.ts
// On a local/testnet MockACF it mints test ACF to the trader first.
import { createPublicClient, createWalletClient, erc20Abi, formatEther, formatUnits, http, parseAbi, parseEventLogs, parseUnits, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const API = process.env.API_URL ?? 'http://localhost:3000';
const RPC = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const account = privateKeyToAccount(process.env.TRADER_KEY as Hex);
const STAKE = parseUnits(process.env.STAKE ?? '1000', 18);
const LEVERAGE = Number(process.env.LEVERAGE ?? '10'); // 1, 5 (< 1000 ACF) or 10 (>= 1000 ACF)

const api = async (path: string, body?: unknown) => {
  const res = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fmt = (v: string | bigint) => formatUnits(BigInt(v), 18);

const engineAbi = parseAbi([
  'struct SignedPrice { uint256 usdPrice; uint256 observedAt; bytes signature; }',
  'struct OpenQuote { address trader; bytes32 assetId; uint256 acfIn; uint256 leverage; uint256 usdPrice; uint256 nonce; uint256 deadline; }',
  'struct CloseQuote { address trader; uint256 tradeId; uint256 usdPrice; uint256 nonce; uint256 deadline; }',
  'function open(OpenQuote q, bytes quoteSig, SignedPrice[] prices, uint256 maxEntryPrice) returns (uint256)',
  'function close(CloseQuote q, bytes quoteSig, SignedPrice[] prices, uint256 minPayout) returns (uint256)',
  'event TradeOpened(uint256 indexed tradeId, address indexed owner, bytes32 indexed assetId, uint256 acfIn, uint256 leverage, uint256 units, uint256 entryUsd, uint256 acfUsdPrice, uint256 fee, uint256 marginUsd, uint256 liquidationUsd, uint256 nonce)',
]);
type Quote = { quoteId: string; tx: { to: Hex; quote: Record<string, string>; quoteSignature: Hex; prices: { usdPrice: string; observedAt: string; signature: Hex }[]; maxEntryPrice?: string; minPayout?: string }; preview: Record<string, string>; expiresAt: string };
const big = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, /^\d+$/.test(v) ? BigInt(v) : v]));
const pricesArg = (q: Quote) => q.tx.prices.map((p) => ({ usdPrice: BigInt(p.usdPrice), observedAt: BigInt(p.observedAt), signature: p.signature }));

/** The backend saves a trade only once its block is final: wait until /trades/:id shows `status`. */
async function waitTrade(id: string, status: string) {
  for (let i = 0; i < 90; i++) {
    const { status: http, json } = await api(`/trades/${id}`);
    if (http === 200 && json.status === status) return json;
    await sleep(1000);
  }
  throw new Error(`trade #${id} not ${status} in the DB after 90s`);
}

const { json: cfg } = await api('/config');
const chain = { id: cfg.chainId, name: 'local', nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ chain, transport: http(RPC), account });
const ASSET = process.env.ASSET ?? 'XAU';
const xau = cfg.assets.find((a: { code: string }) => a.code === ASSET);
console.log(`Trader ${account.address}  engine ${cfg.contracts.tradingEngine}`);

// 0. test ACF + one-time approval
const bal = await pub.readContract({ address: cfg.contracts.acf, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] });
if (bal < STAKE * 2n) {
  const h = await wallet.writeContract({ address: cfg.contracts.acf, abi: parseAbi(['function mint(address,uint256)']), functionName: 'mint', args: [account.address, STAKE * 10n] });
  await pub.waitForTransactionReceipt({ hash: h });
}
const h = await wallet.writeContract({ address: cfg.contracts.acf, abi: erc20Abi, functionName: 'approve', args: [cfg.contracts.tradingEngine, 2n ** 256n - 1n] });
await pub.waitForTransactionReceipt({ hash: h });
const before = await pub.readContract({ address: cfg.contracts.acf, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] });
const polBefore = await pub.getBalance({ address: account.address });
console.log(`ACF balance: ${fmt(before)}`);
let gasPaid = 0n;

// 1. BUY: quote from the backend, then the trader's own wallet sends it
const t0 = Date.now();
const { status: s1, json: q1 } = await api('/orders/open', { trader: account.address, assetId: xau.assetId, acfIn: STAKE.toString(), leverage: LEVERAGE });
if (s1 !== 201) { console.log(`BUY quote -> HTTP ${s1} ${q1.message}`); process.exit(1); }
const buyQuote = q1 as Quote;
console.log(`\nBUY quote ${buyQuote.quoteId.slice(0, 8)}: ${ASSET} $${fmt(buyQuote.preview.usdPrice)} ${LEVERAGE}x, position $${fmt(buyQuote.preview.positionUsd)}, liquidation $${fmt(buyQuote.preview.liquidationUsd)}, ${buyQuote.tx.prices.length} signed prices, expires ${buyQuote.expiresAt}`);

// negative check: someone else cannot use this quote
const other = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'); // anvil #1 (quote key, has POL)
try {
  await pub.simulateContract({ account: other, address: buyQuote.tx.to, abi: engineAbi, functionName: 'open', args: [big(buyQuote.tx.quote) as never, buyQuote.tx.quoteSignature, pricesArg(buyQuote), 2n ** 256n - 1n] });
  console.log('Other wallet using the quote -> UNEXPECTEDLY ALLOWED');
} catch (e) { console.log(`Other wallet using the quote -> rejected (${(e as Error).message.match(/NotQuotedTrader|reverted[^\n]*/)?.[0]})`); }

const maxEntry = BigInt(buyQuote.tx.maxEntryPrice!); // 0.5% for ACF/USD moves
const buyTx = await wallet.writeContract({ address: buyQuote.tx.to, abi: engineAbi, functionName: 'open', args: [big(buyQuote.tx.quote) as never, buyQuote.tx.quoteSignature, pricesArg(buyQuote), maxEntry] });
const r1 = await pub.waitForTransactionReceipt({ hash: buyTx });
gasPaid += r1.gasUsed * r1.effectiveGasPrice;
console.log(`BUY tx ${r1.status} in block ${r1.blockNumber}, gas ${r1.gasUsed} paid by the trader (${formatEther(r1.gasUsed * r1.effectiveGasPrice)} POL)`);
const tradeId = parseEventLogs({ abi: engineAbi, logs: r1.logs, eventName: 'TradeOpened' })[0].args.tradeId.toString();
const opened = await waitTrade(tradeId, 'OPEN');
console.log(`BUY in the DB after ${Date.now() - t0}ms (finalised block)  trade #${tradeId} ${opened.leverage}x @ $${fmt(opened.entryUsd)}`);

// 2. SELL after min hold time
const hold = Number(cfg.params.minHoldTime) + 3;
console.log(`\nWaiting ${hold}s (min hold time)...`);
await sleep(hold * 1000);
const t1 = Date.now();
const { status: s2, json: q2 } = await api('/orders/close', { trader: account.address, tradeId });
if (s2 !== 201) { console.log(`SELL quote -> HTTP ${s2} ${q2.message}`); process.exit(1); }
const sellQuote = q2 as Quote;
console.log(`SELL quote: ${ASSET} $${fmt(sellQuote.preview.usdPrice)}, PnL $${fmt(sellQuote.preview.pnlUsd)}, payout ${fmt(sellQuote.preview.payout)} ACF`);
const minPayout = BigInt(sellQuote.tx.minPayout!);
const sellTx = await wallet.writeContract({ address: sellQuote.tx.to, abi: engineAbi, functionName: 'close', args: [big(sellQuote.tx.quote) as never, sellQuote.tx.quoteSignature, pricesArg(sellQuote), minPayout] });
const r2 = await pub.waitForTransactionReceipt({ hash: sellTx });
gasPaid += r2.gasUsed * r2.effectiveGasPrice;
console.log(`SELL tx ${r2.status}, gas ${r2.gasUsed} paid by the trader`);
const tr = await waitTrade(tradeId, 'CLOSED');
console.log(`SELL in the DB after ${Date.now() - t1}ms`);
const after = await pub.readContract({ address: cfg.contracts.acf, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] });
const polAfter = await pub.getBalance({ address: account.address });
console.log(`\nTrade #${tr.tradeId} ${tr.status}: stake ${fmt(tr.acfIn)} ACF -> payout ${fmt(tr.payout)} ACF, PnL ${fmt(tr.pnl)} ACF ($${fmt(tr.pnlUsd ?? '0')} in USD)`);
console.log(`Entry $${fmt(tr.entryUsd)} -> exit $${fmt(tr.exitUsd)}; no ACF execution fee`);
console.log(`Wallet ACF: ${fmt(before)} -> ${fmt(after)} (diff ${fmt(after - before)})`);
console.log(`Trader POL spent on buy+sell gas: ${formatEther(gasPaid)} (wallet ${formatEther(polBefore)} -> ${formatEther(polAfter)})`);

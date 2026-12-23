// Saves every open position (owner, asset, stake, units, leverage, entry USD price, liquidation price) read straight from the chain,
// e.g. before or right after switching Treasury. Needs only an RPC URL and the engine address.
//   RPC_URL=https://polygon-rpc.com ENGINE=0x... node scripts/export-positions.ts [out.json]
import { writeFileSync } from 'node:fs';
import { createPublicClient, http, type Address } from 'viem';
import { tradingEngineAbi } from '../src/chain/abis.ts';
import { exportOpenPositions } from '../src/trades/positions-export.ts';
import { ALL_ASSETS } from '../src/common/assets.ts';

const rpc = process.env.RPC_URL;
const engine = process.env.ENGINE as Address;
if (!rpc || !engine) throw new Error('set RPC_URL and ENGINE');
const out = process.argv[2] ?? `positions-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;

const pc = createPublicClient({ transport: http(rpc, { batch: true }) });
const [chainId, block] = await Promise.all([pc.getChainId(), pc.getBlockNumber()]);
// read everything at one block, so the snapshot is consistent
const read = <T>(functionName: string, args: unknown[] = []) =>
  pc.readContract({ address: engine, abi: tradingEngineAbi, functionName, args, blockNumber: block } as never) as Promise<T>;

const nextTradeId = await read<bigint>('nextTradeId');
const snapshot = await exportOpenPositions({
  engine, chainId, block, nextTradeId,
  getTrade: (id) => read('getTrade', [id]),
  assetCodes: Object.fromEntries(Object.values(ALL_ASSETS).map((a) => [a.id, a.code])),
});
writeFileSync(out, JSON.stringify(snapshot, null, 2));
console.log(`block ${block}: ${snapshot.open.length} open positions of ${snapshot.tradesScanned} trades, ` +
  `${snapshot.byOwner.length} wallets, total stake ${Number(BigInt(snapshot.totalStakeAcf) / 10n ** 14n) / 1e4} ACF → ${out}`);

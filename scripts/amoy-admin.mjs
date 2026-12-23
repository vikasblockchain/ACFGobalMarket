// Admin actions on the Amoy deployment, signed with the key in amoy/.env (via scripts/amoy-admin.sh;
// the key is read from the environment, never from the command line, and never printed).
//
//   status                  who holds every admin role, balances, ACF price source and owner
//   lock-price              deploy an owner-only ACF/USD test price ($1.00) and point the engine at it
//   fund <ACF>              approve + Treasury.fund: put ACF from the admin wallet into the Treasury
//   withdraw <ACF|all> [to] Treasury.withdraw: take ACF out (default: back to the admin wallet)
//   retire                  before a redeploy: refund every open trade at its buy price (to its owner)
//                           and withdraw the whole Treasury to the admin wallet
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const require = createRequire(join(ROOT, 'backend', 'package.json'));
const { createPublicClient, createWalletClient, http, parseAbi, parseUnits, formatUnits, keccak256, toHex, toFunctionSelector } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { polygonAmoy } = require('viem/chains');

let key = (process.env.DEPLOYER_PRIVATE_KEY || '').trim();
if (/^[0-9a-fA-F]{64}$/.test(key)) key = `0x${key}`;
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('DEPLOYER_PRIVATE_KEY missing in amoy/.env');
const account = privateKeyToAccount(key);
const dep = JSON.parse(readFileSync(join(ROOT, 'amoy', 'deployment.json'), 'utf8'));
const transport = http(process.env.RPC_URL);
const pub = createPublicClient({ chain: polygonAmoy, transport });
const wallet = createWalletClient({ chain: polygonAmoy, account, transport });
if ((await pub.getChainId()) !== 80002) throw new Error('RPC_URL is not Amoy');

const roleAbi = parseAbi([
  'function getRoleMemberCount(bytes32 role) view returns (uint256)',
  'function getRoleMember(bytes32 role, uint256 index) view returns (address)',
]);
const engineAbi = parseAbi([
  'function acfPriceSource() view returns (address source, bytes4 selector, uint8 decimals)',
  'function acfUsdPrice() view returns (uint256)',
  'function setAcfPriceSource(address source, bytes4 selector, uint8 decimals)',
  'function nextTradeId() view returns (uint256)',
  'function adminRefund(uint256[] ids) returns (uint256 refunded, uint256 total)',
]);
const treasuryAbi = parseAbi(['function balance() view returns (uint256)', 'function fund(uint256 amount)', 'function withdraw(address to, uint256 amount)']);
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)']);
const ownedAbi = parseAbi(['function owner() view returns (address)']);

const ADMIN = '0x0000000000000000000000000000000000000000000000000000000000000000';
const role = (name) => keccak256(toHex(name));
const fmt = (v) => `${formatUnits(v, 18)} ACF`;

async function members(address, r) {
  const n = await pub.readContract({ address, abi: roleAbi, functionName: 'getRoleMemberCount', args: [r] });
  const out = [];
  for (let i = 0n; i < n; i++) out.push(await pub.readContract({ address, abi: roleAbi, functionName: 'getRoleMember', args: [r, i] }));
  return out;
}

async function send(label, req) {
  const hash = await wallet.writeContract(req);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== 'success') throw new Error(`${label}: transaction ${hash} reverted`);
  console.log(`  ✔ ${label}  tx ${hash}`);
  return rc;
}

async function status() {
  const src = await pub.readContract({ address: dep.tradingEngine, abi: engineAbi, functionName: 'acfPriceSource' });
  let owner = 'none (anyone can set it!)';
  try {
    owner = await pub.readContract({ address: src[0], abi: ownedAbi, functionName: 'owner' });
  } catch {}
  const rows = [
    ['TradingEngine admin', await members(dep.tradingEngine, ADMIN)],
    ['TradingEngine guardian (pause)', await members(dep.tradingEngine, role('GUARDIAN_ROLE'))],
    ['Treasury admin (fund/withdraw)', await members(dep.treasury, ADMIN)],
    ['Treasury ENGINE_ROLE (pays sells)', await members(dep.treasury, role('ENGINE_ROLE'))],
  ];
  console.log(`your admin wallet  ${account.address}`);
  for (const [k, v] of rows) console.log(`  ${k.padEnd(34)} ${v.join(', ')}${v.length === 1 && v[0] === account.address ? '  ← you' : ''}`);
  console.log(`  ACF/USD price source               ${src[0]} (owner ${owner}${owner === account.address ? '  ← you' : ''})  price $${formatUnits(await pub.readContract({ address: dep.tradingEngine, abi: engineAbi, functionName: 'acfUsdPrice' }), 18)}`);
  console.log(`  Treasury balance                   ${fmt(await pub.readContract({ address: dep.treasury, abi: treasuryAbi, functionName: 'balance' }))}`);
  console.log(`  your ACF                           ${fmt(await pub.readContract({ address: dep.acf, abi: erc20, functionName: 'balanceOf', args: [account.address] }))}`);
  console.log(`  your POL                           ${formatUnits(await pub.getBalance({ address: account.address }), 18)}`);
}

async function lockPrice() {
  const art = JSON.parse(readFileSync(join(ROOT, 'contracts', 'out', 'MockAcfPriceSource.sol', 'MockAcfPriceSource.json'), 'utf8'));
  const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object });
  const rc = await pub.waitForTransactionReceipt({ hash });
  const addr = rc.contractAddress;
  console.log(`  ✔ owner-only ACF/USD price deployed at ${addr} (owner: you)  tx ${hash}`);
  await send('engine now reads ACF/USD from it', {
    address: dep.tradingEngine, abi: engineAbi, functionName: 'setAcfPriceSource',
    args: [addr, toFunctionSelector('priceE18()'), 18],
  });
  dep.acfPriceSource = addr;
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(ROOT, 'amoy', 'deployment.json'), JSON.stringify(dep, null, 2) + '\n');
}

async function fund(amountStr) {
  const amount = parseUnits(amountStr, 18);
  const bal = await pub.readContract({ address: dep.acf, abi: erc20, functionName: 'balanceOf', args: [account.address] });
  if (bal < amount) throw new Error(`you have ${fmt(bal)}, cannot fund ${amountStr} ACF`);
  const allowance = await pub.readContract({ address: dep.acf, abi: erc20, functionName: 'allowance', args: [account.address, dep.treasury] });
  if (allowance < amount) await send(`approve Treasury for ${amountStr} ACF`, { address: dep.acf, abi: erc20, functionName: 'approve', args: [dep.treasury, amount] });
  await send(`Treasury funded with ${amountStr} ACF`, { address: dep.treasury, abi: treasuryAbi, functionName: 'fund', args: [amount] });
}

async function withdraw(amountStr, to = account.address) {
  const bal = await pub.readContract({ address: dep.treasury, abi: treasuryAbi, functionName: 'balance' });
  const amount = amountStr === 'all' ? bal : parseUnits(amountStr, 18);
  if (amount === 0n) return console.log('  Treasury is empty');
  await send(`withdrew ${fmt(amount)} to ${to}`, { address: dep.treasury, abi: treasuryAbi, functionName: 'withdraw', args: [to, amount] });
}

async function retire() {
  const next = await pub.readContract({ address: dep.tradingEngine, abi: engineAbi, functionName: 'nextTradeId' });
  const ids = Array.from({ length: Number(next) - 1 }, (_, i) => BigInt(i + 1));
  if (ids.length) {
    // adminRefund skips trades that are not open; each owner gets stake minus the open fee
    const { result } = await pub.simulateContract({ address: dep.tradingEngine, abi: engineAbi, functionName: 'adminRefund', args: [ids], account });
    if (result[0] > 0n) await send(`refunded ${result[0]} open trade(s), ${fmt(result[1])} to their owners`, { address: dep.tradingEngine, abi: engineAbi, functionName: 'adminRefund', args: [ids] });
    else console.log('  no open trades');
  }
  await withdraw('all');
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'status') await status();
else if (cmd === 'lock-price') await lockPrice();
else if (cmd === 'fund' && /^\d+(\.\d+)?$/.test(a ?? '')) await fund(a);
else if (cmd === 'withdraw' && (a === 'all' || /^\d+(\.\d+)?$/.test(a ?? ''))) await withdraw(a, b);
else if (cmd === 'retire') await retire();
else console.log('usage: amoy-admin.sh status | lock-price | fund <ACF> | withdraw <ACF|all> [to] | retire');

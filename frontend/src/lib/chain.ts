import { createPublicClient, defineChain, fallback, http, parseAbi, type Chain } from 'viem';
import { polygon, polygonAmoy } from 'viem/chains';
import { RPC_URL } from './env';

export const engineAbi = parseAbi([
  'function paused() view returns (bool)',
  'function nextTradeId() view returns (uint256)',
  'function acfUsdPrice() view returns (uint256)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function pause()',
  'function unpause()',
  'function adminRefund(uint256[] ids) returns (uint256 refunded, uint256 total)',
  'function adminRefund(uint256[] ids) returns (uint256 refunded, uint256 total)',
  'function cancelNonce(uint256 nonce)',
  // trading: the user's wallet sends these with a quote from the backend, and pays the POL gas
  'struct SignedPrice { uint256 usdPrice; uint256 observedAt; bytes signature; }',
  'struct OpenQuote { address trader; bytes32 assetId; uint256 acfIn; uint256 leverage; uint256 usdPrice; uint256 nonce; uint256 deadline; }',
  'struct CloseQuote { address trader; uint256 tradeId; uint256 usdPrice; uint256 nonce; uint256 deadline; }',
  'function open(OpenQuote q, bytes quoteSig, SignedPrice[] prices, uint256 maxEntryPrice) returns (uint256)',
  'function close(CloseQuote q, bytes quoteSig, SignedPrice[] prices, uint256 minPayout) returns (uint256)',
]);

export const treasuryAbi = parseAbi(['function fund(uint256 amount)']);

export const acfAbi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function mint(address to, uint256 amount)', // MockACF only (testnets)
]);

export const ADMIN_ROLE = '0x0000000000000000000000000000000000000000000000000000000000000000' as const;

/** VITE_RPC_URL replaces the built-in public RPC (used for reads and when MetaMask adds the network). */
/** VITE_RPC_URL may list several RPCs, comma separated: the first is used, the rest are fallbacks. */
const rpcList = (): string[] =>
  ((import.meta.env.VITE_RPC_URL as string | undefined) ?? '').split(',').map((u) => u.trim()).filter(Boolean);
const withRpc = (c: Chain): Chain => {
  const urls = rpcList();
  return urls.length ? { ...c, rpcUrls: { default: { http: urls } } } : c;
};

export function chainFor(id: number): Chain {
  if (id === polygon.id) return withRpc(polygon);
  if (id === polygonAmoy.id) return withRpc(polygonAmoy);
  return defineChain({
    id,
    name: id === 31337 ? 'Local Anvil' : `Chain ${id}`,
    nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
    rpcUrls: { default: { http: [RPC_URL] } },
  });
}

/** Reads go to the first RPC; if it is slow or refuses (free plans rate-limit), the next one takes over. */
export const makePublicClient = (chain: Chain) => {
  const urls = chain.id === 31337 ? [RPC_URL.split(',')[0]] : chain.rpcUrls.default.http;
  const transport = urls.length > 1 ? fallback(urls.map((u) => http(u, { timeout: 8_000 })), { rank: false }) : http(urls[0]);
  return createPublicClient({ chain, transport, pollingInterval: 1_000 });
};

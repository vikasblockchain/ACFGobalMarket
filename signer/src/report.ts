import { type Address, type Hex, type LocalAccount } from 'viem';

/** Must match TradingEngine: EIP712("ACF Trading", "1") and PRICE_REPORT_TYPEHASH. */
export const PRICE_REPORT_TYPES = {
  PriceReport: [
    { name: 'assetId', type: 'bytes32' },
    { name: 'usdPrice', type: 'uint256' },
    { name: 'observedAt', type: 'uint256' },
  ],
} as const;

export function domain(chainId: number, engine: Address) {
  return { name: 'ACF Trading', version: '1', chainId, verifyingContract: engine } as const;
}

export interface SignedReport {
  asset: string;
  assetId: Hex;
  usdPrice: string; // 18 decimals, as a decimal string
  observedAt: number; // unix seconds: when this signer received the quote
  tickAt: number; // unix seconds: market time of the quote
  source: 'ws' | 'rest';
  signer: Address;
  signature: Hex;
}

export async function signReport(
  account: LocalAccount,
  chainId: number,
  engine: Address,
  r: { asset: string; assetId: Hex; usdPrice: bigint; observedAt: number; tickAt: number; source: 'ws' | 'rest' },
): Promise<SignedReport> {
  const signature = await account.signTypedData({
    domain: domain(chainId, engine),
    types: PRICE_REPORT_TYPES,
    primaryType: 'PriceReport',
    message: { assetId: r.assetId, usdPrice: r.usdPrice, observedAt: BigInt(r.observedAt) },
  });
  return { ...r, usdPrice: r.usdPrice.toString(), signer: account.address, signature };
}

import { useState } from 'react';
import { maxUint256, type PublicClient } from 'viem';
import { api, type AppConfig, type Position, type Quote } from './api';
import { acfAbi, engineAbi } from './chain';
import { BPS } from './format';
import { useWallet } from './wallet';
import { errMsg, useToast } from '../components/Toasts';

const big = (o: Record<string, string>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, /^\d+$/.test(v) ? BigInt(v) : v]));

/** Buy, sell and one-time approval, shared by the order panel and the positions table. */
export function useTradeActions(cfg: AppConfig, pub: PublicClient, onChange: () => void) {
  const w = useWallet();
  const toast = useToast();
  const [busy, setBusy] = useState<string>();
  const chainTime = async () => (await pub.getBlock()).timestamp;

  /**
   * Sends a quoted trade from the user's wallet (the user pays the POL gas). `limit` is the
   * slippage guard: max entry price for a buy, min payout for a sell. Resolves when mined.
   */
  const send = async (q: Quote, limit: bigint) => {
    if (!w.client || !w.address) throw new Error('Wallet not connected');
    const prices = q.tx.prices.map((p) => ({ usdPrice: BigInt(p.usdPrice), observedAt: BigInt(p.observedAt), signature: p.signature }));
    const secs = Math.max(1, Math.round((Date.parse(q.expiresAt) - Date.now()) / 1000));
    toast('info', `Confirm in your wallet within ${secs}s (network fee paid in POL)…`);
    const hash = await w.client.writeContract({
      account: w.client.account ?? w.address, chain: w.client.chain, address: q.tx.to, abi: engineAbi,
      functionName: q.tx.functionName,
      args: [big(q.tx.quote) as never, q.tx.quoteSignature, prices, limit],
    });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error('Transaction reverted');
    return receipt;
  };

  const sell = async (t: Position, slippagePct: number) => {
    if (!w.client || !w.address || !t.current) return;
    setBusy(t.tradeId);
    try {
      const slipBps = BigInt(Math.round(slippagePct * 100));
      const q = await api.quoteClose(w.address, t.tradeId);
      await send(q, (BigInt(q.preview.payout) * (BPS - slipBps)) / BPS);
      toast('ok', `Sold trade #${t.tradeId} for ${(Number(BigInt(q.preview.payout) / 10n ** 14n) / 1e4).toFixed(2)} ACF`);
      onChange();
    } catch (e) {
      toast('err', `Sell failed: ${errMsg(e)}`);
    } finally {
      setBusy(undefined);
    }
  };

  const approve = async () => {
    if (!w.client || !w.address) return;
    setBusy('approve');
    try {
      toast('info', 'Approve ACF in your wallet (one-time, small gas fee)…');
      const hash = await w.client.writeContract({
        account: w.client.account ?? w.address, chain: w.client.chain,
        address: cfg.contracts.acf, abi: acfAbi, functionName: 'approve', args: [cfg.contracts.tradingEngine, maxUint256],
      });
      await pub.waitForTransactionReceipt({ hash });
      toast('ok', 'Trading enabled for your wallet');
      onChange();
    } catch (e) {
      toast('err', `Approval failed: ${errMsg(e)}`);
    } finally {
      setBusy(undefined);
    }
  };

  return { busy, setBusy, send, sell, approve, chainTime };
}

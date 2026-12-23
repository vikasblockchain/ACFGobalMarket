import { useState } from 'react';
import { parseUnits } from 'viem';
import type { AppConfig, Stats } from '../lib/api';
import { acfAbi, engineAbi, treasuryAbi } from '../lib/chain';
import { fmt } from '../lib/format';
import { useWallet } from '../lib/wallet';
import type { AccountState } from '../lib/app';
import { Stat } from './ui';
import { errMsg, useToast } from './Toasts';

export function System({ cfg, stats, acct, acfUsd }: { cfg: AppConfig; stats?: Stats; acct?: AccountState; acfUsd: bigint }) {
  const p = cfg.params;
  return (
    <>
      {stats ? (
        <>
          <div className="stats">
            <Stat label="Treasury balance" value={`${fmt(stats.treasury.balance, 2)} ACF`} />
            <Stat label="Trades liquidated" value={String(stats.tradesLiquidated)} />
            <Stat label="Trading" value={stats.paused ? 'PAUSED' : 'live'} cls={stats.paused ? 'neg' : 'pos'} />
          </div>
          <h3>Quote keys</h3>
          {stats.quoteSigners ? (
            <table>
              <thead><tr><th>Slot</th><th>Address (public)</th><th>This backend</th></tr></thead>
              <tbody>
                {([0, 1] as const).map((slot) => (
                  <tr key={slot}>
                    <td><b>{slot}</b></td>
                    <td className="mono">{slot === 0 ? stats.quoteSigners!.slot0 : stats.quoteSigners!.slot1}</td>
                    <td>{stats.quoteSigner.slot === slot ? <span className="pos">signs with this key</span> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="muted">The deployed contract has no quoteSigners() getter yet (redeploy to see the two keys).</p>}
          {stats.quoteSigners && stats.quoteSigner.slot === null && (
            <p className="neg">This backend's key {stats.quoteSigner.address} is in neither slot: every trade it quotes will be rejected.</p>
          )}
          <p className="foot muted">A quote signed by either key is accepted. The admin replaces one with setQuoteSigner(slot, newAddress).</p>
          <h3>Liquidation bots</h3>
          <table>
            <thead><tr><th>Slot</th><th>Address (public)</th></tr></thead>
            <tbody>
              <tr><td><b>0</b></td><td className="mono">{stats.liquidators.slot0}</td></tr>
              <tr><td><b>1</b></td><td className="mono">{stats.liquidators.slot1}</td></tr>
            </tbody>
          </table>
          <p className="foot muted">Only these two wallets (and the admin) can close leveraged trades at a {cfg.leverage.liquidationLossBps / 100}% loss. The admin replaces one with setLiquidator(slot, newAddress).</p>
          <h3>Exposure</h3>
          <table>
            <thead><tr><th>Asset</th><th className="r">Open interest (ACF)</th><th className="r">New buys</th></tr></thead>
            <tbody>
              {stats.exposure.map((e) => (
                <tr key={e.asset}>
                  <td><b>{e.asset}</b></td>
                  <td className="r mono">{fmt(e.oi, 2)}</td>
                  <td className={`r ${e.tradable ? 'pos' : 'muted'}`}>{e.tradable ? 'listed' : 'delisted'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="foot muted">
            Quote key {stats.quoteSigner.address} (signs quotes only, holds no funds, pays no gas) · indexer at {stats.indexer.finality === 'finalized' ? 'finalised' : 'confirmed'} block {stats.indexer.lastBlock ?? '—'} · API credits {stats.priceCredits.minute}/min {stats.priceCredits.day}/day
          </p>
        </>
      ) : <p className="muted">Loading…</p>}

      <h3>Contract parameters</h3>
      <dl className="kv grid">
        <dt>Open / close fee</dt><dd>{p.openFeeBps / 100}% / {p.closeFeeBps / 100}%</dd>
        <dt>Network fee</dt><dd>POL gas, paid by each trader's own wallet</dd>
        <dt>Trade size</dt><dd>any amount (no minimum or maximum)</dd>
        <dt>Min hold time</dt><dd>{p.minHoldTime}s</dd>
        <dt>Payout cap</dt><dd>none: payout follows the price</dd>
        <dt>Leverage</dt><dd>1x; {cfg.leverage.lowLeverage}x below {fmt(cfg.leverage.highLeverageFrom, 0)} ACF; {cfg.leverage.highLeverage}x from {fmt(cfg.leverage.highLeverageFrom, 0)} ACF</dd>
        <dt>Liquidation</dt><dd>at a {cfg.leverage.liquidationLossBps / 100}% loss, on the asset's USD price</dd>
        <dt>ACF/USD</dt><dd>{fmt(acfUsd, 6)}</dd>
        <dt>Contracts</dt><dd className="mono small">engine {cfg.contracts.tradingEngine}<br />treasury {cfg.contracts.treasury}<br />ACF {cfg.contracts.acf}</dd>
      </dl>

      {acct?.isAdmin && <Admin cfg={cfg} acct={acct} acfUsd={acfUsd} />}
    </>
  );
}

function Admin({ cfg, acct, acfUsd }: { cfg: AppConfig; acct: AccountState; acfUsd: bigint }) {
  const w = useWallet();
  const toast = useToast();
  const [fundAmt, setFundAmt] = useState('100000');

  /** Runs the given txs one after another, waiting for each receipt. */
  const tx = async (label: string, ...steps: (() => Promise<`0x${string}`>)[]) => {
    try {
      for (const step of steps) {
        const hash = await step();
        await acct.pub.waitForTransactionReceipt({ hash });
      }
      toast('ok', `${label} done`);
      acct.refresh();
    } catch (e) {
      toast('err', `${label} failed: ${errMsg(e)}`);
    }
  };
  const c = w.client!;
  const base = { account: c.account ?? w.address!, chain: c.chain } as const;
  const engine = cfg.contracts.tradingEngine;

  return (
    <section className="admin-box">
      <h3>Admin (you hold DEFAULT_ADMIN_ROLE)</h3>
      <div className="admin-row">
        <span>Trading is <b className={acct.paused ? 'neg' : 'pos'}>{acct.paused ? 'paused' : 'live'}</b></span>
        <button className="warn" onClick={() => tx(acct.paused ? 'Unpause' : 'Pause', () =>
          c.writeContract({ ...base, address: engine, abi: engineAbi, functionName: acct.paused ? 'unpause' : 'pause' }),
        )}>{acct.paused ? 'Unpause' : 'Pause'}</button>
      </div>
      <div className="admin-row">
        <span>Refund all open trades at their buy price <span className="muted">(admin only; traders cannot refund themselves)</span></span>
        <button className="warn" onClick={async () => {
          // every trade id so far; the contract skips the ones that are not open
          const next = await acct.pub.readContract({ address: engine, abi: engineAbi, functionName: 'nextTradeId' });
          const ids = Array.from({ length: Number(next) - 1 }, (_, i) => BigInt(i + 1));
          if (!ids.length || !confirm(`Refund EVERY open trade at its buy price (stake minus the open fee) from the Treasury?`)) return;
          const batches: bigint[][] = [];
          for (let i = 0; i < ids.length; i += 100) batches.push(ids.slice(i, i + 100));
          await tx('Refund all open trades', ...batches.map((b) => () =>
            c.writeContract({ ...base, address: engine, abi: engineAbi, functionName: 'adminRefund', args: [b] })));
        }}>Refund all</button>
      </div>
      <div className="admin-row">
        <span>ACF/USD now {fmt(acfUsd, 6)} <span className="muted">(read live from the ACF price contract on every trade)</span></span>
      </div>
      {cfg.chainId !== 137 && (
        <div className="admin-row">
          <span>Fund treasury with test ACF</span>
          <input className="small-in" value={fundAmt} onChange={(e) => setFundAmt(e.target.value)} />
          <button onClick={() => {
            const amt = parseUnits(fundAmt, 18);
            void tx('Fund treasury',
              () => c.writeContract({ ...base, address: cfg.contracts.acf, abi: acfAbi, functionName: 'mint', args: [w.address!, amt] }),
              () => c.writeContract({ ...base, address: cfg.contracts.acf, abi: acfAbi, functionName: 'approve', args: [cfg.contracts.treasury, amt] }),
              () => c.writeContract({ ...base, address: cfg.contracts.treasury, abi: treasuryAbi, functionName: 'fund', args: [amt] }),
            );
          }}>Mint + fund</button>
        </div>
      )}
    </section>
  );
}

import { Fragment, useState } from 'react';
import type { Order, Position, Trade } from '../lib/api';
import { useApp } from '../lib/app';
import { assetInfo, duration, priceText } from '../lib/assets';
import { ago, fmt, short } from '../lib/format';
import { useNow } from '../lib/hooks';
import { Link } from '../lib/router';
import { TradeCard } from './TradeCard';
import { AssetIcon, Empty, Icon } from './ui';
import { useConnect } from './Wallet';

const sgn = (v: bigint) => (v > 0n ? 'up' : v < 0n ? 'down' : '');
const pctOf = (num: bigint, den: bigint) => (den === 0n ? 0 : Number((num * 1_000_000n) / den) / 10_000);
const signed = (v: bigint, dp = 2) => `${v > 0n ? '+' : v < 0n ? '−' : ''}${fmt(v < 0n ? -v : v, dp)}`;

const STATUS: Record<Order['status'], { text: string; cls: string }> = {
  EXECUTED: { text: 'Filled', cls: 'ok' },
  FAILED: { text: 'Failed', cls: 'err' },
  EXPIRED: { text: 'Expired', cls: 'muted' },
  CANCELLED: { text: 'Cancelled', cls: 'muted' },
  PENDING: { text: 'Queued', cls: 'info' },
  PROCESSING: { text: 'Executing', cls: 'info' },
  SUBMITTED: { text: 'Confirming', cls: 'info' },
};

function MarketCell({ code, id }: { code: string; id?: string }) {
  const ai = assetInfo(code);
  return (
    <Link to={`/trade/${code}`} className="mkt-cell" onClick={(e) => e.stopPropagation()}>
      <AssetIcon code={code} size={22} />
      <span><b>{ai.pair}</b>{id && <span className="muted"> #{id}</span>}</span>
    </Link>
  );
}

function ConnectEmpty({ what }: { what: string }) {
  const connect = useConnect();
  return (
    <Empty icon="wallet" title={`Connect your wallet to see ${what}`} action={<button className="btn btn-primary sm" onClick={connect}>Connect wallet</button>} />
  );
}

/** Open positions: one row per trade, click a row for the plain-language breakdown. */
export function PositionsTable({ positions, compact = false }: { positions?: Position[]; compact?: boolean }) {
  const { cfg, acct, m, actions, slippage } = useApp();
  const now = useNow();
  const [open, setOpen] = useState<string>();
  if (!acct) return <ConnectEmpty what="your positions" />;
  if (!positions) return <div className="tbl-loading">Loading positions…</div>;
  if (!positions.length)
    return <Empty icon="layers" title="No open positions">Pick a market, enter an amount and press <b>Buy</b>. Your positions appear here.</Empty>;
  const cols = compact ? 8 : 10;
  return (
    <div className="tbl-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>Market</th><th className="r">Size</th><th className="r">Entry price</th><th className="r">Mark price</th>
            {!compact && <th className="r">Invested</th>}
            <th className="r">Value now</th><th className="r">P&amp;L (ROI)</th>
            {!compact && <th className="r">Held</th>}
            <th className="r">Opened</th>
            <th className="r">Action</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((t) => {
            const ai = assetInfo(t.asset);
            const pnl = t.current ? BigInt(t.current.unrealizedPnlUsd) : 0n;
            const stakeUsd = BigInt(t.marginUsd ?? t.acfIn);
            const wait = Math.ceil((Date.parse(t.openedAt) + cfg.params.minHoldTime * 1000 - now) / 1000);
            const live = t.current ? BigInt(t.current.usdPrice) : null;
            const isOpen = open === t.tradeId;
            return (
              <Fragment key={t.tradeId}>
                <tr className={`clickable ${isOpen ? 'expanded' : ''}`} onClick={() => setOpen(isOpen ? undefined : t.tradeId)}>
                  <td><MarketCell code={t.asset} id={t.tradeId} /></td>
                  <td className="r mono">{fmt(t.units, 6)} <span className="muted">{ai.unit}</span> <span className={`tag ${t.current?.atRisk ? 'neg' : ''}`} title={t.leverage > 1 && t.liquidationUsd ? `Auto-closes at ${priceText(t.asset, t.liquidationUsd)}` : 'No auto-close at 1x'}>{t.leverage}x</span></td>
                  <td className="r mono">{priceText(t.asset, t.entryUsd)}</td>
                  <td className={`r mono ${live !== null ? sgn(live - BigInt(t.entryUsd)) : ''}`}>{live !== null ? priceText(t.asset, live) : '—'}</td>
                  {!compact && <td className="r mono">{fmt(t.acfIn, 2)} <span className="muted">ACF</span></td>}
                  <td className="r mono">{t.current ? fmt(t.current.payoutIfClosed, 2) : '—'} <span className="muted">ACF</span></td>
                  <td className={`r mono ${sgn(pnl)}`}>
                    ${signed(pnl)} <span className="roi">({pctOf(pnl, stakeUsd).toFixed(2)}%)</span>
                  </td>
                  {!compact && <td className="r muted">{duration(now - Date.parse(t.openedAt))}</td>}
                  <td className="r muted">{ago(t.openedAt, now)}</td>
                  <td className="r" onClick={(e) => e.stopPropagation()}>
                    {wait > 0 ? (
                      <span className="hold" title="Minimum hold time before you can sell"><Icon name="clock" size={12} /> {wait}s</span>
                    ) : (
                      <button className="btn btn-sell xs" disabled={actions.busy === t.tradeId || !t.current || acct.paused} onClick={() => actions.sell(t, Number(slippage))}>
                        {actions.busy === t.tradeId ? 'Selling…' : 'Sell'}
                      </button>
                    )}
                  </td>
                </tr>
                {isOpen && (
                  <tr className="detail-row"><td colSpan={cols}><TradeCard cfg={cfg} trade={t} acfUsd={m.acfUsd} now={now} /></td></tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      <p className="tbl-note"><Icon name="info" size={12} /> Value now is what you get if you sell now, after the selling fee (the POL network fee is paid separately). Click a row for the full breakdown.</p>
    </div>
  );
}

export function OrdersTable({ orders, limit }: { orders?: Order[]; limit?: number }) {
  const { acct } = useApp();
  const now = useNow();
  if (!acct) return <ConnectEmpty what="your orders" />;
  if (!orders) return <div className="tbl-loading">Loading orders…</div>;
  if (!orders.length) return <Empty icon="pen" title="No orders yet">Every buy and sell you sign shows up here with its live status.</Empty>;
  return (
    <div className="tbl-wrap">
      <table className="tbl">
        <thead><tr><th>Time</th><th>Market</th><th>Side</th><th className="r">Amount</th><th className="r">Fill price</th><th>Status</th><th className="r">Transaction</th></tr></thead>
        <tbody>
          {orders.slice(0, limit).map((o) => {
            const st = STATUS[o.status] ?? { text: o.status, cls: 'muted' };
            return (
              <tr key={o.id}>
                <td className="muted" title={new Date(o.createdAt).toLocaleString()}>{ago(o.createdAt, now)}</td>
                <td>{o.asset ? <MarketCell code={o.asset} /> : '—'}</td>
                <td><span className={`side ${o.type === 'OPEN' ? 'buy' : 'sell'}`}>{o.type === 'OPEN' ? 'Buy' : 'Sell'}</span></td>
                <td className="r mono">{o.type === 'OPEN' ? <>{fmt(o.acfIn, 2)} <span className="muted">ACF</span></> : <span className="muted">trade #{o.tradeId}</span>}</td>
                <td className="r mono">{o.execUsdPrice && o.asset ? priceText(o.asset, o.execUsdPrice) : '—'}</td>
                <td>
                  <span className={`status ${st.cls}`}>{st.text}</span>
                  {o.failReason && o.status !== 'EXECUTED' && <div className="reason">{o.failReason}</div>}
                </td>
                <td className="r mono muted" title={o.txHash ?? ''}>{short(o.txHash)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ClosedTradesTable({ trades, limit }: { trades?: Trade[]; limit?: number }) {
  const { cfg, acct, m } = useApp();
  const now = useNow();
  const [open, setOpen] = useState<string>();
  if (!acct) return <ConnectEmpty what="your trade history" />;
  if (!trades) return <div className="tbl-loading">Loading trades…</div>;
  const done = trades.filter((t) => t.status !== 'OPEN');
  if (!done.length) return <Empty icon="clock" title="No closed trades yet">Trades you sell show up here with their result.</Empty>;
  return (
    <div className="tbl-wrap">
      <table className="tbl">
        <thead><tr><th>Market</th><th className="r">Size</th><th className="r">Entry price</th><th className="r">Exit price</th><th className="r">Invested</th><th className="r">Received</th><th className="r">P&amp;L (ROI)</th><th className="r">Held</th><th className="r">Closed</th></tr></thead>
        <tbody>
          {done.slice(0, limit).map((t) => {
            const ai = assetInfo(t.asset);
            // USD result when known (trades since leverage); older rows fall back to ACF
            const usd = t.pnlUsd != null && t.marginUsd != null;
            const pnl = BigInt((usd ? t.pnlUsd : t.pnl) ?? '0');
            const base = BigInt((usd ? t.marginUsd : t.acfIn) ?? '0');
            const isOpen = open === t.tradeId;
            return (
              <Fragment key={t.tradeId}>
                <tr className={`clickable ${isOpen ? 'expanded' : ''}`} onClick={() => setOpen(isOpen ? undefined : t.tradeId)}>
                  <td><MarketCell code={t.asset} id={t.tradeId} /></td>
                  <td className="r mono">{fmt(t.units, 6)} <span className="muted">{ai.unit}</span> <span className="tag">{t.leverage}x</span></td>
                  <td className="r mono">{priceText(t.asset, t.entryUsd)}</td>
                  <td className="r mono">{t.status === 'REFUNDED' ? <span className="tag">refunded</span> : <>{priceText(t.asset, t.exitUsd)}{t.status === 'LIQUIDATED' && <> <span className="tag neg">auto-closed</span></>}</>}</td>
                  <td className="r mono">{fmt(t.acfIn, 2)}</td>
                  <td className="r mono">{fmt(t.payout, 2)}</td>
                  <td className={`r mono ${sgn(pnl)}`}>{usd ? '$' : ''}{signed(pnl)}{usd ? '' : ' ACF'} <span className="roi">({pctOf(pnl, base).toFixed(2)}%)</span></td>
                  <td className="r muted">{t.closedAt ? duration(Date.parse(t.closedAt) - Date.parse(t.openedAt)) : '—'}</td>
                  <td className="r muted" title={t.closedAt ? new Date(t.closedAt).toLocaleString() : ''}>{t.closedAt ? ago(t.closedAt, now) : '—'}</td>
                </tr>
                {isOpen && <tr className="detail-row"><td colSpan={9}><TradeCard cfg={cfg} trade={t} acfUsd={m.acfUsd} now={now} /></td></tr>}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

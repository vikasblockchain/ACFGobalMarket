import type { AppConfig, Position, Trade } from '../lib/api';
import { amountOf, assetInfo, duration, priceText } from '../lib/assets';
import { BPS, fmt, WAD } from '../lib/format';
import { AssetIcon } from './ui';

const n = (v: string | null | undefined) => (v == null ? 0n : BigInt(v));
const acf = (v: bigint, dp = 2) => fmt(v, dp) + ' ACF';
const usd = (v: bigint, dp = 2) => '$' + fmt(v, dp);
const pct = (num: bigint, den: bigint) => (den === 0n ? 0 : Number((num * 1_000_000n) / den) / 10_000);
const signed = (v: bigint, dp = 2) => (v > 0n ? '+' : v < 0n ? '−' : '') + fmt(v < 0n ? -v : v, dp);

/**
 * One trade explained in plain language, like a receipt.
 * `trade` is an open Position (with live value) or a closed/refunded Trade.
 */
export function TradeCard({ cfg, trade, acfUsd, now, action }: {
  cfg: AppConfig; trade: Trade | Position; acfUsd: bigint; now: number; action?: React.ReactNode;
}) {
  const a = assetInfo(trade.asset);
  const stake = n(trade.acfIn);
  const units = n(trade.units);
  const entryUsd = n(trade.entryUsd);
  const openFee = n(trade.openFee);
  const execOpen = n(trade.execFeeOpen);
  const isOpen = trade.status === 'OPEN';
  const current = 'current' in trade ? trade.current : null;

  const lev = BigInt(trade.leverage ?? 1);
  const marginUsd = n(trade.marginUsd);
  const closeFeeBps = BigInt(cfg.params.closeFeeBps);
  const liqUsd = n(trade.liquidationUsd);

  // Break-even: the USD price at which selling now returns your whole ACF stake after the sell fee
  // (same maths as the contract: equity = units x price - borrowed; paid in ACF at today's ACF/USD).
  const stakeUsdNow = (stake * acfUsd) / WAD;
  const breakEvenUsd =
    units > 0n ? (((stakeUsdNow * BPS) / (BPS - closeFeeBps) + marginUsd * (lev - 1n)) * WAD) / units : 0n;

  // Result in USD: profit and loss follow the asset's USD price only
  let result: bigint;
  let headline: string;
  if (isOpen) {
    result = current ? n(current.unrealizedPnlUsd) : 0n;
    headline = current
      ? current.atRisk
        ? 'At the auto-close price: this trade can be closed at any moment'
        : result >= 0n ? `Up ${usd(result)} if you sell now` : `Down ${usd(-result)} if you sell now`
      : 'Waiting for price…';
  } else if (trade.status === 'REFUNDED') {
    result = 0n;
    headline = `Refunded: got back ${acf(n(trade.payout))}`;
  } else if (trade.status === 'LIQUIDATED') {
    result = -marginUsd;
    headline = `Auto-closed at a ${cfg.leverage.liquidationLossBps / 100}% loss: the ${trade.leverage}x position fell to ${priceText(trade.asset, n(trade.exitUsd))}`;
  } else {
    result = n(trade.pnlUsd);
    headline = result >= 0n ? `You made ${usd(result)}` : `You lost ${usd(-result)}`;
  }
  const resultPct = pct(result, marginUsd);

  const nowUsd = isOpen ? (current ? n(current.usdPrice) : null) : n(trade.exitUsd);
  const move = nowUsd != null ? nowUsd - entryUsd : null;
  const heldMs = (trade.closedAt ? Date.parse(trade.closedAt) : now) - Date.parse(trade.openedAt);

  const equityUsd = isOpen ? (current ? n(current.equityUsd) : 0n) : marginUsd + result;
  const payout = isOpen ? (current ? n(current.payoutIfClosed) : 0n) : n(trade.payout);
  const closeFee = isOpen ? (payout * closeFeeBps) / (BPS - closeFeeBps) : n(trade.closeFee);
  const acfAtSell = isOpen ? acfUsd : n(trade.exitAcfUsd) || acfUsd;

  return (
    <div className={`tcard ${result > 0n ? 'win' : result < 0n ? 'lose' : ''} ${isOpen ? 'open' : ''}`}>
      <div className="tcard-head">
        <div className="tcard-title">
          <AssetIcon code={trade.asset} size={34} />
          <div>
            <b>{a.group === 'Forex' ? a.pair : a.name} #{trade.tradeId}</b>
            <div className="muted small">
              {trade.leverage}x · {isOpen ? `Open · held ${duration(heldMs)}` : `${trade.status === 'REFUNDED' ? 'Refunded' : trade.status === 'LIQUIDATED' ? 'Auto-closed' : 'Sold'} after ${duration(heldMs)}`}
              {' · '}{new Date(trade.openedAt).toLocaleString()}
            </div>
          </div>
        </div>
        <div className="tcard-result">
          <div className={`big ${result > 0n ? 'pos' : result < 0n ? 'neg' : ''}`}>{signed(result).replace(/^([+−]?)/, '$1$')}</div>
          <div className={`small ${result > 0n ? 'pos' : result < 0n ? 'neg' : 'muted'}`}>{resultPct > 0 ? '+' : ''}{resultPct.toFixed(2)}%</div>
        </div>
      </div>

      <div className="headline">{headline}</div>

      <div className="story">
        <div className="beat">
          <div className="beat-k">You put in</div>
          <div className="beat-v">{acf(stake)}</div>
          <div className="beat-s muted">fee {acf(openFee, 4)}{execOpen > 0n ? <> + network fee {acf(execOpen, 4)}</> : null}</div>
        </div>
        <div className="beat-arrow">→</div>
        <div className="beat">
          <div className="beat-k">You bought</div>
          <div className="beat-v">{amountOf(trade.asset, fmt(units, 6))}</div>
          <div className="beat-s muted">at {priceText(trade.asset, entryUsd)} {a.per} · {usd(marginUsd)} × {trade.leverage}{liqUsd > 0n ? ` · auto-close ${priceText(trade.asset, liqUsd)}` : ''}</div>
        </div>
        <div className="beat-arrow">→</div>
        {isOpen ? (
          <div className="beat">
            <div className="beat-k">Worth now</div>
            <div className="beat-v">{current ? acf(n(current.payoutIfClosed)) : '—'}</div>
            <div className="beat-s muted">
              {a.pair} now {nowUsd != null ? priceText(trade.asset, nowUsd) : '—'}
              {move != null && <span className={move > 0n ? 'pos' : move < 0n ? 'neg' : ''}> ({move >= 0n ? '▲' : '▼'} {priceText(trade.asset, move < 0n ? -move : move)})</span>}
            </div>
          </div>
        ) : (
          <div className="beat">
            <div className="beat-k">{trade.status === 'REFUNDED' ? 'Refunded' : trade.status === 'LIQUIDATED' ? 'Auto-closed' : `Sold ${amountOf(trade.asset, fmt(units, 6))}`}</div>
            <div className="beat-v">You got {acf(n(trade.payout))}</div>
            <div className="beat-s muted">
              {trade.status === 'REFUNDED' ? 'stake back, no profit/loss' : <>at {priceText(trade.asset, n(trade.exitUsd))} {a.per}</>}
              {move != null && trade.status !== 'REFUNDED' && <span className={move > 0n ? 'pos' : move < 0n ? 'neg' : ''}> ({move >= 0n ? '▲' : '▼'} {priceText(trade.asset, move < 0n ? -move : move)})</span>}
            </div>
          </div>
        )}
      </div>

      <div className="tcard-foot">
        <details>
          <summary>How was this calculated?</summary>
          <table className="calc">
            <tbody>
              <tr><td>Your stake after the buy fee ({cfg.params.openFeeBps / 100}%: {acf(openFee, 4)})</td><td className="r mono">{usd(marginUsd, 4)}</td></tr>
              <tr><td>{a.pair} move × {trade.leverage}x on {amountOf(trade.asset, fmt(units, 6))}</td><td className={`r mono ${result > 0n ? 'pos' : result < 0n ? 'neg' : ''}`}>{signed(result, 4)}</td></tr>
              <tr><td>Value in USD{isOpen ? ' (if sold now)' : ''}</td><td className="r mono">{usd(equityUsd, 4)}</td></tr>
              {trade.status !== 'REFUNDED' && <tr><td>In ACF at {fmt(acfAtSell, 4)} USD, minus the sell fee ({cfg.params.closeFeeBps / 100}%: {acf(closeFee, 4)})</td><td className="r mono">{acf(payout, 4)}</td></tr>}
              <tr className="total"><td>{isOpen ? 'Profit/loss if sold now' : 'Profit/loss'}</td><td className={`r mono ${result > 0n ? 'pos' : result < 0n ? 'neg' : ''}`}>{signed(result, 4).replace(/^([+−]?)/, '$1$')}</td></tr>
              {execOpen > 0n && <tr><td className="muted">Network fee for buying (paid separately)</td><td className="r mono muted">−{fmt(execOpen, 4)}</td></tr>}
            </tbody>
          </table>
          {isOpen && (
            <p className="small muted">
              Break-even: {a.pair} needs to reach about <b>{priceText(trade.asset, breakEvenUsd)}</b> ({breakEvenUsd >= entryUsd ? '+' : ''}{pct(breakEvenUsd - entryUsd, entryUsd).toFixed(2)}% from your buy price) to give back your whole ACF stake after fees (at today's ACF/USD).
            </p>
          )}
        </details>
        {isOpen && (
          <span className="be muted small">Break-even {priceText(trade.asset, breakEvenUsd)}</span>
        )}
        {action}
      </div>
    </div>
  );
}

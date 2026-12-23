import { useMemo, useState } from 'react';
import { PENDING, useApp } from '../lib/app';
import { assetInfo } from '../lib/assets';
import { fmt, num } from '../lib/format';
import { usdNum } from '../lib/market';
import { Link, navigate } from '../lib/router';
import { useWallet } from '../lib/wallet';
import { ClosedTradesTable, OrdersTable, PositionsTable } from '../components/tables';
import { PnlChart } from '../components/TradingChart';
import { AcfCoin, AssetIcon, Empty, Icon, Stat } from '../components/ui';
import { avatarBg, useConnect } from '../components/Wallet';
import { short } from '../lib/format';

const sgn = (v: bigint | number) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
const pctOf = (n: bigint, d: bigint) => (d === 0n ? 0 : Number((n * 1_000_000n) / d) / 10_000);
const signed = (v: bigint, dp = 2) => `${v > 0n ? '+' : v < 0n ? '−' : ''}${fmt(v < 0n ? -v : v, dp)}`;
const PALETTE = ['#f0b90b', '#3d8bfd', '#0ecb81', '#c06cf0', '#f6465d', '#3cc8d8', '#f08a3c', '#a9b4c2', '#8fbf3c', '#e95a8a'];

function Donut({ parts, total }: { parts: { key: string; v: bigint; color: string }[]; total: bigint }) {
  const R = 54, C = 2 * Math.PI * R;
  let acc = 0;
  return (
    <svg viewBox="0 0 140 140" className="donut" aria-hidden="true">
      <circle cx="70" cy="70" r={R} className="donut-bg" />
      {parts.map((p) => {
        const f = total > 0n ? Number((p.v * 10_000n) / total) / 10_000 : 0;
        const seg = <circle key={p.key} cx="70" cy="70" r={R} stroke={p.color} strokeDasharray={`${Math.max(0, f * C - 2)} ${C}`} strokeDashoffset={-acc * C} />;
        acc += f;
        return seg;
      })}
    </svg>
  );
}

type Tab = 'holdings' | 'history' | 'orders';
type Range = '1D' | '1W' | '1M' | 'All';
const RANGE_MS: Record<Range, number> = { '1D': 86_400_000, '1W': 7 * 86_400_000, '1M': 30 * 86_400_000, All: Infinity };

export function PortfolioPage({ tab: initial }: { tab?: string }) {
  const { portfolio: data, trades, orders, acct, m, theme, lastAsset } = useApp();
  const w = useWallet();
  const connect = useConnect();
  const tab: Tab = initial === 'history' || initial === 'orders' ? initial : 'holdings';
  const setTab = (t: Tab) => navigate(t === 'holdings' ? '/portfolio' : `/portfolio?tab=${t}`, { keepScroll: true });
  const [range, setRange] = useState<Range>('All');

  const closed = useMemo(() => (trades ?? []).filter((t) => t.status !== 'OPEN' && t.closedAt).sort((a, b) => Date.parse(a.closedAt!) - Date.parse(b.closedAt!)), [trades]);
  const { pnlSeries, realInRange } = useMemo(() => {
    const from = Date.now() - RANGE_MS[range];
    const inRange = closed.filter((t) => Date.parse(t.closedAt!) >= from);
    if (!inRange.length) return { pnlSeries: [], realInRange: 0n };
    let run = 0n;
    const pts = inRange.map((t) => ({ at: Date.parse(t.closedAt!), usd: usdNum((run += BigInt(t.pnl ?? '0'))) }));
    return { pnlSeries: [{ at: Date.parse(inRange[0].openedAt), usd: 0 }, ...pts], realInRange: run };
  }, [closed, range]);

  if (!w.address)
    return (
      <div className="container page">
        <div className="card connect-hero">
          <div className="connect-art" aria-hidden="true">
            <span className="ca-ring" /><span className="ca-ring r2" />
            <span className="ca-core"><Icon name="pie" size={30} /></span>
          </div>
          <h1>Your portfolio lives in your wallet</h1>
          <p className="muted">Connect a wallet to see your balance, open positions, profit and loss, and every order you have signed.</p>
          <div className="row gap">
            <button className="btn btn-primary lg" onClick={connect}><Icon name="wallet" size={16} /> Connect wallet</button>
            <Link to={`/trade/${lastAsset}`} className="btn btn-outline lg">Browse markets</Link>
          </div>
        </div>
      </div>
    );

  const staked = BigInt(data?.openStaked ?? '0');
  const value = BigInt(data?.openValueIfClosed ?? '0');
  const unreal = BigInt(data?.unrealizedPnl ?? '0');
  const real = BigInt(data?.realizedPnl ?? '0');
  const wallet = acct?.acf ?? 0n;
  const totalV = wallet + value;
  const wins = closed.filter((t) => BigInt(t.pnl ?? '0') > 0n).length;
  const pending = orders?.filter((o) => PENDING.includes(o.status)).length ?? 0;

  const byAsset = new Map<string, bigint>();
  data?.positions.forEach((p) => byAsset.set(p.asset, (byAsset.get(p.asset) ?? 0n) + BigInt(p.current?.payoutIfClosed ?? p.acfIn)));
  const parts = [...byAsset].sort((a, b) => (b[1] > a[1] ? 1 : -1)).map(([k, v], i) => ({ key: k, v, color: PALETTE[i % PALETTE.length] }));
  const partsTotal = parts.reduce((s, p) => s + p.v, 0n);

  const perf = new Map<string, { pnl: bigint; n: number }>();
  closed.forEach((t) => {
    const cur = perf.get(t.asset) ?? { pnl: 0n, n: 0 };
    perf.set(t.asset, { pnl: cur.pnl + BigInt(t.pnl ?? '0'), n: cur.n + 1 });
  });
  const perfRows = [...perf].sort((a, b) => (b[1].pnl > a[1].pnl ? 1 : -1));
  const perfMax = perfRows.reduce((mx, [, v]) => (v.pnl < 0n ? (-v.pnl > mx ? -v.pnl : mx) : v.pnl > mx ? v.pnl : mx), 0n);

  return (
    <div className="container page portfolio">
      <div className="pf-head">
        <div className="pf-who">
          {w.icon ? <img src={w.icon} alt="" className="avatar lg" /> : <span className="avatar lg" style={{ background: avatarBg(w.address) }} />}
          <div>
            <h1>Portfolio</h1>
            <span className="muted small mono">{short(w.address)} · {w.label}</span>
          </div>
        </div>
        <div className="row gap">
          <Link to={`/trade/${lastAsset}`} className="btn btn-primary"><Icon name="chart" size={15} /> Trade</Link>
          <button className="btn btn-outline" onClick={() => setTab('history')}><Icon name="clock" size={15} /> History</button>
        </div>
      </div>

      <section className="card pf-overview">
        <div className="pf-balance">
          <div className="stat-l">Estimated balance</div>
          <div className="pf-total mono">{fmt(totalV, 2)} <span className="unit"><AcfCoin size={18} /> ACF</span></div>
          <div className="muted">≈ ${num(usdNum((totalV * m.acfUsd) / 10n ** 18n), 2)}</div>
          <div className="pf-split">
            <div><span className="dot-k wallet" />Wallet<b className="mono">{fmt(wallet, 2)}</b></div>
            <div><span className="dot-k pos" />In positions<b className="mono">{fmt(value, 2)}</b></div>
          </div>
          {partsTotal > 0n || wallet > 0n ? (
            <div className="pf-bar">
              <span className="wallet" style={{ flexGrow: Number(wallet / 10n ** 16n) || 0 }} />
              <span className="pos" style={{ flexGrow: Number(value / 10n ** 16n) || 0 }} />
            </div>
          ) : null}
        </div>
        <div className="pf-chart">
          <div className="pf-chart-h">
            <div>
              <div className="stat-l">Realised P&amp;L {range !== 'All' && <span className="muted">({range})</span>}</div>
              <div className={`pf-pnl mono ${sgn(realInRange)}`}>{signed(realInRange)} ACF</div>
            </div>
            <div className="seg-mini">
              {(['1D', '1W', '1M', 'All'] as Range[]).map((r) => <button key={r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>{r}</button>)}
            </div>
          </div>
          {pnlSeries.length >= 2
            ? <PnlChart pts={pnlSeries} theme={theme} height={170} />
            : <div className="pf-chart-empty muted small">Your cumulative profit and loss appears here once you close trades{range !== 'All' ? ' in this period' : ''}.</div>}
        </div>
      </section>

      <section className="kpi-grid">
        <Stat icon="layers" label="Invested (open)" value={`${fmt(staked, 2)} ACF`} sub={`${data?.openCount ?? 0} open position${data?.openCount === 1 ? '' : 's'}`} />
        <Stat icon="wallet" label="Current value" value={`${fmt(value, 2)} ACF`} sub="if you sell everything now" />
        <Stat icon="up" label="Unrealised P&L" value={`${signed(unreal)} ACF`} cls={sgn(unreal)} sub={<span className={sgn(unreal)}>{pctOf(unreal, staked).toFixed(2)}% on open stake</span>} />
        <Stat icon="check" label="Realised P&L" value={`${signed(real)} ACF`} cls={sgn(real)} sub={`${data?.closedCount ?? 0} closed trade${data?.closedCount === 1 ? '' : 's'}`} />
        <Stat icon="star" label="Win rate" value={closed.length ? `${((wins / closed.length) * 100).toFixed(0)}%` : '—'} sub={closed.length ? `${wins} of ${closed.length} profitable` : 'no closed trades yet'} />
        <Stat icon="clock" label="Orders in flight" value={String(pending)} sub={pending ? 'executing on-chain now' : 'nothing pending'} />
      </section>

      <div className="pf-grid">
        <section className="card pad">
          <div className="card-h"><h3>Allocation</h3><span className="muted small">open positions by value</span></div>
          {parts.length ? (
            <div className="alloc">
              <div className="donut-wrap">
                <Donut parts={parts} total={partsTotal} />
                <div className="donut-c"><span className="muted tiny">Positions</span><b className="mono">{fmt(partsTotal, 0)}</b><span className="muted tiny">ACF</span></div>
              </div>
              <ul className="alloc-list">
                {parts.map((p) => (
                  <li key={p.key}>
                    <i style={{ background: p.color }} />
                    <AssetIcon code={p.key} size={18} />
                    <span>{assetInfo(p.key).pair}</span>
                    <b className="mono">{(Number((p.v * 10_000n) / (partsTotal || 1n)) / 100).toFixed(1)}%</b>
                    <span className="mono muted">{fmt(p.v, 2)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <Empty icon="pie" title="No open positions">Your allocation across markets shows up once you buy.</Empty>
          )}
        </section>

        <section className="card pad">
          <div className="card-h"><h3>Performance by market</h3><span className="muted small">realised · {closed.length} closed trade{closed.length === 1 ? '' : 's'}</span></div>
          {perfRows.length ? (
            <ul className="perf">
              {perfRows.map(([code, v]) => (
                <li key={code}>
                  <span className="perf-name"><AssetIcon code={code} size={18} />{assetInfo(code).pair}<span className="muted tiny">{v.n} trade{v.n === 1 ? '' : 's'}</span></span>
                  <span className="perf-bar">
                    <span className={v.pnl >= 0n ? 'up' : 'down'} style={{ width: `${perfMax > 0n ? Number(((v.pnl < 0n ? -v.pnl : v.pnl) * 1000n) / perfMax) / 10 : 0}%` }} />
                  </span>
                  <b className={`mono ${sgn(v.pnl)}`}>{signed(v.pnl)}</b>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon="chart" title="Nothing closed yet">Sell a position to see which markets make you money.</Empty>
          )}
        </section>
      </div>

      <section className="card">
        <div className="btabs pad-x">
          <button className={tab === 'holdings' ? 'on' : ''} onClick={() => setTab('holdings')}>Holdings{data?.openCount ? <span className="nbadge">{data.openCount}</span> : null}</button>
          <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>Trade history</button>
          <button className={tab === 'orders' ? 'on' : ''} onClick={() => setTab('orders')}>Orders{pending ? <span className="nbadge info">{pending}</span> : null}</button>
        </div>
        {tab === 'holdings' && <PositionsTable positions={data?.positions} />}
        {tab === 'history' && <ClosedTradesTable trades={trades} />}
        {tab === 'orders' && <OrdersTable orders={orders} />}
      </section>
    </div>
  );
}

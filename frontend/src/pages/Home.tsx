import { useEffect, useMemo, useState } from 'react';
import { chainName, useApp } from '../lib/app';
import { compact, fmt, num } from '../lib/format';
import { useFavorites } from '../lib/favorites';
import { useNow } from '../lib/hooks';
import { spanLabel, usdNum, type Point } from '../lib/market';
import { filterRows, GROUPS, useMarketRows, type MarketRow } from '../lib/rows';
import { Link, navigate, useLocation } from '../lib/router';
import { useWallet } from '../lib/wallet';
import { AcfCoin, AssetIcon, Change, Icon, LiveDot, Spark, type IconName } from '../components/ui';
import { useConnect } from '../components/Wallet';

/** Responsive area sparkline for the hero card. */
function AreaChart({ pts, height = 150 }: { pts?: Point[]; height?: number }) {
  if (!pts || pts.length < 2) return <div className="area-empty" style={{ height }}>Collecting price data…</div>;
  const W = 600, H = height;
  const tail = pts.slice(-240);
  const ys = tail.map((p) => p.usd);
  const lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || 1;
  const xy = tail.map((p, i) => [(i / (tail.length - 1)) * W, H - 10 - ((p.usd - lo) / span) * (H - 24)]);
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const up = ys[ys.length - 1] >= ys[0];
  const c = up ? 'var(--up)' : 'var(--down)';
  const [lx, ly] = xy[xy.length - 1];
  return (
    <svg className="area-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height }} aria-hidden="true">
      <defs>
        <linearGradient id="hero-g" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={c} stopOpacity=".3" />
          <stop offset="1" stopColor={c} stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} className="area-grid" />)}
      <path d={`${d}L${W},${H}L0,${H}Z`} fill="url(#hero-g)" />
      <path d={d} fill="none" stroke={c} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <circle cx={lx} cy={ly} r="4" fill={c} className="pulse" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Hero({ rows }: { rows: MarketRow[] }) {
  const { cfg, m } = useApp();
  const w = useWallet();
  const connect = useConnect();
  const live = rows.filter((r) => r.price);
  const featured = live.find((r) => r.code === 'XAU') ?? live[0];
  const minis = live.filter((r) => r.code !== featured?.code).slice(0, 3);

  return (
    <section className="hero">
      <div className="hero-glow" aria-hidden="true" />
      <div className="container hero-in">
        <div className="hero-copy">
          <span className="eyebrow"><LiveDot on={m.live} /> {live.length} markets live · {chainName(cfg.chainId)}</span>
          <h1>Trade gold, silver &amp; FX <span className="grad">on-chain.</span></h1>
          <p className="lead">
            Sign an order in your wallet. We fill it at the live market price and settle it on-chain in ACF.
            No order book and no middleman: every buy and sell goes from your wallet to the contract and settles on-chain.
          </p>
          <div className="hero-cta">
            <Link to={`/trade/${featured?.code ?? cfg.assets[0]?.code}`} className="btn btn-primary lg">Start trading <Icon name="right" size={16} /></Link>
            {!w.address
              ? <button className="btn btn-outline lg" onClick={connect}><Icon name="wallet" size={16} /> Connect wallet</button>
              : <Link to="/portfolio" className="btn btn-outline lg"><Icon name="pie" size={16} /> My portfolio</Link>}
          </div>
          <ul className="hero-trust">
            <li><Icon name="check" size={14} /> Network fees of cents, paid in POL</li>
            <li><Icon name="check" size={14} /> Live prices from Twelve Data</li>
            <li><Icon name="check" size={14} /> Non-custodial wallet login</li>
          </ul>
        </div>

        <div className="hero-visual">
          {featured ? (
            <Link to={`/trade/${featured.code}`} className={`feat-card ${m.flash[featured.code] ?? ''}`}>
              <div className="feat-top">
                <AssetIcon code={featured.code} size={40} />
                <div>
                  <div className="feat-pair">{featured.ai.pair}</div>
                  <div className="muted small">{featured.ai.name} · {featured.ai.per}</div>
                </div>
                <span className={`mkt-state ${featured.open ? 'open' : ''}`}><LiveDot on={featured.open} />{featured.open ? 'Market open' : 'Closed'}</span>
              </div>
              <div className="feat-price">
                <span className="mono">{featured.ai.quote === 'USD' ? '$' : ''}{num(featured.usd, featured.ai.dp)}</span>
                <Change pct={featured.pct} solid />
              </div>
              <div className="muted small feat-sub">
                Last {spanLabel(m.series[featured.code])} · High <span className="mono">{num(featured.high, featured.ai.dp)}</span> · Low <span className="mono">{num(featured.low, featured.ai.dp)}</span>
              </div>
              <AreaChart pts={m.series[featured.code]} />
              <div className="feat-foot">
                <span className="muted small">Settled in ACF at {fmt(m.acfUsd, 4)} USD</span>
                <span className="feat-go">Trade {featured.ai.name} <Icon name="right" size={14} /></span>
              </div>
            </Link>
          ) : (
            <div className="feat-card skeleton" />
          )}
          <div className="mini-cards">
            {minis.map((r) => (
              <Link key={r.code} to={`/trade/${r.code}`} className={`mini-card ${m.flash[r.code] ?? ''}`}>
                <div className="mini-h"><AssetIcon code={r.code} size={22} /><b>{r.ai.pair}</b></div>
                <div className="mono mini-px">{num(r.usd, r.ai.dp)}</div>
                <div className="mini-f"><Change pct={r.pct} /><Spark pts={m.series[r.code]} w={64} h={22} fill={false} /></div>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function Kpis({ rows }: { rows: MarketRow[] }) {
  const { cfg, m, stats } = useApp();
  const liveN = rows.filter((r) => r.price).length;
  const oi = rows.reduce((s, r) => s + r.oi, 0);
  const items: { icon: IconName; label: string; value: React.ReactNode; sub: React.ReactNode }[] = [
    { icon: 'globe', label: 'Markets live', value: <>{liveN}<span className="kpi-of">/{cfg.assets.length}</span></>, sub: 'Metals, energy, forex & crypto' },
    { icon: 'layers', label: 'Open interest', value: <>{compact(oi)} <small>ACF</small></>, sub: `≈ $${compact(oi * usdNum(m.acfUsd))} notional` },
    { icon: 'shield', label: 'Treasury liquidity', value: stats ? <>{compact(stats.treasury.balance)} <small>ACF</small></> : '—', sub: 'ACF available to pay out sells' },
    { icon: 'bolt', label: 'ACF / USD', value: fmt(m.acfUsd, 4, true), sub: 'Live from the ACF price contract' },
  ];
  return (
    <section className="container kpis">
      {items.map((k) => (
        <div key={k.label} className="kpi">
          <div className="kpi-l"><span className="kpi-ico"><Icon name={k.icon} size={15} /></span>{k.label}</div>
          <div className="kpi-v mono">{k.value}</div>
          <div className="kpi-s">{k.sub}</div>
        </div>
      ))}
    </section>
  );
}

function Highlights({ rows }: { rows: MarketRow[] }) {
  const { m } = useApp();
  const live = rows.filter((r) => r.price);
  const hot = [...live].sort((a, b) => b.oi - a.oi).slice(0, 4);
  const withPct = live.filter((r) => r.pct !== undefined);
  const gainers = [...withPct].sort((a, b) => b.pct! - a.pct!).slice(0, 4);
  const losers = [...withPct].sort((a, b) => a.pct! - b.pct!).slice(0, 4);
  const box = (title: string, icon: IconName, cls: string, list: MarketRow[], hint: string) => (
    <div className="hl-card">
      <div className="hl-h">
        <span className={`hl-t ${cls}`}><Icon name={icon} size={15} /> {title}</span>
        <span className="muted small">{hint}</span>
      </div>
      {list.length === 0 && <div className="muted small hl-empty">Waiting for prices…</div>}
      {list.map((r) => (
        <Link key={r.code} to={`/trade/${r.code}`} className={`hl-row ${m.flash[r.code] ?? ''}`}>
          <AssetIcon code={r.code} size={22} />
          <span className="hl-pair"><b>{r.ai.pair}</b></span>
          <span className="mono hl-px">{num(r.usd, r.ai.dp)}</span>
          <Change pct={r.pct} solid />
        </Link>
      ))}
    </div>
  );
  return (
    <section className="container highlights">
      {box('Most traded', 'flame', 'hot', hot, 'by open interest')}
      {box('Top gainers', 'up', 'up', gainers, 'biggest rises')}
      {box('Top losers', 'down', 'down', losers, 'biggest falls')}
    </section>
  );
}

type SortKey = 'default' | 'name' | 'price' | 'pct' | 'oi';

const PAGE_SIZES = [10, 25, 50, 100] as const;
const PAGE_SIZE_KEY = 'markets.pageSize';
const savedPageSize = () => {
  const v = Number(localStorage.getItem(PAGE_SIZE_KEY));
  return (PAGE_SIZES as readonly number[]).includes(v) ? v : 25;
};

/** Page numbers to show: always first and last, the current page and its neighbours, '…' for gaps. */
function pageItems(cur: number, total: number): (number | '…')[] {
  const keep = new Set([1, total, cur - 1, cur, cur + 1].filter((n) => n >= 1 && n <= total));
  const out: (number | '…')[] = [];
  let prev = 0;
  for (const n of [...keep].sort((a, b) => a - b)) {
    if (n - prev > 1) out.push('…');
    out.push(n);
    prev = n;
  }
  return out;
}

function Pager({ page, pages, size, total, onPage, onSize }: {
  page: number; pages: number; size: number; total: number; onPage: (p: number) => void; onSize: (s: number) => void;
}) {
  const from = total ? (page - 1) * size + 1 : 0;
  const to = Math.min(total, page * size);
  return (
    <div className="pager">
      <span className="muted small">Showing <b>{from}–{to}</b> of <b>{total}</b> markets</span>
      <nav className="pager-pages" aria-label="Markets pages">
        <button disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">‹</button>
        {pageItems(page, pages).map((n, i) =>
          n === '…'
            ? <span key={`gap${i}`} className="pager-gap">…</span>
            : <button key={n} className={n === page ? 'on' : ''} aria-current={n === page ? 'page' : undefined} onClick={() => onPage(n)}>{n}</button>,
        )}
        <button disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">›</button>
      </nav>
      <label className="pager-size muted small">
        Rows
        <select value={size} onChange={(e) => onSize(Number(e.target.value))} aria-label="Markets per page">
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
    </div>
  );
}

function MarketsTable({ rows }: { rows: MarketRow[] }) {
  const { m } = useApp();
  const fav = useFavorites();
  const now = useNow(5000);
  const [group, setGroup] = useState<(typeof GROUPS)[number]>('All');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'default', dir: -1 });
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(savedPageSize);

  const list = useMemo(() => {
    const f = filterRows(rows, group, q, fav.favs);
    const val = (r: MarketRow): number | string => {
      switch (sort.key) {
        case 'name': return r.ai.pair;
        case 'price': return r.usd ?? -Infinity;
        case 'pct': return r.pct ?? -Infinity;
        case 'oi': return r.oi;
        default: return r.price ? 1 : 0;
      }
    };
    return [...f].sort((a, b) => {
      const va = val(a), vb = val(b);
      if (typeof va === 'string' && typeof vb === 'string') return va.localeCompare(vb) * -sort.dir;
      return ((va as number) - (vb as number)) * sort.dir;
    });
  }, [rows, group, q, fav.favs, sort]);

  // a new filter, search or sort starts again at page 1; the page is also kept in range as rows change
  const pages = Math.max(1, Math.ceil(list.length / size));
  const cur = Math.min(page, pages);
  const shown = list.slice((cur - 1) * size, cur * size);
  const changeSize = (n: number) => { localStorage.setItem(PAGE_SIZE_KEY, String(n)); setSize(n); setPage(1); };
  const goTo = (p: number) => {
    setPage(p);
    document.getElementById('markets')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const th = (key: SortKey, label: string, cls = 'r') => (
    <th className={`${cls} sortable ${sort.key === key ? 'on' : ''}`} onClick={() => { setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : -1 })); setPage(1); }}>
      {label}{sort.key === key && <span className="sort-ar">{sort.dir === -1 ? '↓' : '↑'}</span>}
    </th>
  );

  return (
    <section className="container section" id="markets">
      <div className="sec-head">
        <div>
          <h2>Markets</h2>
          <p className="muted">Every market is priced live and settled in ACF. Change, high and low cover the price history loaded in your browser.</p>
        </div>
      </div>
      <div className="card">
        <div className="tbl-tools">
          <div className="seg-tabs">
            {GROUPS.map((g) => (
              <button key={g} className={group === g ? 'on' : ''} onClick={() => { setGroup(g); setPage(1); }}>
                {g === 'Favorites' ? <><Icon name="star" size={13} /> Favorites</> : g}
              </button>
            ))}
          </div>
          <label className="search">
            <Icon name="search" size={15} />
            <input placeholder="Search gold, oil, JPY…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          </label>
        </div>
        <div className="tbl-wrap">
          <table className="tbl markets">
            <thead>
              <tr>
                <th className="star-col" />
                <th className="r num-col">#</th>
                {th('name', 'Market', '')}
                {th('price', 'Price')}
                {th('pct', 'Change')}
                <th className="r hide-md">High</th>
                <th className="r hide-md">Low</th>
                <th className="r hide-sm">Trend</th>
                {th('oi', 'Open interest')}
                <th className="hide-sm">Status</th>
                <th className="r" />
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => (
                <tr key={r.code} className={`clickable ${m.flash[r.code] ?? ''} ${r.price ? '' : 'dim'}`} onClick={() => navigate(`/trade/${r.code}`)}>
                  <td className="star-col" onClick={(e) => { e.stopPropagation(); fav.toggle(r.code); }}>
                    <button className={`star ${fav.has(r.code) ? 'on' : ''}`} aria-label={fav.has(r.code) ? 'Remove from favorites' : 'Add to favorites'}><Icon name="star" size={14} /></button>
                  </td>
                  <td className="r muted num-col">{(cur - 1) * size + i + 1}</td>
                  <td>
                    <span className="mkt-cell">
                      <AssetIcon code={r.code} size={28} />
                      <span className="mkt-names"><b>{r.ai.pair}</b><span className="muted">{r.name}</span></span>
                      <span className="tag hide-sm">{r.ai.group}</span>
                    </span>
                  </td>
                  <td className="r mono strong">{r.usd !== undefined ? num(r.usd, r.ai.dp) : '—'}</td>
                  <td className="r"><Change pct={r.pct} solid /></td>
                  <td className="r mono muted hide-md">{num(r.high, r.ai.dp)}</td>
                  <td className="r mono muted hide-md">{num(r.low, r.ai.dp)}</td>
                  <td className="r hide-sm"><Spark pts={m.series[r.code]} w={110} h={32} /></td>
                  <td className="r mono">
                    {r.oi > 0 ? <>{compact(r.oi)} <span className="muted">ACF</span></> : <span className="muted">—</span>}
                  </td>
                  <td className="hide-sm">
                    {r.price
                      ? <span className={`mkt-state ${r.open ? 'open' : ''}`}><LiveDot on={r.open} />{r.open ? 'Open' : 'Closed'}</span>
                      : <span className="mkt-state" title={r.noFeed ? 'Needs the paid Twelve Data plan' : 'Waiting for the first price'}>{r.noFeed ? 'No feed' : 'Waiting'}</span>}
                    {r.price && <div className="muted tiny">{Math.max(0, Math.round((now - Date.parse(r.price.fetchedAt)) / 1000)) < 90 ? 'updated now' : `updated ${Math.round((now - Date.parse(r.price.fetchedAt)) / 60000)}m ago`}</div>}
                  </td>
                  <td className="r"><button className="btn btn-trade xs" onClick={(e) => { e.stopPropagation(); navigate(`/trade/${r.code}`); }}>Trade</button></td>
                </tr>
              ))}
              {!list.length && (
                <tr><td colSpan={11} className="tbl-none">{group === 'Favorites' && !q ? 'Star a market to add it to your favorites.' : `No market matches “${q}”.`}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {list.length > PAGE_SIZES[0] && <Pager page={cur} pages={pages} size={size} total={list.length} onPage={goTo} onSize={changeSize} />}
      </div>
    </section>
  );
}

const STEPS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'wallet', title: 'Connect your wallet', text: 'MetaMask, Rabby, SafePal or any EVM wallet, with a little POL for network fees. Approve ACF once.' },
  { icon: 'pen', title: 'Confirm in your wallet', text: 'Pick a market and an amount. You get a price checked by independent price signers, then confirm the trade in your wallet.' },
  { icon: 'link', title: 'Settled on-chain', text: 'We fill it at the live price within your price protection. The trade and its payout live in the smart contract.' },
];

const FEATURES: { icon: IconName; title: string; text: string }[] = [
  { icon: 'bolt', title: 'Your wallet, your trade', text: 'Every buy and sell is sent by your own wallet, so nobody can trade for you. You pay the small POL network fee directly; there is no ACF execution fee.' },
  { icon: 'shield', title: 'Paid by the smart contract', text: 'Sells are paid straight from the on-chain treasury. Your payout follows the price, with no cap.' },
  { icon: 'chart', title: 'Live market data', text: 'Gold, silver, oil and the major currency pairs, streamed from Twelve Data and checked against a price-jump guard.' },
  { icon: 'lock', title: 'Non-custodial', text: 'Your ACF stays in your wallet until you trade. Every trade is sent by your own wallet, so only you can open or close it.' },
];

export function HomePage() {
  const { lastAsset } = useApp();
  const rows = useMarketRows();
  const loc = useLocation();
  useEffect(() => {
    if (loc.hash === '#markets') document.getElementById('markets')?.scrollIntoView({ behavior: 'smooth' });
  }, [loc.hash]);

  return (
    <div className="home">
      <Hero rows={rows} />
      <Kpis rows={rows} />
      <Highlights rows={rows} />
      <MarketsTable rows={rows} />

      <section className="container section">
        <div className="sec-head center">
          <span className="eyebrow plain">How it works</span>
          <h2>From wallet to position in three steps</h2>
        </div>
        <div className="steps">
          {STEPS.map((s, i) => (
            <div key={s.title} className="step-card">
              <div className="step-n">{String(i + 1).padStart(2, '0')}</div>
              <div className="step-ico"><Icon name={s.icon} size={20} /></div>
              <h3>{s.title}</h3>
              <p>{s.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="container section">
        <div className="features">
          {FEATURES.map((f) => (
            <div key={f.title} className="feature">
              <div className="feature-ico"><Icon name={f.icon} size={20} /></div>
              <h3>{f.title}</h3>
              <p>{f.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="container section">
        <div className="cta-band">
          <div>
            <h2>Ready when the market is.</h2>
            <p>Open the trading terminal: live chart, one-click orders and your positions on one screen.</p>
          </div>
          <div className="cta-band-r">
            <Link to={`/trade/${lastAsset}`} className="btn btn-primary lg">Open the terminal <Icon name="right" size={16} /></Link>
            <span className="muted small cta-note"><AcfCoin size={14} /> Settled in ACF · sent from your wallet</span>
          </div>
        </div>
      </section>
    </div>
  );
}

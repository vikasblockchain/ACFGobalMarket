import { useEffect, useMemo, useState } from 'react';
import { formatUnits, parseUnits } from 'viem';
import { api, type Position, type Price } from '../lib/api';
import { useApp } from '../lib/app';
import { amountOf, assetInfo, duration, priceText } from '../lib/assets';
import { ago, BPS, compact, fmt, num, toAcf, WAD } from '../lib/format';
import { useFavorites } from '../lib/favorites';
import { useNow } from '../lib/hooks';
import { spanLabel, usdNum } from '../lib/market';
import { filterRows, GROUPS, useMarketRows } from '../lib/rows';
import { navigate } from '../lib/router';
import { useWallet } from '../lib/wallet';
import { ClosedTradesTable, PositionsTable } from '../components/tables';
import { TradingChart, type BaseCandle, type ChartKind, type ChartLine } from '../components/TradingChart';
import { errMsg, useToast } from '../components/Toasts';
import { AcfCoin, AssetIcon, Change, Icon, LiveDot } from '../components/ui';
import { useConnect } from '../components/Wallet';
import { useAlerts } from '../lib/alerts';

const TFS = [
  { id: '1m', sec: 60, interval: '1min' },
  { id: '5m', sec: 300, interval: '5min' },
  { id: '15m', sec: 900, interval: '15min' },
  { id: '1H', sec: 3600, interval: '1h' },
  { id: '4H', sec: 14_400, interval: '4h' },
  { id: '1D', sec: 86_400, interval: '1day' },
  { id: '1W', sec: 604_800, interval: '1week' },
  { id: '1Mo', sec: 2_592_000, interval: '1month' }, // "1Mo", not "1M": the range buttons have a 1M (one month)
] as const;
type TfId = (typeof TFS)[number]['id'];

/** Range buttons: how much history to show, and the candle size that fits it (like most charting apps). */
const DAY = 86_400;
const RANGES: { id: string; sec: number | null; tf: TfId }[] = [
  { id: '1M', sec: 30 * DAY, tf: '1H' },
  { id: '3M', sec: 91 * DAY, tf: '4H' },
  { id: '6M', sec: 182 * DAY, tf: '4H' },
  { id: '1Y', sec: 365 * DAY, tf: '1D' },
  { id: '5Y', sec: 5 * 365 * DAY, tf: '1W' },
  { id: 'All', sec: null, tf: '1Mo' },
];

/**
 * Charts already loaded in this tab (market + timeframe), most recently used last. Memory only:
 * nothing is saved on the device, so it can never go stale between visits. Going back to a chart
 * shows it at once and only fetches the candles newer than the last one we have. Requests are
 * shared, so the header's 24h figures and the chart never download the same history twice.
 */
const CHART_CACHE_MAX = 10;
/** A chart fetched this recently is served from the cache without asking the backend. */
const CHART_FRESH_MS = 30_000;
/** Same history length as the backend keeps; a long-open tab trims back to it (rarely, see loadChart). */
const CHART_KEEP: Record<TfId, number> = { '1m': 1_440, '5m': 2_016, '15m': 2_880, '1H': 2_500, '4H': 2_500, '1D': 5_000, '1W': 1_500, '1Mo': 400 };
type ChartEntry = { base: BaseCandle[]; note?: string; at: number };
/** One shared empty history, so a chart with nothing loaded yet is not redrawn on every render. */
const NO_CANDLES: BaseCandle[] = [];
const chartCache = new Map<string, ChartEntry>();
const chartLoads = new Map<string, Promise<ChartEntry>>();

function remember(key: string, v: ChartEntry) {
  chartCache.delete(key); // re-insert so the most recently used is last
  chartCache.set(key, v);
  while (chartCache.size > CHART_CACHE_MAX) chartCache.delete(chartCache.keys().next().value!);
}

function loadChart(asset: string, tf: TfId): Promise<ChartEntry> {
  const key = `${asset}:${tf}`;
  const cached = chartCache.get(key);
  if (cached && cached.base.length && Date.now() - cached.at < CHART_FRESH_MS) return Promise.resolve(cached);
  const running = chartLoads.get(key);
  if (running) return running;
  const t = TFS.find((x) => x.id === tf)!;
  const have = cached?.base ?? NO_CANDLES;
  const toBase = (r: Awaited<ReturnType<typeof api.candles>>) =>
    r.candles.map((c) => ({ time: c.t, open: Number(c.o), high: Number(c.h), low: Number(c.l), close: Number(c.c) }));
  // first load: all history; then only candles from the newest one we have (it may still be forming)
  const p = api
    .candles(asset, t.interval, have.length ? have[have.length - 1].time : undefined)
    .then(async (r) => {
      let got = toBase(r);
      let note = r.note;
      // a top-up must start at our newest candle to be joined on. If it doesn't (the backend
      // restarted, or the provider re-cut its bars), fetch the full history again rather than
      // leave a gap or keep only the short tail
      const joins = have.length > 0 && got.length > 0 && got[0].time <= have[have.length - 1].time;
      if (have.length && got.length && !joins) {
        const full = await api.candles(asset, t.interval);
        got = toBase(full);
        note = full.note;
      }
      let base = !got.length ? have : joins ? [...have.filter((c) => c.time < got[0].time), ...got] : got;
      // trim only when well over the limit, so the first candle (and the user's zoom) rarely changes
      if (base.length > CHART_KEEP[tf] * 1.5) base = base.slice(-CHART_KEEP[tf]);
      const entry = { base, note, at: Date.now() };
      remember(key, entry);
      return entry;
    })
    .finally(() => chartLoads.delete(key));
  chartLoads.set(key, p);
  return p;
}

/** Twelve Data history for the chart; the backend caches it, so polling here costs no API credits. */
function useCandles(asset: string, tf: TfId, enabled: boolean) {
  const key = `${asset}:${tf}`;
  const [state, setState] = useState<{ key: string; base: BaseCandle[]; note?: string }>(() => ({ key, base: chartCache.get(key)?.base ?? NO_CANDLES }));
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = () =>
      loadChart(asset, tf).then((e) => {
        if (!alive) return;
        setState({ key, base: e.base, note: e.note });
        // nothing yet (e.g. credits used up this minute): try again soon; otherwise refresh every minute
        timer = setTimeout(load, e.base.length ? 60_000 : 20_000);
      }).catch(() => { if (alive) timer = setTimeout(load, 20_000); });
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [asset, tf, key, enabled]);
  if (state.key === key) return state;
  // switching charts: show what this tab already has at once, until the refresh arrives
  const cached = chartCache.get(key);
  return { key, base: cached?.base ?? NO_CANDLES, note: cached?.note };
}

/** 24h change, high and low from hourly candles plus the live price. */
function stats24h(hourly: BaseCandle[], live: number | undefined, nowMs: number) {
  if (!hourly.length || live === undefined) return undefined;
  const from = Math.floor((nowMs / 1000 - 86_400) / 3600) * 3600;
  const w = hourly.filter((c) => c.time >= from);
  if (!w.length) return undefined;
  const open = w[0].open;
  return {
    pct: ((live - open) / open) * 100,
    high: Math.max(live, ...w.map((c) => c.high)),
    low: Math.min(live, ...w.map((c) => c.low)),
  };
}

/* ───────── market header bar ───────── */
function MarketBar({ asset }: { asset: string }) {
  const { m, stats } = useApp();
  const now = useNow();
  const ai = assetInfo(asset);
  const price = m.prices[asset];
  const rows = useMarketRows();
  const r = rows.find((x) => x.code === asset);
  const ex = stats?.exposure.find((e) => e.asset === asset);
  const al = useAlerts();
  const myAlerts = al.alerts.filter((a) => a.asset === asset && (a.armed || a.repeat)).length;
  // proper 24h figures from Twelve Data hourly candles; until they load, the recorded ticks (max 24h)
  const hourly = useCandles(asset, '1H', !(!price && m.unavailable.includes(asset)));
  const d24 = stats24h(hourly.base, price ? usdNum(price.usdPrice) : undefined, now);
  const pct = d24?.pct ?? r?.pct;
  const span = d24 ? '24h' : spanLabel(m.series[asset]);
  const dir = pct === undefined ? '' : pct >= 0 ? 'up' : 'down';
  return (
    <div className="mbar">
      <div className="mbar-id">
        <AssetIcon code={asset} size={40} />
        <div>
          <h1>{ai.pair}</h1>
          <span className="muted small">{ai.name} · {ai.quote === 'USD' ? `USD ${ai.per}` : `${ai.quote} per US dollar`}</span>
        </div>
      </div>
      <div className={`mbar-px ${m.flash[asset] ?? ''}`}>
        <div className={`mono mbar-last ${dir}`}>{price ? num(usdNum(price.usdPrice), ai.dp) : '—'}</div>
        <div className="muted small mono">≈ {price ? fmt(toAcf(BigInt(price.usdPrice), m.acfUsd), ai.dp, true) : '—'} ACF</div>
      </div>
      <dl className="mbar-stats">
        <div><dt>Change {span}</dt><dd><Change pct={pct} /></dd></div>
        <div><dt>High {span}</dt><dd className="mono">{num(d24?.high ?? r?.high, ai.dp)}</dd></div>
        <div><dt>Low {span}</dt><dd className="mono">{num(d24?.low ?? r?.low, ai.dp)}</dd></div>
        <div><dt>Open interest</dt><dd className="mono">{ex ? `${compact(ex.oi)} ACF` : '—'}</dd></div>
        <div><dt>Market</dt><dd>{price ? <span className={`mkt-state ${price.marketOpen ? 'open' : ''}`}><LiveDot on={price.marketOpen} />{price.marketOpen ? 'Open' : 'Closed'}</span> : '—'}</dd></div>
        <div><dt>Last update</dt><dd className="mono">{price ? ago(price.fetchedAt, now) : '—'}</dd></div>
        <div><dt>Feed</dt><dd>{price ? (price.source === 'ws' ? <span className="up">Live stream</span> : 'Polled') : '—'}</dd></div>
      </dl>
      <button className="btn mbar-alert" onClick={() => al.openForm(asset)} title={`Get notified when ${ai.pair} reaches a price`}>
        <Icon name="bell" size={16} /> Set alert
        {myAlerts > 0 && <span className="nbadge info" title={`${myAlerts} active alert(s) on ${ai.pair}`}>{myAlerts}</span>}
      </button>
    </div>
  );
}

/* ───────── watchlist ───────── */
function Watchlist({ asset }: { asset: string }) {
  const { m } = useApp();
  const rows = useMarketRows();
  const fav = useFavorites();
  const [group, setGroup] = useState<(typeof GROUPS)[number]>('All');
  const [q, setQ] = useState('');
  const list = filterRows(rows, group, q, fav.favs).sort((a, b) => Number(!a.price) - Number(!b.price));
  return (
    <aside className="tp watch">
      <label className="search sm">
        <Icon name="search" size={14} />
        <input placeholder="Search markets" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="watch-groups">
        {GROUPS.map((g) => (
          <button key={g} className={group === g ? 'on' : ''} onClick={() => setGroup(g)} title={g}>
            {g === 'Favorites' ? <Icon name="star" size={13} /> : g}
          </button>
        ))}
      </div>
      <div className="watch-head"><span>Market</span><span>Price</span><span>Change</span></div>
      <div className="watch-list">
        {list.map((r) => (
          <button key={r.code} className={`watch-row ${asset === r.code ? 'sel' : ''} ${m.flash[r.code] ?? ''} ${r.price ? '' : 'dim'}`} onClick={() => navigate(`/trade/${r.code}`, { keepScroll: true })}>
            <span className="watch-name">
              <span className={`star mini ${fav.has(r.code) ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); fav.toggle(r.code); }}><Icon name="star" size={11} /></span>
              <AssetIcon code={r.code} size={18} />
              <b>{r.ai.pair}</b>
            </span>
            <span className="mono watch-px">{r.usd !== undefined ? num(r.usd, r.ai.dp) : '—'}</span>
            <span className="watch-ch">
              {r.price ? (!r.open ? <span className="muted">Closed</span> : <Change pct={r.pct} />) : <span className="muted">{r.noFeed ? 'No feed' : '…'}</span>}
            </span>
          </button>
        ))}
        {!list.length && <div className="watch-none">{group === 'Favorites' && !q ? 'Star markets to pin them here.' : `No match for “${q}”.`}</div>}
      </div>
    </aside>
  );
}

/* ───────── chart ───────── */
function ChartPanel({ asset }: { asset: string }) {
  const { m, portfolio, theme } = useApp();
  const ai = assetInfo(asset);
  const [tf, setTf] = useState<TfId>(() => {
    const saved = localStorage.getItem('tf');
    return TFS.some((t) => t.id === saved) ? (saved as TfId) : '1H';
  });
  const [kind, setKind] = useState<ChartKind>(() => (localStorage.getItem('chartKind') as ChartKind) ?? 'candles');
  const pts = m.series[asset] ?? [];
  const mine = portfolio?.positions.filter((p) => p.asset === asset) ?? [];
  const al = useAlerts();
  const lines: ChartLine[] = [
    ...mine.slice(0, 4).map((p) => ({ price: usdNum(p.entryUsd), label: `Buy #${p.tradeId}` })),
    ...al.alerts.filter((a) => a.asset === asset && a.armed).slice(0, 8)
      .map((a) => ({ price: a.price, label: `Alert ${a.cond === 'above' ? '↑' : '↓'}`, kind: 'alert' as const })),
  ];
  const buyLines = mine.length > 0;
  const alertLines = lines.length > Math.min(mine.length, 4);
  const price = m.prices[asset];
  const noFeed = !price && m.unavailable.includes(asset);
  const hist = useCandles(asset, tf, !noFeed);
  const pickTf = (v: TfId) => { setTf(v); setRange(undefined); localStorage.setItem('tf', v); };
  const [range, setRange] = useState<string>();
  const [view, setView] = useState<{ sec: number | null; tf: number; n: number }>();
  const pickRange = (r: (typeof RANGES)[number]) => {
    setTf(r.tf);
    localStorage.setItem('tf', r.tf);
    setRange(r.id);
    setView((v) => ({ sec: r.sec, tf: TFS.find((t) => t.id === r.tf)!.sec, n: (v?.n ?? 0) + 1 }));
  };
  const pickKind = (v: ChartKind) => { setKind(v); localStorage.setItem('chartKind', v); };

  return (
    <section className="tp chart-panel">
      <div className="chart-bar">
        <div className="seg-mini">
          <span className="muted small">Time</span>
          {TFS.map((t) => <button key={t.id} className={tf === t.id ? 'on' : ''} onClick={() => pickTf(t.id)}>{t.id}</button>)}
        </div>
        <div className="seg-mini" title="Show this much history">
          <span className="muted small">Range</span>
          {RANGES.map((r) => <button key={r.id} className={range === r.id ? 'on' : ''} onClick={() => pickRange(r)}>{r.id}</button>)}
        </div>
        <div className="seg-mini">
          <button className={kind === 'candles' ? 'on' : ''} onClick={() => pickKind('candles')} title="Candles"><Icon name="candles" size={15} /> Candles</button>
          <button className={kind === 'line' ? 'on' : ''} onClick={() => pickKind('line')} title="Line"><Icon name="line" size={15} /> Line</button>
        </div>
        {(buyLines || alertLines) && (
          <span className="chart-meta muted small">
            {buyLines && <span className="chart-legend"><i /> your buy price</span>}
            {alertLines && <span className="chart-legend alert"><i /> your alert</span>}
          </span>
        )}
      </div>
      {noFeed ? (
        <div className="chart-nofeed">
          <Icon name="info" size={22} />
          <b>No price feed for {ai.pair} yet</b>
          <p className="muted small">This market streams on the paid Twelve Data plan. It goes live automatically once the API key is upgraded.</p>
        </div>
      ) : (
        <TradingChart pts={pts} base={hist.base} kind={kind} tf={TFS.find((t) => t.id === tf)!.sec} dp={ai.dp} lines={lines} theme={theme} watermark={ai.pair} drawKey={asset} view={view} onAlertAt={(px) => al.openForm(asset, px)} />
      )}
    </section>
  );
}

/* ───────── order panel ───────── */
function Slippage() {
  const { slippage, setSlippage } = useApp();
  return (
    <div className="slip">
      <span className="muted small" title="If the price moves against you by more than this before your order runs, it is cancelled instead">
        Price protection <Icon name="info" size={12} />
      </span>
      <div className="chips">
        {['0.1', '0.5', '1'].map((v) => <button key={v} className={slippage === v ? 'on' : ''} onClick={() => setSlippage(v)}>{v}%</button>)}
      </div>
    </div>
  );
}

function BuyForm({ asset, price }: { asset: string; price?: Price }) {
  const { cfg, m, acct, actions, slippage, refreshAll, stats } = useApp();
  const ex = stats?.exposure.find((e) => e.asset === asset);
  const w = useWallet();
  const toast = useToast();
  const connect = useConnect();
  const [amount, setAmount] = useState('1000');
  const [busy, setBusy] = useState(false);
  const [levOn, setLevOn] = useState(false); // false = 1x, true = the leverage the stake allows
  const p = cfg.params;
  const lp = cfg.leverage;
  const ai = assetInfo(asset);

  let acfIn = 0n;
  try { acfIn = parseUnits(amount || '0', 18); } catch { /* invalid input */ }
  // 1x always; 5x below 1000 ACF, 10x at or above (the contract checks the same rule)
  const highFrom = BigInt(lp.highLeverageFrom);
  const levAllowed = acfIn >= highFrom ? lp.highLeverage : lp.lowLeverage;
  const lev = levOn ? levAllowed : 1;
  // same maths as TradingEngine.open: the position is tracked in USD
  const usd = price ? BigInt(price.usdPrice) : 0n;
  const priceAcf = price ? toAcf(usd, m.acfUsd) : 0n;
  const openFee = (acfIn * BigInt(p.openFeeBps)) / BPS;
  const marginUsd = ((acfIn - openFee) * m.acfUsd) / WAD;
  const units = usd > 0n && acfIn > openFee ? (marginUsd * BigInt(lev) * WAD) / usd : 0n;
  const levBps = BigInt(lev) * BPS;
  const liqUsd = lev > 1 ? (usd * (levBps - BigInt(lp.liquidationLossBps))) / levBps : 0n;
  const total = acfIn;
  const slipBps = BigInt(Math.round(Number(slippage || '0') * 100));

  const bal = acct?.acf ?? 0n;
  const spendable = bal;
  const cap = spendable; // no maximum trade size: up to the whole balance
  const pctNow = cap > 0n ? Math.min(100, Number((acfIn * 100n) / cap)) : 0;
  const setPct = (pct: number) => {
    const v = (cap * BigInt(Math.round(pct))) / 100n;
    setAmount(formatUnits(v - (v % 10n ** 16n), 18)); // round down to 0.01
  };

  // checked right at the input, so nobody has to scroll down to find out
  const overBalance = !!acct && acfIn > acct.acf;
  const needsApproval = !!acct && acct.allowance < total;
  let problem: string | undefined;
  if (!w.address) problem = undefined;
  else if (!price) problem = 'No live price for this market yet';
  else if (!price.marketOpen) problem = 'Market is closed';
  else if (acct?.paused) problem = 'Trading is paused';
  else if (ex && !ex.tradable) problem = 'This market is closed for new buys';
  else if (acfIn === 0n) problem = 'Enter an amount';
  else if (units === 0n) problem = 'Amount too small for this price';
  else if (acct && bal < total) problem = 'Not enough ACF in your wallet';
  else if (acct && acct.pol === 0n) problem = 'You need a little POL for the network fee';

  const buy = async () => {
    if (!w.client || !w.address) return;
    setBusy(true);
    try {
      const a = cfg.assets.find((x) => x.code === asset)!;
      // 1. the backend checks the order and quotes the price signed by the price signers
      const q = await api.quoteOpen(w.address, a.assetId, acfIn, lev);
      // 2. your wallet sends it to the contract; slippage only covers ACF/USD moving meanwhile
      const entryAcf = toAcf(BigInt(q.preview.usdPrice), BigInt(q.preview.acfUsdPrice));
      await actions.send(q, (entryAcf * (BPS + slipBps)) / BPS);
      toast('ok', `Bought ${label} ${lev}x at ${priceText(asset, q.preview.usdPrice)}. It shows here once the block is final.`);
      refreshAll();
    } catch (e) {
      toast('err', `Buy failed: ${errMsg(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const label = ai.group === 'Forex' ? ai.pair : ai.name;
  return (
    <div className="of">
      <div className="of-row">
        <span className="muted">Available</span>
        <span className="mono">{w.address ? <>{fmt(acct?.acf, 2)} <span className="muted">ACF</span></> : '—'}</span>
      </div>
      <div className="field ro">
        <span className="field-l">Price</span>
        <span className="field-v mono">{price ? priceText(asset, price.usdPrice) : '—'}</span>
        <span className="field-r">Market</span>
      </div>
      <div className={`field ${overBalance ? 'bad' : ''}`}>
        <span className="field-l">Amount</span>
        <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} inputMode="decimal" aria-label="Amount in ACF" aria-invalid={overBalance} />
        <span className="field-r"><AcfCoin size={14} /> ACF</span>
      </div>
      {overBalance && (
        <div className="field-err" role="alert">
          <span>Not enough ACF: you have {fmt(acct?.acf, 2)} ACF</span>
          <button onClick={() => setPct(100)}>Use max</button>
        </div>
      )}
      <div className={`pslider ${!acct || cap === 0n ? 'off' : ''}`} style={{ '--p': `${pctNow}%` } as React.CSSProperties}>
        <div className="pslider-rail">
          <div className="pslider-track"><span className="pslider-fill" /></div>
          {[0, 25, 50, 75, 100].map((x) => <i key={x} className={pctNow >= x ? 'on' : ''} style={{ left: `${x}%` }} />)}
          <input type="range" min={0} max={100} step={1} value={pctNow} disabled={!acct || cap === 0n} onChange={(e) => setPct(Number(e.target.value))} aria-label="Share of your ACF balance" />
        </div>
        <div className="pslider-labels">
          {[0, 25, 50, 75, 100].map((x) => <button key={x} disabled={!acct || cap === 0n} onClick={() => setPct(x)}>{x === 100 ? 'Max' : `${x}%`}</button>)}
        </div>
      </div>

      <div className="lev" role="radiogroup" aria-label="Leverage">
        <span className="muted small" title={`1x, or ${lp.lowLeverage}x below ${fmt(highFrom, 0)} ACF and ${lp.highLeverage}x from ${fmt(highFrom, 0)} ACF. Leveraged trades close automatically at a ${lp.liquidationLossBps / 100}% loss.`}>
          Leverage <Icon name="info" size={12} />
        </span>
        <div className="chips">
          <button className={!levOn ? 'on' : ''} onClick={() => setLevOn(false)} role="radio" aria-checked={!levOn}>1x</button>
          <button className={levOn ? 'on' : ''} onClick={() => setLevOn(true)} role="radio" aria-checked={levOn}>{levAllowed}x</button>
        </div>
      </div>

      <div className="receive">
        <span className="muted small">You receive (est.)</span>
        <b className="mono">{fmt(units, 6)} <span className="unit">{ai.unit === 'oz' ? `oz ${ai.name.toLowerCase()}` : ai.unitLong}</span></b>
        <span className="muted tiny">at {price ? priceText(asset, price.usdPrice) : '—'} {ai.per} · {fmt(priceAcf, ai.dp, true)} ACF</span>
      </div>

      <Slippage />

      {!w.address ? (
        <button className="btn btn-primary block lg" onClick={connect}><Icon name="wallet" size={16} /> Connect wallet to trade</button>
      ) : needsApproval && !problem ? (
        <>
          <button className="btn btn-primary block lg" disabled={actions.busy === 'approve'} onClick={actions.approve}>
            {actions.busy === 'approve' ? 'Enabling…' : 'Enable ACF trading'}
          </button>
          <p className="of-note">One-time approval so the trading contract can take your stake.</p>
        </>
      ) : (
        <button className="btn btn-buy block lg" disabled={busy || !!problem} onClick={buy}>
          {problem ?? (busy ? 'Placing order…' : `Buy ${label}`)}
        </button>
      )}

      <dl className="sum">
        <dt>Your stake in USD</dt><dd>${fmt(marginUsd, 2)}</dd>
        <dt>Position size ({lev}x)</dt><dd>${fmt(marginUsd * BigInt(lev), 2)}</dd>
        <dt>Auto-close price</dt><dd className={lev > 1 ? 'neg' : ''}>{lev > 1 ? priceText(asset, liqUsd) : 'none at 1x'}</dd>
        <dt>Trading fee ({p.openFeeBps / 100}%)</dt><dd>{fmt(openFee, 4)} ACF</dd>
        <dt>Network fee</dt><dd>paid in POL by your wallet</dd>
        <dt className="strong">Total cost</dt><dd className="strong">{fmt(total, 4)} ACF</dd>
      </dl>

      <p className="of-note"><Icon name="bolt" size={12} /> You profit if {ai.upMeans}{lev > 1 ? `, ${lev}× the move` : ''}. Profit and loss follow the USD price; ACF/USD only converts your stake in and your payout out. You confirm in your wallet and pay a small POL network fee.</p>
    </div>
  );
}

/**
 * Every open position, so nothing is hidden: this market's first, then the others (each sells
 * directly from here, whatever market is on screen).
 */
function SellList({ asset, positions }: { asset: string; positions: Position[] }) {
  const { cfg, acct, actions, slippage } = useApp();
  const now = useNow();
  const ai = assetInfo(asset);
  const here = positions.filter((p) => p.asset === asset);
  const others = positions.filter((p) => p.asset !== asset);
  if (!positions.length)
    return (
      <div className="of sell-empty">
        <Icon name="layers" size={22} />
        <b>No open positions</b>
        <p className="muted small">Buy first. Your open positions appear here, ready to sell.</p>
      </div>
    );

  const row = (t: Position, showMarket: boolean) => {
    const pnl = t.current ? BigInt(t.current.unrealizedPnlUsd) : 0n;
    const base = BigInt(t.marginUsd ?? t.acfIn);
    const roi = base > 0n ? Number((pnl * 1_000_000n) / base) / 10_000 : 0;
    const wait = Math.ceil((Date.parse(t.openedAt) + cfg.params.minHoldTime * 1000 - now) / 1000);
    return (
      <div key={t.tradeId} className="sell-row">
        {showMarket && (
          <button className="sell-market" onClick={() => navigate(`/trade/${t.asset}`)} title={`Open the ${assetInfo(t.asset).pair} chart`}>
            <AssetIcon code={t.asset} size={18} /> <b>{assetInfo(t.asset).pair}</b> <Icon name="right" size={12} />
          </button>
        )}
        <div className="of-row">
          <b>{amountOf(t.asset, fmt(t.units, 6))}</b>
          <span className={`mono ${pnl > 0n ? 'up' : pnl < 0n ? 'down' : ''}`}>{pnl > 0n ? '+' : ''}${fmt(pnl, 2)} <span className="roi">({roi >= 0 ? '+' : ''}{roi.toFixed(2)}%)</span></span>
        </div>
        <div className="of-row muted small">
          <span>#{t.tradeId} · {t.leverage}x · entry {priceText(t.asset, t.entryUsd)}{t.leverage > 1 && t.liquidationUsd ? ` · auto-close ${priceText(t.asset, t.liquidationUsd)}` : ''}</span>
          <span>held {duration(now - Date.parse(t.openedAt))}</span>
        </div>
        {wait > 0 ? (
          <button className="btn btn-sell block" disabled>Can sell in {duration(wait * 1000)}</button>
        ) : (
          <button className="btn btn-sell block" disabled={actions.busy === t.tradeId || !t.current || acct?.paused} onClick={() => actions.sell(t, Number(slippage))}>
            {actions.busy === t.tradeId ? 'Selling…' : `Sell for ~${t.current ? fmt(t.current.payoutIfClosed, 2) : '—'} ACF`}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="of">
      <Slippage />
      {here.length > 0 ? (
        <div className="sell-list">{here.map((t) => row(t, false))}</div>
      ) : (
        <p className="muted small sell-none">No open {ai.pair} position.</p>
      )}
      {others.length > 0 && (
        <>
          <div className="sell-group muted small">Your other open positions · {others.length}</div>
          <div className="sell-list">{others.map((t) => row(t, true))}</div>
        </>
      )}
    </div>
  );
}

function OrderPanel({ asset }: { asset: string }) {
  const { m, portfolio } = useApp();
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const all = portfolio?.positions ?? [];
  return (
    <section className="tp order">
      <div className="side-tabs">
        <button className={`buy ${side === 'buy' ? 'on' : ''}`} onClick={() => setSide('buy')}>Buy</button>
        <button className={`sell ${side === 'sell' ? 'on' : ''}`} onClick={() => setSide('sell')}>
          Sell{all.length > 0 && <span className="count">{all.length}</span>}
        </button>
      </div>
      <div className="otype">
        <span className="on">Market</span>
        <span className="muted small" title="Fills at the live price when the platform executes it, within your price protection">Fills at the live price <Icon name="info" size={12} /></span>
      </div>
      {side === 'buy' ? <BuyForm asset={asset} price={m.prices[asset]} /> : <SellList asset={asset} positions={all} />}
    </section>
  );
}

function MarketInfo() {
  const { cfg, m } = useApp();
  const p = cfg.params;
  return (
    <section className="tp minfo">
      <h3>Market rules</h3>
      <dl>
        <dt>Trade size</dt><dd className="mono">any amount</dd>
        <dt>Trading fee</dt><dd className="mono">{p.openFeeBps / 100}% buy · {p.closeFeeBps / 100}% sell</dd>
        <dt>Network fee</dt><dd className="mono">POL gas, paid by your wallet</dd>
        <dt>Minimum hold</dt><dd className="mono">{duration(p.minHoldTime * 1000)}</dd>
        <dt>Max payout</dt><dd className="mono">no cap: follows the price</dd>
        <dt>Leverage</dt><dd className="mono">1x · {cfg.leverage.lowLeverage}x · {cfg.leverage.highLeverage}x from {fmt(cfg.leverage.highLeverageFrom, 0)} ACF</dd>
        <dt>Auto-close</dt><dd className="mono">at a {cfg.leverage.liquidationLossBps / 100}% loss (leveraged)</dd>
        <dt>Settlement</dt><dd className="mono">ACF @ {fmt(m.acfUsd, 4, true)} USD</dd>
      </dl>
    </section>
  );
}

/* ───────── bottom tabs ───────── */
function BottomTabs({ asset }: { asset: string }) {
  const { portfolio, trades } = useApp();
  const [tab, setTab] = useState<'open' | 'closed'>('open');
  const [onlyThis, setOnlyThis] = useState(false);
  const pos = useMemo(() => portfolio?.positions.filter((p) => !onlyThis || p.asset === asset), [portfolio, onlyThis, asset]);
  const trs = useMemo(() => trades?.filter((t) => !onlyThis || t.asset === asset), [trades, onlyThis, asset]);
  return (
    <section className="tp bottom">
      <div className="btabs">
        <button className={tab === 'open' ? 'on' : ''} onClick={() => setTab('open')}>Open positions{portfolio?.openCount ? <span className="nbadge">{portfolio.openCount}</span> : null}</button>
        <button className={tab === 'closed' ? 'on' : ''} onClick={() => setTab('closed')}>Trade history</button>
        <label className="check">
          <input type="checkbox" checked={onlyThis} onChange={(e) => setOnlyThis(e.target.checked)} /> Only {assetInfo(asset).pair}
        </label>
      </div>
      {tab === 'open' && <PositionsTable positions={pos} compact />}
      {tab === 'closed' && <ClosedTradesTable trades={trs} limit={20} />}
    </section>
  );
}

export function TradePage({ asset }: { asset: string }) {
  return (
    <div className="trade">
      <MarketBar asset={asset} />
      <div className="trade-grid">
        <Watchlist asset={asset} />
        <ChartPanel asset={asset} />
        <div className="order-col">
          <OrderPanel asset={asset} />
          <MarketInfo />
        </div>
        <BottomTabs asset={asset} />
      </div>
    </div>
  );
}

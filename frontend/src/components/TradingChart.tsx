import { useEffect, useMemo, useRef, useState } from 'react';
import { DrawingsPrimitive, loadDrawings, saveDrawings, timeToLogical, type Drawing, type Tool } from './drawings';
import {
  AreaSeries, BaselineSeries, CandlestickSeries, ColorType, CrosshairMode, LineStyle, createChart, createTextWatermark,
  type CandlestickData, type DeepPartial, type ChartOptions, type IChartApi, type IPriceLine, type ISeriesApi,
  type ITextWatermarkPluginApi, type LineData, type SeriesType, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import type { Point } from '../lib/market';
import type { Theme } from '../lib/app';
import { num } from '../lib/format';
import { ICON_PATHS } from './ui';

/** A level drawn across the chart: your buy prices (gold, the default) or your alerts (`kind: 'alert'`). */
export interface ChartLine { price: number; label: string; kind?: 'buy' | 'alert' }
export type ChartKind = 'candles' | 'line';

const PALETTE = {
  dark: { bg: '#14171c', text: '#848e9c', grid: 'rgba(43,49,57,.55)', border: '#2b3139', cross: '#5e6673', label: '#2b3139', wm: 'rgba(132,142,156,.07)' },
  light: { bg: '#ffffff', text: '#707a8a', grid: 'rgba(234,236,239,.9)', border: '#eaecef', cross: '#9aa5b5', label: '#474d57', wm: 'rgba(112,122,138,.08)' },
};
const COLORS = {
  dark: { up: '#0ecb81', down: '#f6465d', brand: '#f0b90b', alert: '#3d8bfd' },
  light: { up: '#03a66d', down: '#cf304a', brand: '#c99400', alert: '#1e6fe0' },
};

/** Lightweight-charts shows UTC; shift by the local offset so the axis reads in the user's time zone. */
const localSec = (ms: number) => Math.floor(ms / 1000) - new Date(ms).getTimezoneOffset() * 60;

/** Aggregates price ticks into OHLC candles of `tf` seconds. Each candle opens at the previous close (gapless, FX-style). */
export function toCandles(pts: Point[], tf: number): CandlestickData<UTCTimestamp>[] {
  const out: CandlestickData<UTCTimestamp>[] = [];
  let cur: CandlestickData<UTCTimestamp> | undefined;
  for (const p of pts) {
    const t = (Math.floor(localSec(p.at) / tf) * tf) as UTCTimestamp;
    if (!cur || t > cur.time) {
      if (cur) out.push(cur);
      const open = cur ? cur.close : p.usd;
      cur = { time: t, open, high: Math.max(open, p.usd), low: Math.min(open, p.usd), close: p.usd };
    } else if (t === cur.time) {
      cur.high = Math.max(cur.high, p.usd);
      cur.low = Math.min(cur.low, p.usd);
      cur.close = p.usd;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** A history candle: `time` is the candle's open time in unix seconds (UTC). */
export interface BaseCandle { time: number; open: number; high: number; low: number; close: number }

/**
 * Twelve Data history + live ticks. Ticks inside the newest history candle update it; later ticks
 * start new candles (buckets aligned to UTC like Twelve Data's). Ticks older than the history are ignored.
 * Returns candles with times shifted to the user's time zone for display.
 */
export function mergeCandles(base: BaseCandle[], pts: Point[], tf: number): CandlestickData<UTCTimestamp>[] {
  const out = base.map((c) => ({ ...c }));
  for (const p of pts) {
    const b = Math.floor(p.at / 1000 / tf) * tf;
    const last = out[out.length - 1];
    if (last && b < last.time) continue;
    if (last && b === last.time) {
      last.high = Math.max(last.high, p.usd);
      last.low = Math.min(last.low, p.usd);
      last.close = p.usd;
    } else {
      const open = last ? last.close : p.usd;
      out.push({ time: b, open, high: Math.max(open, p.usd), low: Math.min(open, p.usd), close: p.usd });
    }
  }
  return out.map((c) => ({ ...c, time: localSec(c.time * 1000) as UTCTimestamp }));
}

/** One point per second, strictly ascending (what the chart library requires). */
export function toLine(pts: { at: number; usd: number }[]): LineData<UTCTimestamp>[] {
  const out: LineData<UTCTimestamp>[] = [];
  for (const p of pts) {
    const t = localSec(p.at) as UTCTimestamp;
    const last = out[out.length - 1];
    if (last && t < last.time) continue;
    if (last && t === last.time) last.value = p.usd;
    else out.push({ time: t, value: p.usd });
  }
  return out;
}

function baseOptions(theme: Theme, dp: number): DeepPartial<ChartOptions> {
  const c = PALETTE[theme];
  return {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: c.bg }, textColor: c.text, fontSize: 11, fontFamily: "'Inter Variable', Inter, system-ui, sans-serif", attributionLogo: true },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: c.cross, width: 1, style: LineStyle.Dashed, labelBackgroundColor: c.label },
      horzLine: { color: c.cross, width: 1, style: LineStyle.Dashed, labelBackgroundColor: c.label },
    },
    rightPriceScale: { borderColor: c.border, scaleMargins: { top: 0.14, bottom: 0.1 } },
    timeScale: { borderColor: c.border, timeVisible: true, secondsVisible: false, rightOffset: 6, barSpacing: 9, minBarSpacing: 2 },
    localization: { priceFormatter: (p: number) => num(p, dp) },
  };
}

/** Exchange-grade price chart: candles or area, live updates, your buy prices as dashed lines. */
export function TradingChart({ pts, base, kind, tf, dp, lines = [], theme, watermark, drawKey, view, onAlertAt }: {
  pts: Point[]; base?: BaseCandle[]; kind: ChartKind; tf: number; dp: number; lines?: ChartLine[]; theme: Theme; watermark?: string;
  /** Market code: turns on the drawing tools, saved per market. */
  drawKey?: string;
  /** Show the last `sec` seconds once candles of timeframe `tf` are loaded; `n` changes on every click. */
  view?: { sec: number | null; tf: number; n: number };
  /** Turns on the bell tool: one click on the chart calls this with the price under the cursor. */
  onAlertAt?: (price: number) => void;
}) {
  const alertAt = useRef(onAlertAt);
  useEffect(() => {
    alertAt.current = onAlertAt;
  }, [onAlertAt]);
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi>(undefined);
  const series = useRef<ISeriesApi<SeriesType>>(undefined);
  const wm = useRef<ITextWatermarkPluginApi<Time>>(undefined);
  const priceLines = useRef<IPriceLine[]>([]);
  // ── drawing tools ──
  const times = useRef<number[]>([]);
  const step = useRef(tf);
  useEffect(() => {
    step.current = tf;
  }, [tf]);
  const [drawings] = useState(() => new DrawingsPrimitive(() => times.current, () => step.current));
  const prim = useRef(drawings);
  const [tool, setTool] = useState<Tool>('cursor');
  /** read by the chart's click handler, so a click right after picking a tool already uses it */
  const toolRef = useRef<Tool>('cursor');
  useEffect(() => {
    toolRef.current = tool;
  }, [tool]);
  const [count, setCount] = useState(0);
  const anchor = useRef<Drawing | undefined>(undefined);
  /** What is drawn: redraw key, candle count, and the history array it was built from. */
  const shown = useRef<{ key: string; len: number; base?: BaseCandle[] }>({ key: '', len: 0 });

  useEffect(() => {
    const c = createChart(box.current!, baseOptions(theme, dp));
    chart.current = c;
    wm.current = createTextWatermark(c.panes()[0], { horzAlign: 'center', vertAlign: 'center', lines: [] });
    return () => {
      c.remove();
      chart.current = series.current = wm.current = undefined;
      priceLines.current = [];
      shown.current = { key: '', len: 0, base: undefined };
    };
    // created once; options follow below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    chart.current?.applyOptions(baseOptions(theme, dp));
    wm.current?.applyOptions({
      lines: watermark ? [{ text: watermark, color: PALETTE[theme].wm, fontSize: 64, fontStyle: '700', fontFamily: "'Inter Variable', Inter, sans-serif" }] : [],
    });
  }, [theme, dp, watermark]);

  // (re)create the series when the chart type, colours or precision change
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    if (series.current) c.removeSeries(series.current);
    const col = COLORS[theme];
    const priceFormat = { type: 'price' as const, precision: dp, minMove: 10 ** -dp };
    series.current = kind === 'candles'
      ? c.addSeries(CandlestickSeries, { upColor: col.up, downColor: col.down, borderVisible: false, wickUpColor: col.up, wickDownColor: col.down, priceFormat })
      : c.addSeries(AreaSeries, {
        lineColor: col.brand, lineWidth: 2, topColor: theme === 'dark' ? 'rgba(240,185,11,.22)' : 'rgba(201,148,0,.18)', bottomColor: 'rgba(240,185,11,0)',
        priceFormat, crosshairMarkerRadius: 4,
      });
    priceLines.current = [];
    shown.current = { key: '', len: 0, base: undefined };
    prim.current!.color = col.brand;
    series.current.attachPrimitive(prim.current!);
  }, [kind, theme, dp]);

  /** Start of the loaded history: when it changes (new asset/timeframe), refit the view. */
  const baseStart = base?.length ? base[0].time : 0;
  const data = useMemo(() => {
    if (base?.length) {
      const candles = mergeCandles(base, pts, tf);
      return kind === 'candles' ? candles : candles.map((c) => ({ time: c.time, value: c.close }));
    }
    return kind === 'candles' ? toCandles(pts, tf) : toLine(pts);
  }, [base, pts, kind, tf]);

  useEffect(() => {
    const s = series.current;
    const c = chart.current;
    if (!s || !c) return;
    const key = `${kind}:${tf}:${watermark}:${baseStart}`;
    const prev = shown.current;
    const grew = data.length - prev.len;
    try {
      // Only a live tick moved the last candle: update it. New history from the backend (a new
      // `base` array) is redrawn in full, so real candles replace any built from live ticks while
      // the user was away; the zoom is kept unless the chart itself changed (key).
      if (prev.key === key && prev.base === base && prev.len > 0 && grew >= 0 && grew <= 1) {
        s.update(data[data.length - 1]);
      } else {
        s.setData(data);
        if (prev.key !== key) {
          const want = baseStart ? 150 : kind === 'candles' ? 140 : 500;
          if (data.length > want) c.timeScale().setVisibleLogicalRange({ from: data.length - want, to: data.length + 6 });
          else c.timeScale().fitContent();
        }
      }
    } catch {
      s.setData(data);
    }
    shown.current = { key, len: data.length, base };
    times.current = data.map((d) => d.time as number);
    applyView();
    prim.current?.update();
    // theme/dp included: the series is rebuilt for those and needs its data again
  }, [data, kind, tf, watermark, theme, dp, baseStart, base]);

  // ── range buttons: show the last N months/years once the matching candles are loaded ──
  const pendingView = useRef<{ sec: number | null; tf: number; n: number } | undefined>(undefined);
  function applyView() {
    const v = pendingView.current;
    const c = chart.current;
    if (!v || !c || v.tf !== tf || !baseStart || times.current.length < 2) return;
    const n = times.current.length;
    const from = v.sec === null ? 0 : Math.max(0, timeToLogical(times.current, tf, localSec(Date.now()) - v.sec));
    c.timeScale().setVisibleLogicalRange({ from, to: n - 1 + Math.max(3, (n - from) * 0.03) });
    pendingView.current = undefined;
  }
  useEffect(() => {
    if (!view) return;
    pendingView.current = view;
    applyView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view?.n]);

  // ── drawing: load per market, place with clicks, preview while moving, erase ──
  useEffect(() => {
    const p = prim.current!;
    p.items = drawKey ? loadDrawings(drawKey) : [];
    p.preview = anchor.current = undefined;
    setCount(p.items.length);
    p.update();
  }, [drawKey]);
  useEffect(() => {
    const c = chart.current;
    const p = prim.current!;
    if (!c || !drawKey) return;
    const commit = (d: Drawing) => {
      p.items = [...p.items, d];
      p.preview = anchor.current = undefined;
      saveDrawings(drawKey, p.items);
      setCount(p.items.length);
      toolRef.current = 'cursor';
      setTool('cursor');
      p.update();
    };
    const onClick = (e: { point?: { x: number; y: number } }) => {
      const tool = toolRef.current;
      if (!e.point || tool === 'cursor') return;
      if (tool === 'erase') {
        const hit = p.hit(e.point.x, e.point.y);
        if (hit) {
          p.items = p.items.filter((d) => d !== hit);
          saveDrawings(drawKey, p.items);
          setCount(p.items.length);
          p.update();
        }
        return;
      }
      const at = p.pt(e.point.x, e.point.y);
      if (!at) return;
      if (tool === 'alert') {
        toolRef.current = 'cursor';
        setTool('cursor');
        if (at.price > 0) alertAt.current?.(at.price);
        return;
      }
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      if (tool === 'hline') return commit({ id, kind: 'hline', a: at });
      if (!anchor.current) {
        anchor.current = { id, kind: tool, a: at, b: at };
        p.preview = anchor.current;
        p.update();
      } else {
        commit({ ...anchor.current, b: at } as Drawing);
      }
    };
    const onMove = (e: { point?: { x: number; y: number } }) => {
      if (!e.point || !anchor.current || anchor.current.kind === 'hline' || toolRef.current === 'alert') return;
      const at = p.pt(e.point.x, e.point.y);
      if (!at) return;
      p.preview = { ...anchor.current, b: at };
      p.update();
    };
    // The browser's own events, not the chart library's: the library drops a quick second click
    // at another spot (it waits to see if it is a double-click), which broke two-click tools.
    const el = box.current!;
    const local = (ev: MouseEvent) => {
      const r = el.getBoundingClientRect();
      const x = ev.clientX - r.left, y = ev.clientY - r.top;
      // inside the plot only: not on the price axis or the time axis
      return x >= 0 && x <= c.timeScale().width() && y >= 0 && y <= r.height - c.timeScale().height() ? { x, y } : undefined;
    };
    let down: { x: number; y: number } | undefined;
    const onDown = (ev: PointerEvent) => {
      down = { x: ev.clientX, y: ev.clientY };
    };
    const onUp = (ev: PointerEvent) => {
      if ((ev.target as Element).closest('.draw-bar')) return;
      // a drag pans the chart; only a click places a point
      if (!down || Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 4) return;
      const pt = local(ev);
      if (pt) onClick({ point: pt });
    };
    const onPointerMove = (ev: PointerEvent) => {
      const pt = local(ev);
      if (pt) onMove({ point: pt });
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointermove', onPointerMove);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointermove', onPointerMove);
    };
  }, [drawKey]);
  const pick = (t: Tool) => {
    const p = prim.current!;
    p.preview = anchor.current = undefined;
    p.update();
    const next = toolRef.current === t ? 'cursor' : t;
    toolRef.current = next;
    setTool(next);
  };
  const clearAll = () => {
    const p = prim.current!;
    if (!p.items.length || !drawKey || !confirm(`Delete all ${p.items.length} drawing(s) on this chart?`)) return;
    p.items = [];
    saveDrawings(drawKey, []);
    setCount(0);
    p.update();
  };
  useEffect(() => {
    if (tool === 'cursor') return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && pick('cursor');
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  const linesKey = lines.map((l) => `${l.kind}:${l.label}@${l.price}`).join('|');
  useEffect(() => {
    const s = series.current;
    if (!s) return;
    priceLines.current.forEach((p) => s.removePriceLine(p));
    priceLines.current = lines.map((l) => s.createPriceLine({
      price: l.price, color: l.kind === 'alert' ? COLORS[theme].alert : COLORS[theme].brand, lineWidth: 1,
      lineStyle: l.kind === 'alert' ? LineStyle.Dotted : LineStyle.Dashed, axisLabelVisible: true, title: l.label,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey, kind, theme, dp]);

  const TOOLS: { id: Tool; label: string; d: string }[] = [
    { id: 'cursor', label: 'Cursor', d: 'M5 3l13 7-6 1.5L9.5 18z' },
    { id: 'trend', label: 'Trend line (2 clicks)', d: 'M4 20L20 4M4 20h.01M20 4h.01' },
    { id: 'hline', label: 'Horizontal line (1 click)', d: 'M3 12h18M7 12h.01' },
    { id: 'rect', label: 'Rectangle (2 clicks)', d: 'M4 6h16v12H4z' },
    { id: 'erase', label: 'Eraser: click a drawing to delete it', d: 'M8 20h12M5 15l9-9 5 5-9 9H8z' },
    ...(onAlertAt ? [{ id: 'alert' as const, label: 'Price alert: click a price on the chart', d: ICON_PATHS.bell }] : []),
  ];
  return (
    <div className={`tv-chart ${drawKey && tool !== 'cursor' ? 'drawing' : ''}`} ref={box}>
      {data.length < 2 && <div className="tv-empty">Collecting price data…</div>}
      {drawKey && (
        <div className="draw-bar" role="toolbar" aria-label="Drawing tools">
          {TOOLS.map((t) => (
            <button key={t.id} className={tool === t.id ? 'on' : ''} title={t.label} aria-label={t.label} aria-pressed={tool === t.id} onClick={() => pick(t.id)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={t.d} /></svg>
            </button>
          ))}
          <button title="Delete all drawings on this chart" aria-label="Delete all drawings" disabled={!count} onClick={clearAll}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>
          </button>
        </div>
      )}
      {drawKey && tool !== 'cursor' && tool !== 'erase' && (
        <div className="draw-hint">{tool === 'alert' ? 'Click a price to set an alert there' : tool === 'hline' ? 'Click a price to place the line' : 'Click the start, then the end'} · Esc to cancel</div>
      )}
    </div>
  );
}

/** Cumulative P&L line, green above zero and red below. */
export function PnlChart({ pts, theme, height = 180 }: { pts: { at: number; usd: number }[]; theme: Theme; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi>(undefined);
  const series = useRef<ISeriesApi<'Baseline'>>(undefined);

  useEffect(() => {
    const c = createChart(box.current!, {
      ...baseOptions(theme, 2),
      handleScroll: false, handleScale: false,
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.1 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, fixLeftEdge: true, fixRightEdge: true },
      grid: { vertLines: { visible: false }, horzLines: { color: PALETTE[theme].grid } },
    });
    const col = COLORS[theme];
    series.current = c.addSeries(BaselineSeries, {
      baseValue: { type: 'price', price: 0 }, lineWidth: 2,
      topLineColor: col.up, topFillColor1: theme === 'dark' ? 'rgba(14,203,129,.25)' : 'rgba(3,166,109,.2)', topFillColor2: 'rgba(14,203,129,0)',
      bottomLineColor: col.down, bottomFillColor1: 'rgba(246,70,93,0)', bottomFillColor2: theme === 'dark' ? 'rgba(246,70,93,.25)' : 'rgba(207,48,74,.2)',
      priceLineVisible: false,
    });
    chart.current = c;
    return () => {
      c.remove();
      chart.current = series.current = undefined;
    };
  }, [theme]);

  useEffect(() => {
    series.current?.setData(toLine(pts));
    chart.current?.timeScale().fitContent();
  }, [pts, theme]);

  return <div className="tv-chart" ref={box} style={{ height }} />;
}

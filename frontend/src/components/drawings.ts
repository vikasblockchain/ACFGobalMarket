import type {
  IChartApiBase, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical, SeriesAttachedParameter,
  SeriesType, Time,
} from 'lightweight-charts';

/**
 * Chart drawing tools: trend line, horizontal line, rectangle. Each point is stored as
 * (time, price), so a drawing stays on the same prices and dates when the timeframe or zoom changes.
 * Saved per market in the browser (localStorage), nothing goes to the server.
 */
/** 'alert' is not a drawing: one click on a price opens the new-alert form there. */
export type Tool = 'cursor' | 'trend' | 'hline' | 'rect' | 'erase' | 'alert';
export interface Pt { time: number; price: number }
export type Drawing =
  | { id: string; kind: 'trend'; a: Pt; b: Pt }
  | { id: string; kind: 'rect'; a: Pt; b: Pt }
  | { id: string; kind: 'hline'; a: Pt };

const KEY = (market: string) => `drawings:${market}`;
export function loadDrawings(market: string): Drawing[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(market)) ?? '[]');
    return Array.isArray(v) ? v.filter((d) => d && typeof d.id === 'string' && d.a) : [];
  } catch {
    return [];
  }
}
export function saveDrawings(market: string, d: Drawing[]) {
  if (d.length) localStorage.setItem(KEY(market), JSON.stringify(d));
  else localStorage.removeItem(KEY(market));
}

/**
 * x pixel <-> time, also between and beyond bars (lightweight-charts only maps times that have a
 * bar). `times` are the series' bar times in order; `step` is the bar length in seconds.
 */
export function timeToLogical(times: number[], step: number, t: number): number {
  const n = times.length;
  if (!n) return 0;
  if (t <= times[0]) return (t - times[0]) / step;
  if (t >= times[n - 1]) return n - 1 + (t - times[n - 1]) / step;
  let lo = 0, hi = n - 1; // times[lo] <= t < times[hi]
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  return lo + (t - times[lo]) / (times[hi] - times[lo]);
}
export function logicalToTime(times: number[], step: number, l: number): number {
  const n = times.length;
  if (!n) return 0;
  if (l <= 0) return times[0] + l * step;
  if (l >= n - 1) return times[n - 1] + (l - (n - 1)) * step;
  const i = Math.floor(l);
  return times[i] + (l - i) * (times[i + 1] - times[i]);
}

/** Distance from point p to segment ab, in pixels. */
export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

interface Geo { chart: IChartApiBase<Time>; series: ISeriesApi<SeriesType, Time>; times: () => number[]; step: () => number }

/** The plugin: draws every saved drawing plus the one being placed. */
export class DrawingsPrimitive implements ISeriesPrimitive<Time> {
  items: Drawing[] = [];
  preview: Drawing | undefined;
  color = '#f0b90b';
  private geo?: Geo;
  private requestUpdate?: () => void;

  private readonly times: () => number[];
  private readonly step: () => number;
  constructor(times: () => number[], step: () => number) {
    this.times = times;
    this.step = step;
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.geo = { chart: p.chart, series: p.series, times: this.times, step: this.step };
    this.requestUpdate = p.requestUpdate;
  }
  detached() {
    this.geo = undefined;
  }
  update() {
    this.requestUpdate?.();
  }

  /** Pixel position of a point, or null if the chart is not ready. */
  xy(p: Pt): { x: number; y: number } | null {
    const g = this.geo;
    if (!g) return null;
    const x = g.chart.timeScale().logicalToCoordinate(timeToLogical(g.times(), g.step(), p.time) as Logical);
    const y = g.series.priceToCoordinate(p.price);
    return x === null || y === null ? null : { x, y };
  }
  /** Chart point under a pixel position. */
  pt(x: number, y: number): Pt | null {
    const g = this.geo;
    if (!g) return null;
    const l = g.chart.timeScale().coordinateToLogical(x);
    const price = g.series.coordinateToPrice(y);
    return l === null || price === null ? null : { time: logicalToTime(g.times(), g.step(), l), price };
  }
  /** The drawing under a pixel position (for the eraser), topmost first. */
  hit(x: number, y: number, tol = 6): Drawing | undefined {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const d = this.items[i];
      const a = this.xy(d.a);
      if (!a) continue;
      if (d.kind === 'hline') {
        if (Math.abs(y - a.y) <= tol) return d;
        continue;
      }
      const b = this.xy(d.b);
      if (!b) continue;
      if (d.kind === 'trend' && distToSegment(x, y, a.x, a.y, b.x, b.y) <= tol) return d;
      if (d.kind === 'rect') {
        const [l, r, t, bt] = [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y)];
        if (x >= l - tol && x <= r + tol && y >= t - tol && y <= bt + tol) return d;
      }
    }
    return undefined;
  }

  paneViews(): IPrimitivePaneView[] {
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
          const all = this.preview ? [...this.items, this.preview] : this.items;
          for (const d of all) {
            const dashed = d === this.preview;
            const a = this.xy(d.a);
            if (!a) continue;
            ctx.save();
            ctx.strokeStyle = this.color;
            ctx.fillStyle = this.color;
            ctx.lineWidth = Math.max(1, Math.round(1.5 * hr));
            if (dashed) ctx.setLineDash([6 * hr, 4 * hr]);
            if (d.kind === 'hline') {
              const y = Math.round(a.y * vr);
              ctx.beginPath();
              ctx.moveTo(0, y);
              ctx.lineTo(bitmapSize.width, y);
              ctx.stroke();
            } else {
              const b = this.xy(d.b);
              if (b) {
                if (d.kind === 'trend') {
                  ctx.beginPath();
                  ctx.moveTo(a.x * hr, a.y * vr);
                  ctx.lineTo(b.x * hr, b.y * vr);
                  ctx.stroke();
                  for (const p of [a, b]) {
                    ctx.beginPath();
                    ctx.arc(p.x * hr, p.y * vr, 3 * hr, 0, Math.PI * 2);
                    ctx.fill();
                  }
                } else {
                  const x = Math.min(a.x, b.x) * hr, y = Math.min(a.y, b.y) * vr;
                  const w = Math.abs(b.x - a.x) * hr, h = Math.abs(b.y - a.y) * vr;
                  ctx.globalAlpha = 0.12;
                  ctx.fillRect(x, y, w, h);
                  ctx.globalAlpha = 1;
                  ctx.strokeRect(x, y, w, h);
                }
              }
            }
            ctx.restore();
          }
        });
      },
    };
    return [{ renderer: () => renderer }];
  }
}

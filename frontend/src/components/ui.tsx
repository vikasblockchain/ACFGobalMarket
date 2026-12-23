import type { ReactNode } from 'react';
import { assetBadge } from '../lib/assets';
import { pctText } from '../lib/format';
import type { Point } from '../lib/market';

/* ───────── icons (inline SVG, 24px grid, stroke-based) ───────── */
const PATHS = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.35-4.35',
  sun: 'M12 3v2M12 19v2M5.64 5.64l1.41 1.41M16.95 16.95l1.41 1.41M3 12h2M19 12h2M5.64 18.36l1.41-1.41M16.95 7.05l1.41-1.41M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z',
  chevron: 'M6 9l6 6 6-6',
  right: 'M5 12h14M13 6l6 6-6 6',
  wallet: 'M3 7a2 2 0 0 1 2-2h13v4M3 7v10a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zM16 14h.01',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  logout: 'M15 4h4v16h-4M10 17l5-5-5-5M15 12H3',
  bolt: 'M13 2L4 14h7l-1 8 9-12h-7z',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4',
  chart: 'M4 19V5M4 19h16M8 15l3-4 3 2 5-6',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  check: 'M5 12l5 5 9-10',
  x: 'M6 6l12 12M18 6L6 18',
  info: 'M12 8h.01M11 12h1v5h1M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  flame: 'M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-3-1-5.5 1-8.5z',
  up: 'M4 17l6-6 4 4 6-7M14 8h6v6',
  down: 'M4 7l6 6 4-4 6 7M14 16h6v-6',
  gas: 'M4 20V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v15M3 20h12M14 9h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V8l-3-3M7 8h4',
  pen: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  link: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
  pie: 'M12 3v9h9A9 9 0 1 1 12 3zM15 3.5A9 9 0 0 1 20.5 9H15z',
  clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  db: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  flow: 'M5 6h6v4H5zM13 14h6v4h-6zM8 10v3a1 1 0 0 0 1 1h4',
  candles: 'M7 4v3M7 15v5M5 7h4v8H5zM17 4v5M17 17v3M15 9h4v8h-4z',
  line: 'M3 17l5-6 4 3 8-9',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  plus: 'M12 5v14M5 12h14',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
} as const;

export type IconName = keyof typeof PATHS;
/** Raw paths, for toolbars that draw their own <svg>. */
export const ICON_PATHS = PATHS;

export const Icon = ({ name, size = 16, className = '', stroke = 1.8 }: { name: IconName; size?: number; className?: string; stroke?: number }) => (
  <svg className={`ico ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);

export const Logo = ({ size = 30 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="logo-mark">
    <defs>
      <linearGradient id="logo-g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fde58a" />
        <stop offset=".45" stopColor="#f0b90b" />
        <stop offset="1" stopColor="#c98a00" />
      </linearGradient>
    </defs>
    <rect width="32" height="32" rx="8" fill="url(#logo-g)" />
    <path fillRule="evenodd" d="M16 6.5 24.8 25.5H20.7L19 21.5H13L11.3 25.5H7.2ZM14.3 18.4H17.7L16 14.3Z" fill="#14171c" />
  </svg>
);

/** Exchange-style coin badge: metals show their element, FX their currency, with a small $ for USD pairs. */
export function AssetIcon({ code, size = 28 }: { code: string; size?: number }) {
  const b = assetBadge(code);
  const fs = size * (b.text.length >= 3 ? 0.3 : b.text.length === 2 ? 0.38 : 0.5);
  return (
    <span className="aicon" style={{ width: size, height: size }}>
      <span className="aicon-c" style={{ background: b.bg, color: b.fg, fontSize: fs }}>
        {b.drop ? (
          <svg viewBox="0 0 24 24" width={size * 0.55} height={size * 0.55}><path d="M12 3c3 4 6 7.5 6 11a6 6 0 0 1-12 0c0-3.5 3-7 6-11z" fill="currentColor" /></svg>
        ) : b.text}
      </span>
      {b.usd && <span className="aicon-sub" style={{ fontSize: Math.max(7, size * 0.26) }}>$</span>}
    </span>
  );
}

export const AcfCoin = ({ size = 18 }: { size?: number }) => (
  <span className="acf-coin" style={{ width: size, height: size, fontSize: size * 0.55 }}>A</span>
);

/** Coloured change pill (+1.23%). */
export const Change = ({ pct, solid = false, dp = 2 }: { pct?: number; solid?: boolean; dp?: number }) => {
  const cls = pct === undefined ? 'flat' : pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  return <span className={`chg ${cls} ${solid ? 'solid' : ''}`}>{pctText(pct, dp)}</span>;
};

export const Stat = ({ label, value, sub, cls = '', icon }: { label: ReactNode; value: ReactNode; sub?: ReactNode; cls?: string; icon?: IconName }) => (
  <div className="stat">
    <div className="stat-l">{icon && <Icon name={icon} size={14} />}{label}</div>
    <div className={`stat-v mono ${cls}`}>{value}</div>
    {sub && <div className="stat-s">{sub}</div>}
  </div>
);

export const LiveDot = ({ on = true }: { on?: boolean }) => <i className={`live-dot ${on ? 'on' : ''}`} />;

export function Empty({ icon = 'info', title, children, action }: { icon?: IconName; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-ico"><Icon name={icon} size={22} /></div>
      <div className="empty-t">{title}</div>
      {children && <div className="empty-d">{children}</div>}
      {action}
    </div>
  );
}

/** Tiny inline trend line for lists, with a soft fill. */
export function Spark({ pts, w = 96, h = 32, fill = true }: { pts?: Point[]; w?: number; h?: number; fill?: boolean }) {
  if (!pts || pts.length < 2) return <svg width={w} height={h} className="spark" />;
  const step = Math.max(1, Math.floor(pts.length / 80));
  const tail = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  const ys = tail.map((p) => p.usd);
  const lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || 1;
  const xy = tail.map((p, i) => [((i / (tail.length - 1)) * (w - 2) + 1), h - 3 - ((p.usd - lo) / span) * (h - 6)] as const);
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const up = ys[ys.length - 1] >= ys[0];
  const color = up ? 'var(--up)' : 'var(--down)';
  const id = `sp-${up ? 'u' : 'd'}`;
  return (
    <svg width={w} height={h} className="spark" aria-hidden="true">
      {fill && (
        <>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity=".28" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${d}L${w - 1},${h}L1,${h}Z`} fill={`url(#${id})`} />
        </>
      )}
      <path d={d} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

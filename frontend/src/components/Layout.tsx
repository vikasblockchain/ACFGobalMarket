import { useCallback, useState } from 'react';
import { chainName, PENDING, useApp } from '../lib/app';
import { assetInfo } from '../lib/assets';
import { fmt, num } from '../lib/format';
import { seriesChange, usdNum } from '../lib/market';
import { Link } from '../lib/router';
import { AssetIcon, Change, Icon, LiveDot, Logo, AcfCoin } from './ui';
import { useOutside, WalletButton } from './Wallet';
import { BellButton } from './Alerts';

export type Page = 'home' | 'trade' | 'portfolio' | 'platform' | 'flow' | 'db' | 'missing';

export function Header({ page }: { page: Page }) {
  const { cfg, acct, portfolio, orders, devTools, theme, toggleTheme, lastAsset } = useApp();
  const [more, setMore] = useState(false);
  const close = useCallback(() => setMore(false), []);
  const moreRef = useOutside(more, close);
  const openCount = portfolio?.openCount ?? 0;
  const pending = orders?.filter((o) => PENDING.includes(o.status)).length ?? 0;

  return (
    <header className="topbar">
      <Link to="/" className="brand" aria-label="ACF Markets home">
        <Logo />
        <span className="brand-name">ACF<span>Markets</span></span>
      </Link>
      <nav className="nav">
        <Link to="/" className={page === 'home' ? 'on' : ''}>Home</Link>
        <Link to={`/trade/${lastAsset}`} className={page === 'trade' ? 'on' : ''}>Trade</Link>
        <Link to="/portfolio" className={page === 'portfolio' ? 'on' : ''}>
          Portfolio{openCount > 0 && <span className="nbadge">{openCount}</span>}
          {pending > 0 && <span className="nbadge info" title="Orders executing">{pending}</span>}
        </Link>
        <Link to="/platform" className={page === 'platform' ? 'on' : ''}>{acct?.isAdmin ? 'Admin' : 'Platform'}</Link>
        {devTools && (
          <div className="nav-more" ref={moreRef}>
            <button className={`nav-btn ${page === 'flow' || page === 'db' ? 'on' : ''}`} onClick={() => setMore((o) => !o)}>
              Developer <Icon name="chevron" size={13} />
            </button>
            {more && (
              <div className="menu nav-menu" onClick={close}>
                <Link to="/dev/flow" className="menu-item"><Icon name="flow" /><span>Data flow</span><span className="muted small">live</span></Link>
                <Link to="/dev/db" className="menu-item"><Icon name="db" /><span>Database</span><span className="muted small">tables</span></Link>
              </div>
            )}
          </div>
        )}
      </nav>
      <div className="top-r">
        <span className={`net-pill ${cfg.chainId === 137 ? 'main' : ''}`} title={`Chain ID ${cfg.chainId}`}>
          <LiveDot on /> {chainName(cfg.chainId)}
        </span>
        <BellButton />
        <button className="icon-btn" title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`} onClick={toggleTheme}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
        <WalletButton />
      </div>
    </header>
  );
}

/** Scrolling price ticker under the header. Hover pauses it. */
export function Ticker() {
  const { cfg, m } = useApp();
  const live = cfg.assets.filter((a) => m.prices[a.code]);
  if (!live.length) return <div className="ticker" />;
  const items = (hidden: boolean) => (
    <>
      {live.map((a) => {
        const ai = assetInfo(a.code);
        const p = m.prices[a.code];
        return (
          <Link key={a.code} to={`/trade/${a.code}`} className={`tick ${m.flash[a.code] ?? ''}`} tabIndex={hidden ? -1 : 0}>
            <AssetIcon code={a.code} size={16} />
            <span className="tick-sym">{ai.pair}</span>
            <span className="mono tick-px">{num(usdNum(p.usdPrice), ai.dp)}</span>
            <Change pct={seriesChange(m.series[a.code])?.pct} />
          </Link>
        );
      })}
      <span className="tick static">
        <AcfCoin size={16} />
        <span className="tick-sym">ACF/USD</span>
        <span className="mono tick-px">{fmt(m.acfUsd, 4, true)}</span>
      </span>
    </>
  );
  return (
    <div className="ticker" aria-label="Live prices">
      <div className="ticker-track" style={{ animationDuration: `${Math.max(40, live.length * 5)}s` }}>
        <div className="ticker-set">{items(false)}</div>
        <div className="ticker-set" aria-hidden="true">{items(true)}</div>
      </div>
    </div>
  );
}

export function StatusBar() {
  const { cfg, m, stats } = useApp();
  const polled = Math.max(0, Object.keys(m.prices).length - (m.stream?.subscribed.length ?? 0));
  return (
    <footer className="statusbar">
      <span className={m.live ? 'up' : 'down'}><LiveDot on={m.live} />{m.live ? 'Connected' : 'Reconnecting…'}</span>
      <span>
        Price feed{' '}
        <b>{m.stream?.connected ? `live · ${m.stream.subscribed.length} streaming` : 'stream offline'}</b>
        {polled > 0 && <> · {polled} polled</>}
        {m.unavailable.length > 0 && <> · {m.unavailable.length} need paid plan</>}
      </span>
      <span>Trading {stats ? (stats.paused ? <b className="down">paused</b> : <b className="up">open</b>) : '—'}</span>
      {stats?.indexer.lastBlock && <span>Block <b className="mono">#{stats.indexer.lastBlock}</b></span>}
      <span className="sb-r">Market data: Twelve Data · {chainName(cfg.chainId)}</span>
    </footer>
  );
}

export function Footer() {
  const { lastAsset } = useApp();
  return (
    <footer className="site-footer">
      <div className="container foot-grid">
        <div className="foot-brand">
          <Link to="/" className="brand"><Logo size={26} /><span className="brand-name">ACF<span>Markets</span></span></Link>
          <p>Trade gold, silver, oil and the world's major currencies straight from your wallet, settled on-chain in ACF.</p>
        </div>
        <div>
          <h4>Trade</h4>
          <Link to={`/trade/${lastAsset}`}>Trading terminal</Link>
          <Link to="/trade/XAU">Gold · XAU/USD</Link>
          <Link to="/trade/EUR">Euro · EUR/USD</Link>
          <Link to="/#markets">All markets</Link>
        </div>
        <div>
          <h4>Account</h4>
          <Link to="/portfolio">Portfolio</Link>
          <Link to="/portfolio?tab=history">Trade history</Link>
          <Link to="/portfolio?tab=orders">Orders</Link>
        </div>
        <div>
          <h4>Platform</h4>
          <Link to="/platform">Treasury &amp; exposure</Link>
          <Link to="/platform">Fees &amp; limits</Link>
          <Link to="/platform">Smart contracts</Link>
        </div>
      </div>
      <div className="container foot-legal">
        <span>© {new Date().getFullYear()} ACF Markets</span>
        <span>Trading carries risk. Prices can move against you and you can lose the ACF you put in. Payouts are capped and paid from the platform treasury.</span>
      </div>
    </footer>
  );
}

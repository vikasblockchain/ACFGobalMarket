import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PublicClient } from 'viem';
import { api, type AppConfig } from './lib/api';
import { acfAbi, ADMIN_ROLE, chainFor, engineAbi, makePublicClient } from './lib/chain';
import { API_URL } from './lib/env';
import { usePoll } from './lib/hooks';
import { useWallet, WalletProvider } from './lib/wallet';
import { useMarket, usdNum } from './lib/market';
import { assetInfo } from './lib/assets';
import { num } from './lib/format';
import { useTradeActions } from './lib/actions';
import { AppProvider, type AccountState, type AppState, type Theme } from './lib/app';
import { Link, navigate, useLocation } from './lib/router';
import { ToastProvider } from './components/Toasts';
import { AlertForm } from './components/Alerts';
import { AlertsProvider } from './lib/alerts';
import { ConnectProvider } from './components/Wallet';
import { Footer, Header, StatusBar, Ticker, type Page } from './components/Layout';
import { Empty, Icon, Logo } from './components/ui';
import { HomePage } from './pages/Home';
import { TradePage } from './pages/Trade';
import { PortfolioPage } from './pages/Portfolio';
import { PlatformPage } from './pages/Platform';
import { DataFlow } from './components/DataFlow';
import { Database } from './components/Database';

export type { AccountState };

export default function App() {
  const [cfg, setCfg] = useState<AppConfig>();
  const [err, setErr] = useState<string>();
  const load = useCallback(() => {
    setErr(undefined);
    api.config().then(setCfg).catch((e: Error) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  if (err)
    return (
      <div className="boot">
        <Logo size={44} />
        <h1>Can't reach the trading server</h1>
        <p className="muted">Could not load <code>{API_URL}/config</code>: {err}</p>
        <p className="muted small">Locally, start the stack with <code>./scripts/dev-up.sh</code> from the repo root.</p>
        <button className="btn btn-primary" onClick={load}>Retry</button>
      </div>
    );
  if (!cfg)
    return (
      <div className="boot">
        <Logo size={44} />
        <div className="boot-bar"><span /></div>
        <p className="muted small">Connecting to markets…</p>
      </div>
    );
  return <Loaded cfg={cfg} />;
}

function Loaded({ cfg }: { cfg: AppConfig }) {
  const chain = useMemo(() => chainFor(cfg.chainId), [cfg.chainId]);
  const pub = useMemo(() => makePublicClient(chain) as PublicClient, [chain]);
  return (
    <ToastProvider>
      <WalletProvider chain={chain}>
        <ConnectProvider chainId={cfg.chainId}>
          <Main cfg={cfg} pub={pub} />
        </ConnectProvider>
      </WalletProvider>
    </ToastProvider>
  );
}

function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem('theme') as Theme) ?? 'dark');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))] as const;
}

function route(path: string, search: string, codes: string[]): { page: Page; asset?: string; tab?: string } {
  const [, a, b] = path.split('/');
  if (path === '/') return { page: 'home' };
  if (a === 'trade') return { page: 'trade', asset: b?.toUpperCase() };
  if (a === 'portfolio') return { page: 'portfolio', tab: new URLSearchParams(search).get('tab') ?? undefined };
  if (a === 'history') return { page: 'portfolio', tab: 'history' };
  if (a === 'platform' || a === 'system' || a === 'admin') return { page: 'platform' };
  if (a === 'dev' && b === 'flow') return { page: 'flow' };
  if (a === 'dev' && (b === 'db' || b === 'database')) return { page: 'db' };
  if (a && codes.includes(a.toUpperCase())) return { page: 'trade', asset: a.toUpperCase() };
  return { page: 'missing' };
}

function Main({ cfg, pub }: { cfg: AppConfig; pub: PublicClient }) {
  const w = useWallet();
  const loc = useLocation();
  const codes = useMemo(() => cfg.assets.map((a) => a.code), [cfg.assets]);
  const r = route(loc.path, loc.search, codes);

  const [lastAsset, setLastAsset] = useState(() => {
    const saved = localStorage.getItem('asset');
    return saved && codes.includes(saved) ? saved : (codes[0] ?? 'XAU');
  });
  const asset = r.asset && codes.includes(r.asset) ? r.asset : lastAsset;
  useEffect(() => {
    if (r.page !== 'trade') return;
    if (r.asset !== asset) navigate(`/trade/${asset}`, { replace: true, keepScroll: true });
    if (asset !== lastAsset) setLastAsset(asset);
    localStorage.setItem('asset', asset);
  }, [r.page, r.asset, asset, lastAsset]);

  const [slippage, setSlippage] = useState('0.5');
  const [theme, toggleTheme] = useTheme();
  const [devTools, setDevTools] = useState(false);
  useEffect(() => {
    api.devTables().then(() => setDevTools(true)).catch(() => setDevTools(false));
  }, []);

  const m = useMarket(cfg);

  const acctPoll = usePoll(
    w.address
      ? async () => {
          const a = w.address!;
          const e = cfg.contracts.tradingEngine;
          const [pol, acf, allowance, isAdmin, paused] = await Promise.all([
            pub.getBalance({ address: a }),
            pub.readContract({ address: cfg.contracts.acf, abi: acfAbi, functionName: 'balanceOf', args: [a] }),
            pub.readContract({ address: cfg.contracts.acf, abi: acfAbi, functionName: 'allowance', args: [a, e] }),
            pub.readContract({ address: e, abi: engineAbi, functionName: 'hasRole', args: [ADMIN_ROLE, a] }),
            pub.readContract({ address: e, abi: engineAbi, functionName: 'paused' }),
          ]);
          return { pol, acf, allowance, isAdmin, paused };
        }
      : null,
    4_000,
    [w.address],
  );
  const portfolio = usePoll(w.address ? () => api.portfolio(w.address!) : null, 3_000, [w.address]);
  const orders = usePoll(w.address ? () => api.orders(w.address!) : null, 2_000, [w.address]);
  const trades = usePoll(w.address ? () => api.trades(w.address!) : null, 5_000, [w.address]);
  const stats = usePoll(api.stats, 5_000);

  const refreshAll = () => {
    acctPoll.refresh();
    portfolio.refresh();
    orders.refresh();
    trades.refresh();
    stats.refresh();
  };
  const acct: AccountState | undefined = acctPoll.data && { ...acctPoll.data, pub, refresh: refreshAll };
  const actions = useTradeActions(cfg, pub, refreshAll);

  const state: AppState = {
    cfg, pub, m, acct, actions, slippage, setSlippage, refreshAll, devTools, theme, toggleTheme, lastAsset: asset,
    portfolio: portfolio.data, orders: orders.data, trades: trades.data?.trades, stats: stats.data,
  };

  useEffect(() => {
    const titles: Partial<Record<Page, string>> = { home: 'Trade Gold, Silver & FX', portfolio: 'Portfolio', platform: 'Platform', flow: 'Data flow', db: 'Database' };
    const p = m.prices[asset];
    document.title = r.page === 'trade'
      ? `${p ? num(usdNum(p.usdPrice), assetInfo(asset).dp) + ' · ' : ''}${assetInfo(asset).pair} · ACF Markets`
      : `${titles[r.page] ?? 'Not found'} · ACF Markets`;
  }, [r.page, asset, m.prices]);

  return (
    <AppProvider value={state}>
      <AlertsProvider>
      <div className={`app page-${r.page}`}>
        <Header page={r.page} />
        <Ticker />
        {acct?.paused && <div className="banner warn"><Icon name="info" /> Trading is paused by the platform. Open trades are safe; buying and selling resume when it is unpaused.</div>}
        <main className="main">
          {r.page === 'home' && <HomePage />}
          {r.page === 'trade' && <TradePage asset={asset} />}
          {r.page === 'portfolio' && <PortfolioPage tab={r.tab} />}
          {r.page === 'platform' && <PlatformPage />}
          {r.page === 'flow' && <div className="container page"><section className="card pad"><DataFlow cfg={cfg} pub={pub} /></section></div>}
          {r.page === 'db' && <div className="container page"><section className="card pad"><Database /></section></div>}
          {r.page === 'missing' && (
            <div className="container page">
              <Empty icon="globe" title="Page not found" action={<Link to="/" className="btn btn-primary">Back to home</Link>}>
                There is nothing at <code>{loc.path}</code>.
              </Empty>
            </div>
          )}
        </main>
        {r.page !== 'trade' && <Footer />}
        <StatusBar />
      </div>
      <AlertForm />
      </AlertsProvider>
    </AppProvider>
  );
}

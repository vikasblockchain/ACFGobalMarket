import { chainName, useApp } from '../lib/app';
import { System } from '../components/System';
import { LiveDot } from '../components/ui';

export function PlatformPage() {
  const { cfg, stats, acct, m } = useApp();
  return (
    <div className="container page">
      <div className="pf-head">
        <div>
          <h1>{acct?.isAdmin ? 'Admin' : 'Platform'}</h1>
          <span className="muted small">
            Treasury, exposure and the contract rules every trade follows · {chainName(cfg.chainId)}{' '}
            <span className={stats?.paused ? 'down' : 'up'}><LiveDot on={!stats?.paused} />{stats ? (stats.paused ? 'paused' : 'trading open') : ''}</span>
          </span>
        </div>
      </div>
      <section className="card pad system">
        <System cfg={cfg} stats={stats} acct={acct} acfUsd={m.acfUsd} />
      </section>
    </div>
  );
}

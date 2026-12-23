import { useEffect, useMemo, useState } from 'react';
import { io } from 'socket.io-client';
import type { PublicClient } from 'viem';
import { api, type AppConfig, type FlowEvent } from '../lib/api';
import { acfAbi } from '../lib/chain';
import { API_URL } from '../lib/env';
import { fmt, short } from '../lib/format';
import { usePoll } from '../lib/hooks';

const LAYERS: { key: FlowEvent['layer']; label: string; sub: string }[] = [
  { key: 'api', label: 'API', sub: 'checks · signs quote' },
  { key: 'price', label: 'Price signers', sub: '2 of 3 agree' },
  { key: 'db', label: 'Postgres', sub: 'orders · trades' },
  { key: 'wallet', label: 'Wallet', sub: 'user sends tx · pays gas' },
  { key: 'chain', label: 'Blockchain', sub: 'Engine · Treasury · ACF' },
  { key: 'indexer', label: 'Indexer', sub: 'events → DB' },
];

const tokenAbi = [
  ...acfAbi,
  { type: 'function', name: 'name', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'totalSupply', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
] as const;

export function DataFlow({ cfg, pub }: { cfg: AppConfig; pub: PublicClient }) {
  const [events, setEvents] = useState<FlowEvent[]>([]);
  const [selected, setSelected] = useState<string>();
  const [follow, setFollow] = useState(true);
  const [live, setLive] = useState(false);

  useEffect(() => {
    api.devFlow().then(setEvents).catch(() => {});
    const s = io(`${API_URL}/flow`, { transports: ['websocket'] });
    s.on('connect', () => setLive(true));
    s.on('disconnect', () => setLive(false));
    s.on('flow', (e: FlowEvent) => setEvents((xs) => (xs.some((x) => x.seq === e.seq) ? xs : [...xs.slice(-499), e])));
    return () => void s.disconnect();
  }, []);

  // group by order, newest first
  const orders = useMemo(() => {
    const m = new Map<string, FlowEvent[]>();
    for (const e of events) if (e.orderId) m.set(e.orderId, [...(m.get(e.orderId) ?? []), e]);
    return [...m.entries()].map(([id, evs]) => ({ id, evs })).sort((a, b) => b.evs[0].seq - a.evs[0].seq);
  }, [events]);

  const newest = orders[0]?.id;
  useEffect(() => {
    if (follow && newest) setSelected(newest);
  }, [newest, follow]);

  const current = orders.find((o) => o.id === selected) ?? orders[0];
  const seenLayers = new Set(current?.evs.map((e) => e.layer));
  const lastLayer = current?.evs[current.evs.length - 1]?.layer;
  const t0 = current ? Date.parse(current.evs[0].at) : 0;

  const contracts = usePoll(async () => {
    const [name, symbol, supply, treasuryBal, block] = await Promise.all([
      pub.readContract({ address: cfg.contracts.acf, abi: tokenAbi, functionName: 'name' }),
      pub.readContract({ address: cfg.contracts.acf, abi: tokenAbi, functionName: 'symbol' }),
      pub.readContract({ address: cfg.contracts.acf, abi: tokenAbi, functionName: 'totalSupply' }),
      pub.readContract({ address: cfg.contracts.acf, abi: tokenAbi, functionName: 'balanceOf', args: [cfg.contracts.treasury] }),
      pub.getBlockNumber(),
    ]);
    return { name, symbol, supply, treasuryBal, block };
  }, 3000);

  return (
    <div className="flow">
      <div className="contracts">
        <div className="contract">
          <div className="muted small">Token contract</div>
          <b>{contracts.data?.name ?? 'ACF'} ({contracts.data?.symbol ?? '—'})</b>
          <div className="mono small" title={cfg.contracts.acf}>{short(cfg.contracts.acf)}</div>
          <div className="small">supply {fmt(contracts.data?.supply, 0)}</div>
        </div>
        <div className="arrow">⇄</div>
        <div className="contract">
          <div className="muted small">Trading contract</div>
          <b>TradingEngine</b>
          <div className="mono small" title={cfg.contracts.tradingEngine}>{short(cfg.contracts.tradingEngine)}</div>
          <div className="small">buy · sell · trade records</div>
        </div>
        <div className="arrow">⇄</div>
        <div className="contract">
          <div className="muted small">Funds contract</div>
          <b>Treasury</b>
          <div className="mono small" title={cfg.contracts.treasury}>{short(cfg.contracts.treasury)}</div>
          <div className="small">holds {fmt(contracts.data?.treasuryBal, 2)} ACF</div>
        </div>
        <div className="contract chainbox">
          <div className="muted small">Chain {cfg.chainId}</div>
          <b>block {contracts.data?.block?.toString() ?? '—'}</b>
          <div className="small"><span className={`dot inline ${live ? 'on' : ''}`} /> flow stream {live ? 'live' : 'offline'}</div>
        </div>
      </div>

      <div className="pipeline">
        {LAYERS.map((l, i) => (
          <div key={l.key} className="pipe-wrap">
            <div className={`pipe L-${l.key} ${seenLayers.has(l.key) ? 'seen' : ''} ${lastLayer === l.key ? 'active' : ''}`}>
              <b>{l.label}</b>
              <span className="small muted">{l.sub}</span>
            </div>
            {i < LAYERS.length - 1 && <span className="pipe-arrow">→</span>}
          </div>
        ))}
      </div>

      <div className="flow-body">
        <div className="flow-orders">
          <div className="row-between">
            <b className="small">Orders</b>
            <label className="inline small"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow newest</label>
          </div>
          {orders.length === 0 && <p className="muted small">Place a Buy or Sell and watch it flow through the system here.</p>}
          {orders.map((o) => {
            const last = o.evs[o.evs.length - 1];
            const failed = o.evs.some((e) => e.ok === false);
            const done = o.evs.some((e) => e.title.startsWith("UPDATE orders SET status = 'EXECUTED'"));
            const kind = o.evs[0].title.includes('Open') ? 'Buy' : o.evs[0].title.includes('Close') ? 'Sell' : 'Order';
            return (
              <button key={o.id} className={`flow-order ${o.id === current?.id ? 'sel' : ''}`} onClick={() => { setFollow(false); setSelected(o.id); }}>
                <span>{kind} <span className="mono muted">{o.id.slice(0, 8)}</span></span>
                <span className={`chip ${failed ? 'err' : done ? 'ok' : 'info'}`}>{failed ? 'failed' : done ? 'done' : 'running'}</span>
                <span className="muted small">{new Date(o.evs[0].at).toLocaleTimeString()} · {o.evs.length} steps · {Date.parse(last.at) - Date.parse(o.evs[0].at)} ms</span>
              </button>
            );
          })}
        </div>

        <div className="timeline">
          {current?.evs.map((e) => (
            <details key={e.seq} className={`step ${e.ok === false ? 'bad' : ''}`} open={e.layer === 'chain' && e.title.startsWith('Mined')}>
              <summary>
                <span className={`lb L-${e.layer}`}>{LAYERS.find((l) => l.key === e.layer)?.label}</span>
                <span className="st">{e.title}</span>
                <span className="mono muted small">+{Date.parse(e.at) - t0} ms</span>
              </summary>
              {e.data !== undefined && <pre>{JSON.stringify(e.data, null, 2)}</pre>}
            </details>
          ))}
        </div>
      </div>
    </div>
  );
}

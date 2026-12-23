import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { usePoll } from '../lib/hooks';
import { fmt } from '../lib/format';

/** Columns stored as raw 18-decimal integers (wei-style). */
const WAD_COLS = new Set(['acf_in', 'max_entry_price', 'min_payout', 'exec_usd_price', 'units', 'entry_price', 'entry_usd', 'max_payout', 'open_fee', 'exec_fee_open', 'exit_price', 'exit_usd', 'payout', 'pnl', 'close_fee', 'exec_fee_close', 'usd_price']);

const HELP: Record<string, string> = {
  orders: "Every buy/sell quote the backend signed and what happened to it (PENDING = waiting for the user's wallet → EXECUTED, or EXPIRED if not sent in time). Written by the API; the indexer marks EXECUTED from chain events.",
  trades: 'Positions as recorded on-chain. Written ONLY by the indexer from TradeOpened / TradeClosed events.',
  chain_events: 'Raw decoded contract logs. (tx_hash, log_index) is the idempotency key, so nothing is ever applied twice.',
  price_ticks: 'Prices received from Twelve Data (stored at most every 10s per asset), used for charts.',
  indexer_state: 'The last block the indexer has fully processed. It resumes from here after a restart.',
};

export function Database() {
  const [table, setTable] = useState('orders');
  const tables = usePoll(api.devTables, 2000);
  const data = usePoll(() => api.devTable(table), 2000, [table]);
  const seen = useRef<Map<string, Set<string>>>(new Map());
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [human, setHuman] = useState(true);

  // highlight rows that are new or changed since the last refresh
  useEffect(() => {
    if (!data.data || data.data.name !== table) return;
    const keys = data.data.rows.map((r) => JSON.stringify(r));
    const prev = seen.current.get(table);
    if (prev) {
      const n = new Set(keys.filter((k) => !prev.has(k)));
      if (n.size) {
        setFresh(n);
        setTimeout(() => setFresh(new Set()), 2500);
      }
    }
    seen.current.set(table, new Set(keys));
  }, [data.data, table]);

  const cols = data.data?.name === table ? data.data.columns : [];
  const rows = data.data?.name === table ? data.data.rows : [];

  return (
    <div>
      <div className="seg db-tabs">
        {(tables.data ?? []).map((t) => (
          <button key={t.name} className={t.name === table ? 'active' : ''} onClick={() => setTable(t.name)}>
            {t.name} <span className="muted small">{t.rows}</span>
          </button>
        ))}
      </div>
      <p className="muted small db-help">{HELP[table]}</p>
      <div className="db-tools">
        <span className="mono small muted">SELECT * FROM {table} ORDER BY … DESC LIMIT 50 · refreshes every 2s · new/changed rows flash</span>
        <label className="inline small">
          <input type="checkbox" checked={human} onChange={(e) => setHuman(e.target.checked)} />
          show amounts in human units (raw values are 18-decimal integers: 1000000000000000000000 = 1000)
        </label>
      </div>
      <div className="db-scroll">
        <table className="db">
          <thead><tr>{cols.map((c) => <th key={c.name} title={c.type}>{c.name}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => {
              const k = JSON.stringify(r);
              return (
                <tr key={k} className={fresh.has(k) ? 'fresh' : ''}>
                  {cols.map((c) => {
                    const raw = r[c.name];
                    const v = human && raw != null && WAD_COLS.has(c.name) && /^-?\d+$/.test(raw) ? fmt(raw, 6) : raw;
                    const long = v && v.length > 22;
                    return (
                      <td key={c.name} title={raw ?? 'NULL'} className={v == null ? 'muted' : WAD_COLS.has(c.name) && human ? 'r' : ''}>
                        {v == null ? 'NULL' : long ? v.slice(0, 10) + '…' + v.slice(-8) : v}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="muted">No rows yet.</p>}
      </div>
    </div>
  );
}

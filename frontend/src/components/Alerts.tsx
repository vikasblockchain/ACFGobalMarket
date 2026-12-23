import { useCallback, useEffect, useState } from 'react';
import { assetInfo } from '../lib/assets';
import { ago, num } from '../lib/format';
import { condFor, MAX_ALERTS, NOTE_MAX, type PriceAlert } from '../lib/alertEngine';
import { playSound, SOUNDS, useAlerts } from '../lib/alerts';
import { navigate } from '../lib/router';
import { useNow } from '../lib/hooks';
import { AssetIcon, Icon } from './ui';
import { useToast } from './Toasts';
import { useOutside } from './Wallet';

const BellIcon = ({ size = 16 }: { size?: number }) => <Icon name="bell" size={size} />;

/** Distance from the current price to the alert level, as a signed percentage. */
const away = (target: number, px?: number) => (px ? ((target - px) / px) * 100 : undefined);
const pctTxt = (v?: number) => (v === undefined ? '' : `${v > 0 ? '+' : ''}${v.toFixed(Math.abs(v) < 1 ? 2 : 1)}%`);

/** Header bell: notifications, all alerts, and alert settings. */
export function BellButton() {
  const al = useAlerts();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'notices' | 'alerts' | 'settings'>('notices');
  const close = useCallback(() => setOpen(false), []);
  const ref = useOutside(open, close);
  const active = al.alerts.filter((a) => a.armed || a.repeat).length;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) setTab(al.unread || !al.alerts.length ? 'notices' : 'alerts');
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  // reading the list counts as seeing it
  useEffect(() => {
    if (open && tab === 'notices' && al.unread) {
      const t = setTimeout(al.markAllRead, 1_200);
      return () => clearTimeout(t);
    }
  }, [open, tab, al.unread, al.markAllRead]);

  return (
    <div className="bell" ref={ref}>
      <button className={`icon-btn ${open ? 'on' : ''}`} title="Alerts and notifications" aria-label={`Alerts and notifications${al.unread ? `, ${al.unread} new` : ''}`} aria-expanded={open} onClick={toggle}>
        <BellIcon size={17} />
        {al.unread > 0 && <span className="bell-dot">{al.unread > 9 ? '9+' : al.unread}</span>}
      </button>
      {open && (
        <div className="menu bell-menu">
          <div className="bell-tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'notices'} className={tab === 'notices' ? 'on' : ''} onClick={() => setTab('notices')}>
              Notifications{al.unread > 0 && <span className="nbadge">{al.unread}</span>}
            </button>
            <button role="tab" aria-selected={tab === 'alerts'} className={tab === 'alerts' ? 'on' : ''} onClick={() => setTab('alerts')}>
              My alerts{active > 0 && <span className="nbadge info">{active}</span>}
            </button>
            <button role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')} aria-label="Alert settings" title="Settings">
              <Icon name="sliders" size={14} />
            </button>
          </div>
          {tab === 'notices' && <Notices onGo={close} />}
          {tab === 'alerts' && <AlertList onGo={close} />}
          {tab === 'settings' && <Settings />}
          <p className="bell-foot muted small">Alerts are saved in this browser and checked while ACF Markets is open in a tab.</p>
        </div>
      )}
    </div>
  );
}

function Notices({ onGo }: { onGo(): void }) {
  const al = useAlerts();
  const now = useNow(15_000);
  if (!al.notices.length)
    return <div className="bell-empty"><BellIcon size={22} /><span>No notifications yet.</span><span className="muted small">Set an alert from any market's page or its chart.</span></div>;
  return (
    <>
      <div className="bell-list">
        {al.notices.map((n) => (
          <button key={n.id} className={`notice ${n.kind} ${n.read ? '' : 'new'}`} onClick={() => { onGo(); navigate(`/trade/${n.asset}`); }}>
            <AssetIcon code={n.asset} size={22} />
            <span className="notice-t">
              <b>{n.title}</b>
              <span className="muted small">{n.body}</span>
            </span>
            <span className="muted small notice-at">{ago(new Date(n.at).toISOString(), now)}</span>
          </button>
        ))}
      </div>
      <div className="bell-acts">
        <button className="link-btn" onClick={al.clearNotices}>Clear all</button>
      </div>
    </>
  );
}

export function AlertRow({ a, showAsset = true }: { a: PriceAlert; showAsset?: boolean }) {
  const al = useAlerts();
  const toast = useToast();
  const ai = assetInfo(a.asset);
  const px = al.priceOf(a.asset);
  const on = a.armed || a.repeat;
  return (
    <div className={`alert-row ${on ? '' : 'off'}`}>
      {showAsset && <AssetIcon code={a.asset} size={22} />}
      <span className="alert-t">
        <b>{showAsset && <>{ai.pair} </>}{a.cond === 'above' ? '↑' : '↓'} {num(a.price, ai.dp)}</b>
        <span className="muted small">
          {a.armed ? `waiting for a ${a.cond === 'above' ? 'rise' : 'fall'} · ${pctTxt(away(a.price, px))} from now` : a.repeat ? 'fired, waiting for the price to move back' : `fired ${a.firedAt ? ago(new Date(a.firedAt).toISOString()) : ''}`}
          {a.repeat && ' · repeats'}{a.fired > 0 && ` · ${a.fired}×`}
          {a.note && <> · {a.note}</>}
        </span>
      </span>
      <span className="alert-acts">
        {!on && (
          <button className="link-btn" onClick={() => void al.rearm(a.id).then((e) => e && toast('err', e))} title="Turn this alert on again">Re-arm</button>
        )}
        <button className="icon-btn sm" aria-label="Delete alert" title="Delete alert" onClick={() => al.remove(a.id)}><Icon name="x" size={14} /></button>
      </span>
    </div>
  );
}

function AlertList({ onGo }: { onGo(): void }) {
  const al = useAlerts();
  if (!al.alerts.length)
    return <div className="bell-empty"><BellIcon size={22} /><span>No alerts set.</span><span className="muted small">Open a market and use the bell next to its name, or the bell tool on the chart.</span></div>;
  const sorted = [...al.alerts].sort((x, y) => Number(y.armed || y.repeat) - Number(x.armed || x.repeat) || x.asset.localeCompare(y.asset) || x.price - y.price);
  return (
    <>
      <div className="bell-list">
        {sorted.map((a) => (
          <div key={a.id} className="alert-link" onClick={(e) => { if (!(e.target as Element).closest('button')) { onGo(); navigate(`/trade/${a.asset}`); } }}>
            <AlertRow a={a} />
          </div>
        ))}
      </div>
      <div className="bell-acts">
        <span className="muted small">{al.alerts.length} of {MAX_ALERTS}</span>
        <button className="link-btn danger" onClick={() => confirm(`Delete all ${al.alerts.length} alerts?`) && al.removeAll()}>Delete all</button>
      </div>
    </>
  );
}

function Settings() {
  const al = useAlerts();
  const toast = useToast();
  const set = async (k: 'sound' | 'desktop' | 'liqWarnings', v: boolean) => {
    const err = await al.setSetting(k, v);
    if (err) toast('err', err);
  };
  const blocked = typeof Notification !== 'undefined' && Notification.permission === 'denied';
  return (
    <div className="bell-set">
      <label className="check"><input type="checkbox" checked={al.settings.sound} onChange={(e) => void set('sound', e.target.checked)} /> Play a sound</label>
      <div className={`sound-pick ${al.settings.sound ? '' : 'off'}`} role="radiogroup" aria-label="Alert sound">
        {SOUNDS.map((s) => (
          <div key={s.id} className={`sound-opt ${al.settings.soundKind === s.id ? 'on' : ''}`}>
            <label>
              <input type="radio" name="alert-sound" checked={al.settings.soundKind === s.id} disabled={!al.settings.sound}
                onChange={() => void al.setSetting('soundKind', s.id)} />
              <span><b>{s.label}</b><span className="muted small">{s.hint}</span></span>
            </label>
            <button type="button" className="link-btn" disabled={!al.settings.sound} onClick={() => playSound(s.id)} aria-label={`Play the ${s.label} sound`}>▶ Play</button>
          </div>
        ))}
      </div>
      <label className="check">
        <input type="checkbox" checked={al.settings.desktop} onChange={(e) => void set('desktop', e.target.checked)} /> System notification when this tab is in the background
      </label>
      {blocked && <p className="muted small">Blocked by the browser: allow notifications for this site in its settings.</p>}
      <label className="check">
        <input type="checkbox" checked={al.settings.liqWarnings} onChange={(e) => void set('liqWarnings', e.target.checked)} /> Warn me when a leveraged trade nears its auto-close price
      </label>
      <p className="muted small">The warning comes when a trade has gone 75% of the way from its buy price to its auto-close price, and again if it recovers below 60% and falls back.</p>
    </div>
  );
}

/** "New alert" form. Opened by the market bar, the chart's bell tool, or the alerts list. */
export function AlertForm() {
  const { form } = useAlerts();
  // mounted fresh each time it opens, so it starts from the price it was opened with
  return form ? <AlertFormBody asset={form.asset} start={form.price} /> : null;
}

function AlertFormBody({ asset, start }: { asset: string; start?: number }) {
  const al = useAlerts();
  const toast = useToast();
  const ai = assetInfo(asset);
  const px = al.priceOf(asset);
  const [price, setPrice] = useState(() => {
    const v = start ?? px;
    return v ? String(Number(v.toFixed(ai.dp))) : '';
  });
  const [repeat, setRepeat] = useState(false);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string>();
  const { closeForm } = al;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeForm();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeForm]);

  const target = Number(price);
  const cond = px !== undefined && price ? condFor(target, px) : undefined;
  const mine = al.alerts.filter((a) => a.asset === asset);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    const e = await al.create(asset, target, repeat, note);
    setSaving(false);
    if (e) return setErr(e);
    toast('ok', `Alert set: ${ai.pair} ${cond === 'above' ? 'rises to' : 'falls to'} ${num(target, ai.dp)}`);
    al.closeForm();
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && al.closeForm()}>
      <div className="modal alert-form" role="dialog" aria-modal="true" aria-label={`New alert for ${ai.pair}`}>
        <div className="modal-h">
          <h3><AssetIcon code={asset} size={22} /> Alert on {ai.pair}</h3>
          <button className="icon-btn" aria-label="Close" onClick={al.closeForm}><Icon name="x" /></button>
        </div>
        <form className="modal-b" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="field ro">
            <span className="field-l">Current price</span>
            <span className="field-v mono">{px !== undefined ? num(px, ai.dp) : '—'}</span>
          </div>
          <div className={`field ${err ? 'bad' : ''}`}>
            <span className="field-l">Alert price</span>
            <input autoFocus value={price} inputMode="decimal" aria-label="Alert price in USD"
              onChange={(e) => { setPrice(e.target.value.replace(/[^0-9.]/g, '')); setErr(undefined); }} />
            <span className="field-r">USD</span>
          </div>
          <div className="alert-quick">
            {[-5, -2, -1, 1, 2, 5].map((p) => (
              <button type="button" key={p} disabled={px === undefined} onClick={() => { setPrice(String(Number((px! * (1 + p / 100)).toFixed(ai.dp)))); setErr(undefined); }}>
                {p > 0 ? '+' : ''}{p}%
              </button>
            ))}
          </div>
          <p className={`alert-says ${cond ?? ''}`}>
            {cond
              ? <>Notify me when {ai.pair} <b>{cond === 'above' ? 'rises to' : 'falls to'} {num(target, ai.dp)}</b> ({pctTxt(away(target, px))} from now)</>
              : px === undefined ? 'Waiting for a live price…' : 'Enter a price above or below the current one.'}
          </p>
          {err && <div className="field-err" role="alert"><span>{err}</span></div>}
          <label className="check"><input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} /> Repeat: notify me every time it crosses this level</label>
          <div className="field">
            <span className="field-l">Note</span>
            <input className="note-in" value={note} maxLength={NOTE_MAX} placeholder="optional" onChange={(e) => setNote(e.target.value)} aria-label="Note" />
          </div>
          <button className="btn btn-primary" type="submit" disabled={!cond || saving}>Create alert</button>
          {mine.length > 0 && (
            <div className="alert-mine">
              <span className="muted small">Your alerts on {ai.pair}</span>
              {mine.map((a) => <AlertRow key={a.id} a={a} showAsset={false} />)}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}

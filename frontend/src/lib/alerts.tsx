import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApp } from './app';
import { assetInfo } from './assets';
import { num } from './format';
import { usdNum } from './market';
import { navigate } from './router';
import { useWallet } from './wallet';
import {
  canRearm, condFor, invalidAlert, liqProgress, NOTE_MAX, step, stepLiq, type PriceAlert,
} from './alertEngine';
import { getLiq, loadAll, migrateFromLocalStorage, putLiq, req, tx, validAlerts, validNotices, type Notice } from './alertStore';

export type { Notice };

/*
 * Price alerts, saved in this browser (IndexedDB, see alertStore.ts) and checked against the live
 * prices the app already streams. Nothing goes to the backend or the database. Open tabs share one
 * list; each change is one transaction, and a BroadcastChannel tells the other tabs to reload.
 */

export interface AlertSettings {
  /** Play a sound when an alert fires... */
  sound: boolean;
  /** ...this one. */
  soundKind: SoundKind;
  /** System notification when the tab is in the background (needs the browser's permission). */
  desktop: boolean;
  /** Warn when an open leveraged trade nears its auto-close price. */
  liqWarnings: boolean;
}

/** Settings stay in localStorage: only the user changes them, one click at a time. */
const K_SETTINGS = 'alerts.settings.v1';
const MAX_NOTICES = 50;
const CHECK_MS = 500;
const POP_MS = 20_000;
export type SoundKind = 'normal' | 'loud' | 'long';
export const SOUNDS: { id: SoundKind; label: string; hint: string }[] = [
  { id: 'normal', label: 'Normal', hint: 'a soft two-note chime' },
  { id: 'loud', label: 'Loud', hint: 'a sharp, loud beep' },
  { id: 'long', label: 'Loud & long', hint: 'a loud alarm for about 4 seconds' },
];
const DEFAULTS: AlertSettings = { sound: true, soundKind: 'normal', desktop: false, liqWarnings: true };

function readSettings(): AlertSettings {
  let saved: Partial<AlertSettings> = {};
  try {
    saved = JSON.parse(localStorage.getItem(K_SETTINGS) ?? '{}');
  } catch { /* use the defaults */ }
  const s = { ...DEFAULTS, ...saved };
  if (!SOUNDS.some((x) => x.id === s.soundKind)) s.soundKind = DEFAULTS.soundKind;
  return s;
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const STORAGE_ERR = 'Could not save: this browser is blocking site storage (private mode or storage full).';

/** Tells the other tabs of the app that the alerts changed, and what fired. */
type Msg = { fresh?: Notice[] };
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('acf-alerts') : undefined;

/**
 * Alert sounds, made in the browser (no sound files). Silent if the browser blocks audio, which it
 * does until the user has clicked something on the page.
 */
let audio: AudioContext | undefined;
const TUNES: Record<SoundKind, { wave: OscillatorType; gain: number; notes: number[]; len: number }> = {
  normal: { wave: 'sine', gain: 0.18, notes: [660, 990], len: 0.16 },
  loud: { wave: 'square', gain: 0.32, notes: [1046, 784, 1046], len: 0.14 },
  // a siren-like alarm: 14 alternating beeps, about 4 seconds
  long: { wave: 'square', gain: 0.32, notes: Array.from({ length: 14 }, (_, i) => (i % 2 ? 784 : 1175)), len: 0.28 },
};
export function playSound(kind: SoundKind) {
  try {
    audio ??= new AudioContext();
    const a = audio;
    if (a.state === 'suspended') void a.resume();
    const tune = TUNES[kind] ?? TUNES.normal;
    tune.notes.forEach((f, i) => {
      const o = a.createOscillator();
      const g = a.createGain();
      const t = a.currentTime + i * tune.len;
      o.type = tune.wave;
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(tune.gain, t + 0.015);
      g.gain.setValueAtTime(tune.gain, t + tune.len * 0.7);
      g.gain.exponentialRampToValueAtTime(0.0001, t + tune.len * 0.95);
      o.connect(g).connect(a.destination);
      o.start(t);
      o.stop(t + tune.len);
    });
  } catch { /* no audio */ }
}

const desktopAllowed = () => typeof Notification !== 'undefined' && Notification.permission === 'granted';

export interface FormState { asset: string; price?: number }

interface AlertsApi {
  alerts: PriceAlert[];
  notices: Notice[];
  unread: number;
  settings: AlertSettings;
  setSetting<K extends keyof AlertSettings>(k: K, v: AlertSettings[K]): Promise<string | undefined>;
  /** Current USD price of a market, if there is one. */
  priceOf(asset: string): number | undefined;
  /** Resolves with an error message, or undefined once saved. */
  create(asset: string, price: number, repeat: boolean, note: string): Promise<string | undefined>;
  remove(id: string): void;
  removeAll(asset?: string): void;
  rearm(id: string): Promise<string | undefined>;
  markAllRead(): void;
  clearNotices(): void;
  /** Opens the "new alert" form (from the market bar, the chart or the bell). */
  openForm(asset: string, price?: number): void;
  form?: FormState;
  closeForm(): void;
}

const Ctx = createContext<AlertsApi | null>(null);

export function useAlerts(): AlertsApi {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAlerts outside AlertsProvider');
  return c;
}

export function AlertsProvider({ children }: { children: ReactNode }) {
  const { cfg, m, portfolio } = useApp();
  const w = useWallet();
  const [alerts, setAlerts] = useState<PriceAlert[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [settings, setSettings] = useState(readSettings);
  const [pops, setPops] = useState<Notice[]>([]);
  const [form, setForm] = useState<FormState>();

  /** Re-reads what the screens show (after a change here or in another tab). */
  const reload = useCallback(() => {
    void loadAll().then((d) => {
      setAlerts(d.alerts);
      setNotices(d.notices);
    }).catch(() => { /* storage blocked: lists stay empty */ });
  }, []);

  // first load (moving any alerts saved by the first version), then follow the other tabs
  useEffect(() => {
    void migrateFromLocalStorage().catch(() => {}).finally(reload);
    const onMsg = (e: MessageEvent<Msg>) => {
      reload();
      if (e.data?.fresh?.length && document.visibilityState === 'visible') setPops((p) => [...e.data.fresh!, ...p].slice(0, 4));
    };
    const onStorage = (e: StorageEvent) => e.key === K_SETTINGS && setSettings(readSettings());
    channel?.addEventListener('message', onMsg);
    window.addEventListener('storage', onStorage);
    return () => {
      channel?.removeEventListener('message', onMsg);
      window.removeEventListener('storage', onStorage);
    };
  }, [reload]);

  /** After a write: refresh this tab and tell the others. */
  const changed = useCallback((fresh?: Notice[]) => {
    reload();
    channel?.postMessage({ fresh } satisfies Msg);
  }, [reload]);

  const priceOf = useCallback((asset: string) => {
    const p = m.prices[asset];
    return p ? usdNum(p.usdPrice) : undefined;
  }, [m.prices]);

  /** Pops up, plays the sound and (in the background) shows a system notification. */
  const announce = useCallback((fresh: Notice[], s: AlertSettings) => {
    setPops((p) => [...fresh, ...p].slice(0, 4));
    if (s.sound) playSound(s.soundKind);
    if (s.desktop && desktopAllowed() && document.visibilityState !== 'visible') {
      for (const n of fresh) {
        try {
          const sys = new Notification(n.title, { body: n.body, tag: n.id, icon: '/favicon.svg' });
          sys.onclick = () => { window.focus(); navigate(`/trade/${n.asset}`); sys.close(); };
        } catch { /* some browsers only allow notifications from a service worker */ }
      }
    }
  }, []);

  // ── the check: at most every CHECK_MS, against the newest prices ──
  const latest = useRef({ m, portfolio, settings, wallet: w.address, engine: cfg.contracts.tradingEngine });
  useEffect(() => {
    latest.current = { m, portfolio, settings, wallet: w.address, engine: cfg.contracts.tradingEngine };
  }, [m, portfolio, settings, w.address, cfg.contracts.tradingEngine]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const running = useRef(false);

  const check = useCallback(() => {
    if (running.current) return;
    running.current = true;
    const { m: mk, portfolio: pf, settings: s, wallet, engine } = latest.current;
    const now = Date.now();
    const px = (a: string) => (mk.prices[a] ? usdNum(mk.prices[a].usdPrice) : undefined);
    // one transaction: read, step, write. Another tab's change can never be overwritten by an old copy.
    tx('readwrite', async (st) => {
      const fresh: Notice[] = [];
      let wrote = false;
      for (const a of validAlerts(await req(st.alerts.getAll()))) {
        const p = px(a.asset);
        if (p === undefined) continue;
        const r = step(a, p, now);
        if (r.alert === a) continue;
        st.alerts.put(r.alert);
        wrote = true;
        if (r.fired) {
          const ai = assetInfo(a.asset);
          fresh.push({
            id: newId(), kind: 'price', asset: a.asset, at: now, read: false,
            title: `${ai.pair} ${a.cond === 'above' ? 'rose to' : 'fell to'} ${num(a.price, ai.dp)}`,
            body: `Price now ${num(p, ai.dp)}${a.note ? ` · ${a.note}` : ''}${a.repeat ? ' · repeats' : ''}`,
          });
        }
      }

      // auto-close warnings for this wallet's open leveraged trades
      if (s.liqWarnings && wallet && pf) {
        const prefix = `${engine}:${wallet}:`.toLowerCase();
        const state = await getLiq(st);
        let liqChanged = false;
        const open = new Set<string>();
        for (const pos of pf.positions) {
          if (!pos.liquidationUsd || pos.leverage <= 1) continue;
          const key = prefix + pos.tradeId;
          open.add(key);
          const live = px(pos.asset) ?? (pos.current ? usdNum(pos.current.usdPrice) : undefined);
          const entry = usdNum(pos.entryUsd), liq = usdNum(pos.liquidationUsd);
          const prog = live === undefined ? undefined : liqProgress(entry, liq, live);
          const r = stepLiq(!!state[key], prog);
          if (r.warned !== !!state[key]) {
            liqChanged = true;
            if (r.warned) state[key] = true;
            else delete state[key];
          }
          if (r.fire && live !== undefined) {
            const ai = assetInfo(pos.asset);
            fresh.push({
              id: newId(), kind: 'liq', asset: pos.asset, at: now, read: false,
              title: `Trade #${pos.tradeId} (${ai.pair} ${pos.leverage}x) is close to auto-close`,
              body: `Price ${num(live, ai.dp)} · auto-closes at ${num(liq, ai.dp)} (${Math.round(prog! * 100)}% of the way from your buy at ${num(entry, ai.dp)})`,
            });
          }
        }
        // forget trades of this wallet that are no longer open
        for (const k of Object.keys(state)) if (k.startsWith(prefix) && !open.has(k)) { delete state[k]; liqChanged = true; }
        if (liqChanged) putLiq(st, state);
      }

      if (fresh.length) {
        for (const n of fresh) st.notices.put(n);
        // keep the newest MAX_NOTICES
        const all = validNotices(await req(st.notices.getAll()));
        for (const old of all.slice(MAX_NOTICES)) st.notices.delete(old.id);
        wrote = true;
      }
      return { fresh, wrote };
    }).then(({ fresh, wrote }) => {
      if (wrote) changed(fresh.length ? fresh : undefined);
      if (fresh.length) announce(fresh, s);
    }).catch(() => { /* storage blocked: try again on the next tick */ })
      .finally(() => { running.current = false; });
  }, [changed, announce]);

  const hasWork = alerts.some((a) => a.armed || a.repeat) || (settings.liqWarnings && !!portfolio?.positions.some((p) => p.leverage > 1));
  useEffect(() => {
    if (!hasWork || timer.current) return;
    timer.current = setTimeout(() => { timer.current = undefined; check(); }, CHECK_MS);
  }, [m.prices, portfolio, hasWork, check]);
  useEffect(() => () => {
    clearTimeout(timer.current);
    timer.current = undefined; // or a remount (React dev mode mounts twice) would never schedule again
  }, []);

  // pop-ups close by themselves
  useEffect(() => {
    if (!pops.length) return;
    const t = setTimeout(() => setPops((p) => p.filter((n) => Date.now() - n.at < POP_MS)), 1_000);
    return () => clearTimeout(t);
  }, [pops]);

  /** A user's change: one transaction, then every tab reloads. */
  const write = useCallback(<T,>(fn: Parameters<typeof tx<T>>[1]) => tx('readwrite', fn).then((r) => { changed(); return r; }), [changed]);

  // stable, so components can depend on them while prices tick
  const markAllRead = useCallback(() => {
    void write(async (st) => {
      for (const n of validNotices(await req(st.notices.getAll()))) if (!n.read) st.notices.put({ ...n, read: true });
    }).catch(() => {});
  }, [write]);
  const clearNotices = useCallback(() => void write(async (st) => { st.notices.clear(); }).catch(() => {}), [write]);
  const openForm = useCallback((asset: string, price?: number) => setForm({ asset, price }), []);
  const closeForm = useCallback(() => setForm(undefined), []);

  const api = useMemo<AlertsApi>(() => ({
    alerts, notices, settings, form, priceOf,
    unread: notices.filter((n) => !n.read).length,
    async setSetting(k, v) {
      if (k === 'desktop' && v) {
        if (typeof Notification === 'undefined') return 'This browser does not support system notifications.';
        const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
        if (perm !== 'granted') return 'Notifications are blocked for this site. Allow them in the browser\'s site settings.';
      }
      const next = { ...readSettings(), [k]: v };
      try {
        localStorage.setItem(K_SETTINGS, JSON.stringify(next));
      } catch { /* kept for this visit only */ }
      setSettings(next);
      if ((k === 'sound' && v) || k === 'soundKind') playSound(next.soundKind); // a preview; also unlocks audio for later alerts
      return undefined;
    },
    create(asset, price, repeat, note) {
      const p = priceOf(asset);
      return write(async (st) => {
        const count = await req(st.alerts.count());
        const err = invalidAlert(price, p, count);
        if (err) return err;
        st.alerts.add({
          id: newId(), asset, cond: condFor(price, p!)!, price, repeat, note: note.trim().slice(0, NOTE_MAX) || undefined,
          createdAt: Date.now(), armed: true, fired: 0,
        } satisfies PriceAlert);
        return undefined;
      }).catch(() => STORAGE_ERR);
    },
    remove: (id) => void write(async (st) => { st.alerts.delete(id); }).catch(() => {}),
    removeAll: (asset) => void write(async (st) => {
      if (!asset) return void st.alerts.clear();
      for (const a of validAlerts(await req(st.alerts.getAll()))) if (a.asset === asset) st.alerts.delete(a.id);
    }).catch(() => {}),
    rearm(id) {
      return write(async (st) => {
        const [a] = validAlerts([await req(st.alerts.get(id))]);
        if (!a) return undefined; // deleted meanwhile
        const err = canRearm(a, priceOf(a.asset));
        if (err) return err;
        st.alerts.put({ ...a, armed: true });
        return undefined;
      }).catch(() => STORAGE_ERR);
    },
    markAllRead, clearNotices, openForm, closeForm,
  }), [alerts, notices, settings, form, priceOf, write, markAllRead, clearNotices, openForm, closeForm]);

  return (
    <Ctx.Provider value={api}>
      {children}
      {pops.length > 0 && (
        <div className="alert-pops" role="status" aria-live="polite">
          {pops.map((n) => (
            <div key={n.id} className={`alert-pop ${n.kind}`}>
              <div className="alert-pop-b" onClick={() => { navigate(`/trade/${n.asset}`); setPops((p) => p.filter((x) => x.id !== n.id)); }}>
                <b>{n.title}</b>
                <span>{n.body}</span>
              </div>
              <button className="icon-btn sm" aria-label="Dismiss" onClick={() => setPops((p) => p.filter((x) => x.id !== n.id))}>×</button>
            </div>
          ))}
        </div>
      )}
    </Ctx.Provider>
  );
}

import type { PriceAlert } from './alertEngine';

/*
 * Where alerts are kept: the browser's IndexedDB. Unlike localStorage, its transactions are
 * consistent across tabs: two tabs can never both read the same old list and write it back, so a
 * deleted alert can't come back and an alert can't fire twice. Nothing leaves the browser.
 */

export interface Notice {
  id: string;
  kind: 'price' | 'liq';
  asset: string;
  title: string;
  body: string;
  at: number;
  read: boolean;
}

/** The stores one transaction can use. `liq` holds one record: which trades were already warned. */
export interface Stores { alerts: IDBObjectStore; notices: IDBObjectStore; liq: IDBObjectStore }

const DB_NAME = 'acf-alerts';
const LIQ_KEY = 'warned';

let opening: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('alerts')) db.createObjectStore('alerts', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('notices')) db.createObjectStore('notices', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('liq')) db.createObjectStore('liq');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('alert storage is blocked by another tab'));
  }).catch((e) => {
    opening = undefined; // try again next time
    throw e;
  });
  return opening;
}

export const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

/**
 * Runs `fn` in one transaction over all stores and resolves with its result once the transaction
 * has committed. Inside `fn`, await only requests on these stores (anything else lets it close).
 */
export async function tx<T>(mode: IDBTransactionMode, fn: (s: Stores) => Promise<T>): Promise<T> {
  const db = await open();
  const t = db.transaction(['alerts', 'notices', 'liq'], mode);
  const done = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('alert storage transaction aborted'));
  });
  const out = await fn({ alerts: t.objectStore('alerts'), notices: t.objectStore('notices'), liq: t.objectStore('liq') });
  await done;
  return out;
}

/** Drops anything malformed (an old format, or a hand-edited value). */
export const validAlerts = (raw: unknown[]): PriceAlert[] =>
  raw.filter((a): a is PriceAlert => {
    const x = a as PriceAlert;
    return !!x && typeof x.id === 'string' && typeof x.asset === 'string' && (x.cond === 'above' || x.cond === 'below') &&
      typeof x.price === 'number' && x.price > 0 && typeof x.armed === 'boolean' && typeof x.repeat === 'boolean' && typeof x.fired === 'number';
  }).sort((a, b) => a.createdAt - b.createdAt);

export const validNotices = (raw: unknown[]): Notice[] =>
  raw.filter((n): n is Notice => !!n && typeof (n as Notice).id === 'string' && typeof (n as Notice).title === 'string')
    .sort((a, b) => b.at - a.at);

export const getLiq = async (s: Stores) => ((await req(s.liq.get(LIQ_KEY))) as Record<string, boolean> | undefined) ?? {};
export const putLiq = (s: Stores, v: Record<string, boolean>) => s.liq.put(v, LIQ_KEY);

/** Everything the screens show. */
export const loadAll = () =>
  tx('readonly', async (s) => ({
    alerts: validAlerts(await req(s.alerts.getAll())),
    notices: validNotices(await req(s.notices.getAll())),
  }));

/** One-time move of alerts saved by the first version (localStorage) into IndexedDB. */
export async function migrateFromLocalStorage() {
  const keys = { alerts: 'alerts.v1', notices: 'alerts.notices.v1', liq: 'alerts.liq.v1' };
  const parse = (k: string) => {
    try {
      return JSON.parse(localStorage.getItem(k) ?? 'null');
    } catch {
      return null;
    }
  };
  const a = parse(keys.alerts), n = parse(keys.notices), l = parse(keys.liq);
  if (!a && !n && !l) return;
  await tx('readwrite', async (s) => {
    if (Array.isArray(a)) for (const x of validAlerts(a)) s.alerts.put(x);
    if (Array.isArray(n)) for (const x of validNotices(n)) s.notices.put(x);
    if (l && typeof l === 'object') putLiq(s, { ...(await getLiq(s)), ...l });
  });
  Object.values(keys).forEach((k) => localStorage.removeItem(k));
}

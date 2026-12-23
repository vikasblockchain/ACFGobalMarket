/**
 * Price alerts and auto-close warnings: the pure rules, with no browser or React code, so they can be
 * tested on their own (tests/alerts.test.ts). Alerts live in this browser only and are checked
 * against the live prices the app already receives: no backend, no database.
 */

export type Cond = 'above' | 'below';

export interface PriceAlert {
  id: string;
  asset: string;
  /** 'above': fires when the price rises to `price` or higher; 'below': falls to it or lower. */
  cond: Cond;
  /** Target in USD. */
  price: number;
  /** Re-arm after firing, once the price has moved back (see REARM_GAP). */
  repeat: boolean;
  note?: string;
  createdAt: number;
  /** Waiting to fire. A one-time alert stays off after it fires. */
  armed: boolean;
  /** Times it has fired, and the last time. */
  fired: number;
  firedAt?: number;
}

/** A repeating alert re-arms only after the price moves this far back past the target (0.2%)... */
export const REARM_GAP = 0.002;
/** ...and no sooner than this after it fired, so a price hovering on the line can't spam. */
export const MIN_REPEAT_MS = 60_000;
/** Most alerts one browser keeps. */
export const MAX_ALERTS = 200;
export const NOTE_MAX = 80;

export const hit = (a: Pick<PriceAlert, 'cond' | 'price'>, px: number) => (a.cond === 'above' ? px >= a.price : px <= a.price);

/** The condition a new alert gets: a target above the current price waits for a rise, below for a fall. */
export function condFor(target: number, px: number): Cond | undefined {
  if (!(target > 0) || !(px > 0) || target === px) return undefined;
  return target > px ? 'above' : 'below';
}

/** Why a new alert can't be saved, or undefined when it can. */
export function invalidAlert(target: number, px: number | undefined, count: number): string | undefined {
  if (count >= MAX_ALERTS) return `You have ${MAX_ALERTS} alerts, the most this browser keeps. Delete some first.`;
  if (!Number.isFinite(target) || target <= 0) return 'Enter a price above 0.';
  if (px === undefined) return 'No live price for this market yet.';
  if (target === px) return 'Pick a price above or below the current one.';
  return undefined;
}

/**
 * One price update for one alert. Returns the alert as it should be stored, and whether it fired now.
 * Pure: the caller saves the result and sends the notification.
 */
export function step(a: PriceAlert, px: number, now: number): { alert: PriceAlert; fired: boolean } {
  if (!(px > 0)) return { alert: a, fired: false };
  if (a.armed) {
    if (!hit(a, px)) return { alert: a, fired: false };
    return { alert: { ...a, armed: false, fired: a.fired + 1, firedAt: now }, fired: true };
  }
  if (!a.repeat || (a.firedAt !== undefined && now - a.firedAt < MIN_REPEAT_MS)) return { alert: a, fired: false };
  const back = a.cond === 'above' ? px <= a.price * (1 - REARM_GAP) : px >= a.price * (1 + REARM_GAP);
  return back ? { alert: { ...a, armed: true }, fired: false } : { alert: a, fired: false };
}

/** Turning a stopped alert back on: refused if the price is already past the target (it would fire at once). */
export function canRearm(a: PriceAlert, px: number | undefined): string | undefined {
  if (px === undefined) return 'No live price for this market yet.';
  if (hit(a, px)) return `The price is already ${a.cond === 'above' ? 'at or above' : 'at or below'} this level. Delete it or create a new alert.`;
  return undefined;
}

/* ───────── auto-close (liquidation) warnings for open leveraged trades ───────── */

/** Warn when a trade has gone this share of the way from its buy price to its auto-close price... */
export const LIQ_WARN = 0.75;
/** ...and warn again only after it has recovered to below this share. */
export const LIQ_REARM = 0.6;

/** 0 at the buy price, 1 at the auto-close price (long trades: the price falling). */
export function liqProgress(entry: number, liq: number, px: number): number | undefined {
  if (!(entry > 0) || !(liq > 0) || liq >= entry || !(px > 0)) return undefined;
  return (entry - px) / (entry - liq);
}

/** One price update for one trade's warning state. */
export function stepLiq(warned: boolean, progress: number | undefined): { warned: boolean; fire: boolean } {
  if (progress === undefined) return { warned, fire: false };
  if (!warned && progress >= LIQ_WARN) return { warned: true, fire: true };
  if (warned && progress < LIQ_REARM) return { warned: false, fire: false };
  return { warned, fire: false };
}

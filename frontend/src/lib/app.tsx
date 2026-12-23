import { createContext, useContext } from 'react';
import type { PublicClient } from 'viem';
import type { AppConfig, Order, Portfolio, Stats, Trade } from './api';
import type { Market } from './market';
import type { useTradeActions } from './actions';

export interface AccountState {
  pol: bigint;
  acf: bigint;
  allowance: bigint;
  isAdmin: boolean;
  paused: boolean;
  pub: PublicClient;
  refresh(): void;
}

export type Actions = ReturnType<typeof useTradeActions>;
export type Theme = 'dark' | 'light';

/** Everything the pages share: config, live market, wallet account, polled user data. */
export interface AppState {
  cfg: AppConfig;
  pub: PublicClient;
  m: Market;
  acct?: AccountState;
  portfolio?: Portfolio;
  orders?: Order[];
  trades?: Trade[];
  stats?: Stats;
  actions: Actions;
  slippage: string;
  setSlippage(v: string): void;
  refreshAll(): void;
  devTools: boolean;
  theme: Theme;
  toggleTheme(): void;
  /** Last market opened on the trade screen. */
  lastAsset: string;
}

const Ctx = createContext<AppState | null>(null);
export const AppProvider = Ctx.Provider;

export function useApp(): AppState {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp outside AppProvider');
  return c;
}

export const chainName = (id: number) =>
  id === 137 ? 'Polygon' : id === 80002 ? 'Polygon Amoy' : id === 31337 ? 'Local testnet' : `Chain ${id}`;

export const PENDING = ['PENDING', 'PROCESSING', 'SUBMITTED'];

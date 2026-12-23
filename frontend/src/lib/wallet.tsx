import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createWalletClient, custom, http, numberToHex, type Address, type Chain, type WalletClient } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { RPC_URL } from './env';

/** Anvil's well-known public test mnemonic. Only offered on chain 31337. Never use on a real network. */
const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';
export const DEV_ACCOUNTS = [
  { index: 2, label: 'Trader A' },
  { index: 4, label: 'Trader B' },
  { index: 5, label: 'Trader C' },
  { index: 0, label: 'Admin (deployer)' },
  // #1 is the backend's quote key and #5-#7 the local price signers: not offered as traders.
];

export interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, fn: (...a: unknown[]) => void): void;
  removeListener?(event: string, fn: (...a: unknown[]) => void): void;
}
declare global {
  interface Window {
    ethereum?: Eip1193;
  }
}

/** EIP-6963: each installed wallet extension announces itself with this. */
export interface WalletInfo {
  uuid: string;
  name: string;
  icon: string; // data URI
  rdns: string; // e.g. io.metamask, com.safepal
}
export interface DiscoveredWallet {
  info: WalletInfo;
  provider: Eip1193;
}

/** Collects every wallet extension in the browser via EIP-6963 (MetaMask, SafePal, Rabby, Coinbase, ...). */
function useWalletDiscovery(): DiscoveredWallet[] {
  const [wallets, setWallets] = useState<DiscoveredWallet[]>([]);
  useEffect(() => {
    const onAnnounce = (e: Event) => {
      const d = (e as CustomEvent<DiscoveredWallet>).detail;
      if (!d?.info?.rdns || !d.provider) return;
      setWallets((ws) => (ws.some((w) => w.info.uuid === d.info.uuid) ? ws : [...ws, d]));
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    return () => window.removeEventListener('eip6963:announceProvider', onAnnounce);
  }, []);

  // Older wallets that don't support EIP-6963 only expose window.ethereum.
  const [legacy, setLegacy] = useState<DiscoveredWallet>();
  useEffect(() => {
    const t = setTimeout(() => {
      if (window.ethereum) {
        setLegacy({
          info: { uuid: 'legacy', name: 'Browser wallet', icon: '', rdns: 'legacy.injected' },
          provider: window.ethereum,
        });
      }
    }, 600);
    return () => clearTimeout(t);
  }, []);

  return useMemo(() => {
    if (wallets.length) return wallets;
    return legacy ? [legacy] : [];
  }, [wallets, legacy]);
}

interface WalletCtx {
  address?: Address;
  client?: WalletClient;
  label?: string;
  icon?: string;
  isExternal: boolean;
  wallets: DiscoveredWallet[];
  connect(w: DiscoveredWallet): Promise<void>;
  /** Opens the wallet's account chooser and connects the account picked there. */
  switchAccount(): Promise<void>;
  useDev(index: number): void;
  disconnect(): void;
}

const Ctx = createContext<WalletCtx | null>(null);

interface State {
  address?: Address;
  client?: WalletClient;
  label?: string;
  icon?: string;
  provider?: Eip1193;
  /** The connected extension itself, kept so account switches never depend on the discovery list. */
  wallet?: DiscoveredWallet;
}

async function ensureChain(eth: Eip1193, chain: Chain) {
  const current = Number(await eth.request({ method: 'eth_chainId' }));
  if (current === chain.id) return;
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(chain.id) }] });
  } catch (e) {
    const code = (e as { code?: number; data?: { originalError?: { code?: number } } }).code;
    const orig = (e as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
    if (code !== 4902 && orig !== 4902) throw e;
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: numberToHex(chain.id),
        chainName: chain.name,
        nativeCurrency: chain.nativeCurrency,
        rpcUrls: chain.rpcUrls.default.http,
      }],
    });
  }
}

export function WalletProvider({ chain, children }: { chain: Chain; children: ReactNode }) {
  const wallets = useWalletDiscovery();
  const [state, setState] = useState<State>({});
  const restored = useRef(false);

  const useDev = useCallback(
    (index: number) => {
      const account = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: index });
      const client = createWalletClient({ account, chain, transport: http(RPC_URL) });
      const label = DEV_ACCOUNTS.find((d) => d.index === index)?.label ?? `#${index}`;
      setState({ address: account.address, client, label: `${label} (local)` });
      localStorage.setItem('wallet', `dev:${index}`);
    },
    [chain],
  );

  const attach = useCallback(
    (w: DiscoveredWallet, addr: Address) => {
      const client = createWalletClient({ account: addr, chain, transport: custom(w.provider) });
      setState({ address: addr, client, label: w.info.name, icon: w.info.icon, provider: w.provider, wallet: w });
      localStorage.setItem('wallet', `ext:${w.info.rdns}`);
    },
    [chain],
  );

  /**
   * Always shows the wallet's account chooser. eth_requestAccounts alone silently returns the
   * account connected the first time, and MetaMask never tells the site about accounts that were
   * not connected to it, so the user could not change account.
   */
  const pickAccount = useCallback(async (w: DiscoveredWallet): Promise<Address> => {
    try {
      await w.provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
    } catch (e) {
      const code = (e as { code?: number }).code;
      if (code === 4001) throw e; // the user closed the chooser
      // wallets without wallet_requestPermissions: fall back to the plain request below
    }
    const [addr] = (await w.provider.request({ method: 'eth_requestAccounts' })) as Address[];
    if (!addr) throw new Error(`${w.info.name} returned no account`);
    return addr;
  }, []);

  const connect = useCallback(
    async (w: DiscoveredWallet) => {
      const addr = await pickAccount(w);
      await ensureChain(w.provider, chain);
      attach(w, addr);
    },
    [chain, attach, pickAccount],
  );

  const switchAccount = useCallback(async () => {
    const w = state.wallet;
    if (!w) return;
    const addr = await pickAccount(w);
    await ensureChain(w.provider, chain);
    attach(w, addr);
  }, [state.wallet, pickAccount, chain, attach]);

  const disconnect = useCallback(() => {
    setState({});
    localStorage.removeItem('wallet');
  }, []);

  // restore previous session (silently: eth_accounts never opens a popup)
  useEffect(() => {
    if (restored.current) return;
    const saved = localStorage.getItem('wallet');
    if (!saved) return void (restored.current = true);
    if (saved.startsWith('dev:')) {
      restored.current = true;
      if (chain.id === 31337) useDev(Number(saved.slice(4)));
      return;
    }
    const rdns = saved.slice(4);
    const w = wallets.find((x) => x.info.rdns === rdns);
    if (!w) return; // wait for the extension to announce itself
    restored.current = true;
    void (async () => {
      const [addr] = (await w.provider.request({ method: 'eth_accounts' })) as Address[];
      const id = Number(await w.provider.request({ method: 'eth_chainId' }));
      if (addr && id === chain.id) attach(w, addr);
    })().catch(() => {});
  }, [wallets, chain, useDev, attach]);

  // Follow account / network switches inside the wallet. Events alone are not enough: several
  // wallets don't emit accountsChanged reliably, so the selected account is also re-read on
  // focus and every 2 s (a local call to the extension, no network traffic).
  const current = useRef(state);
  current.current = state;
  useEffect(() => {
    const w = state.wallet;
    if (!w) return;
    let busy = false;
    const sync = async () => {
      if (busy) return;
      busy = true;
      try {
        const [addr] = (await w.provider.request({ method: 'eth_accounts' })) as Address[];
        if (!addr) return disconnect(); // the wallet revoked this site
        const id = Number(await w.provider.request({ method: 'eth_chainId' }));
        if (id !== chain.id) return disconnect(); // wrong network: reconnect switches it back
        if (addr.toLowerCase() !== current.current.address?.toLowerCase()) attach(w, addr);
      } catch {
        /* wallet locked or busy: try again on the next pass */
      } finally {
        busy = false;
      }
    };
    const onAny = () => void sync();
    w.provider.on?.('accountsChanged', onAny);
    w.provider.on?.('chainChanged', onAny);
    window.addEventListener('focus', onAny);
    document.addEventListener('visibilitychange', onAny);
    const timer = setInterval(onAny, 2_000);
    return () => {
      w.provider.removeListener?.('accountsChanged', onAny);
      w.provider.removeListener?.('chainChanged', onAny);
      window.removeEventListener('focus', onAny);
      document.removeEventListener('visibilitychange', onAny);
      clearInterval(timer);
    };
  }, [state.wallet, chain, attach, disconnect]);

  const value = useMemo(
    () => ({ ...state, isExternal: !!state.provider, wallets, connect, switchAccount, useDev, disconnect }),
    [state, wallets, connect, switchAccount, useDev, disconnect],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useWallet outside WalletProvider');
  return c;
}

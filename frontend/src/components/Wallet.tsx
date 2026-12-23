import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { numberToHex, parseUnits } from 'viem';
import { acfAbi } from '../lib/chain';
import { RPC_URL } from '../lib/env';
import { fmt, short } from '../lib/format';
import { DEV_ACCOUNTS, useWallet } from '../lib/wallet';
import { chainName, useApp } from '../lib/app';
import { errMsg, useToast } from './Toasts';
import { AcfCoin, Icon } from './ui';

/* ───────── connect modal ───────── */
const ConnectCtx = createContext<() => void>(() => {});
export const useConnect = () => useContext(ConnectCtx);

export function ConnectProvider({ chainId, children }: { chainId: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  return (
    <ConnectCtx.Provider value={show}>
      {children}
      {open && <ConnectModal chainId={chainId} onClose={() => setOpen(false)} />}
    </ConnectCtx.Provider>
  );
}

function ConnectModal({ chainId, onClose }: { chainId: number; onClose(): void }) {
  const w = useWallet();
  const toast = useToast();
  const [connecting, setConnecting] = useState<string>();
  const isLocal = chainId === 31337;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="connect-title">
        <div className="modal-h">
          <h3 id="connect-title">Connect a wallet</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div className="modal-b">
          <div className="wl-label">Detected in this browser</div>
          {w.wallets.length === 0 && (
            <div className="wl-none">No wallet extension found. Install MetaMask, Rabby, SafePal or another EVM wallet, then reload this page.</div>
          )}
          {w.wallets.map((wl) => (
            <button
              key={wl.info.uuid}
              className="wl-item"
              disabled={!!connecting}
              onClick={async () => {
                setConnecting(wl.info.uuid);
                try {
                  await w.connect(wl);
                  onClose();
                  toast('ok', `Connected ${wl.info.name}`);
                } catch (e) {
                  toast('err', `${wl.info.name}: ${errMsg(e)}`);
                } finally {
                  setConnecting(undefined);
                }
              }}
            >
              {wl.info.icon ? <img src={wl.info.icon} alt="" /> : <span className="wl-ico"><Icon name="wallet" /></span>}
              <span className="wl-name">{wl.info.name}</span>
              <span className="wl-state">{connecting === wl.info.uuid ? 'Check your wallet…' : <Icon name="right" size={14} />}</span>
            </button>
          ))}
          {isLocal && (
            <>
              <div className="wl-label">Local test accounts <span className="tag">anvil</span></div>
              <div className="wl-dev">
                {DEV_ACCOUNTS.map((d) => (
                  <button key={d.index} className="wl-item sm" onClick={() => { w.useDev(d.index); onClose(); toast('ok', `Using ${d.label}`); }}>
                    <span className="wl-ico txt">{d.label[0]}</span>
                    <span className="wl-name">{d.label}</span>
                    <span className="wl-state muted">#{d.index}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        <div className="modal-f">
          <Icon name="shield" size={14} />
          <span>You confirm each buy and sell in your wallet and pay a small network fee in POL (cents on Polygon). Keep a little POL in this wallet.</span>
        </div>
      </div>
    </div>
  );
}

/* ───────── header wallet widget ───────── */
function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open, close]);
  return ref;
}

export { useOutside };

export function WalletButton() {
  const { cfg, acct, pub, refreshAll } = useApp();
  const w = useWallet();
  const toast = useToast();
  const connect = useConnect();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const box = useOutside(open, close);
  const isLocal = cfg.chainId === 31337;
  const isTestnet = cfg.chainId !== 137;

  if (!w.address || !w.client) {
    return (
      <button className="btn btn-primary" onClick={connect}>
        <Icon name="wallet" size={15} /> Connect wallet
      </button>
    );
  }

  const client = w.client;
  const account = client.account ?? w.address;
  const noGas = !!acct && acct.pol < parseUnits('0.01', 18);

  const send = async (label: string, fn: () => Promise<`0x${string}`>) => {
    try {
      toast('info', `${label}: confirm in your wallet…`);
      const hash = await fn();
      await pub.waitForTransactionReceipt({ hash });
      toast('ok', `${label}: done`);
      refreshAll();
    } catch (e) {
      toast('err', `${label} failed: ${errMsg(e)}`);
    }
  };

  const faucetPol = async () => {
    try {
      const res = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'anvil_setBalance', params: [w.address, numberToHex(parseUnits('100', 18))] }),
      });
      const j = await res.json();
      if (j.error) throw new Error(j.error.message);
      toast('ok', '100 test POL added');
      refreshAll();
    } catch (e) {
      toast('err', `Faucet failed: ${errMsg(e)}`);
    }
  };

  const mintAcf = () => send('Mint 10,000 test ACF', () =>
    client.writeContract({ account, chain: client.chain, address: cfg.contracts.acf, abi: acfAbi, functionName: 'mint', args: [w.address!, parseUnits('10000', 18)] }),
  );

  return (
    <div className="wallet" ref={box}>
      <div className="bal-chip" title="Your ACF balance">
        <AcfCoin size={16} />
        <b className="mono">{fmt(acct?.acf, 2)}</b>
        <span>ACF</span>
      </div>
      <button className={`acct-btn ${open ? 'open' : ''}`} onClick={() => setOpen((o) => !o)}>
        {w.icon ? <img src={w.icon} alt="" /> : <span className="avatar" style={{ background: avatarBg(w.address) }} />}
        <span className="mono">{short(w.address)}</span>
        {acct?.isAdmin && <span className="tag brand">ADMIN</span>}
        <Icon name="chevron" size={14} className="caret" />
      </button>
      {open && (
        <div className="menu acct-menu">
          <div className="acct-head">
            <span className="avatar lg" style={{ background: avatarBg(w.address) }} />
            <div>
              <div className="muted small">{w.label} · {chainName(cfg.chainId)}</div>
              <div className="mono acct-addr">{short(w.address)}</div>
            </div>
            <button className="icon-btn" title="Copy address" onClick={() => { void navigator.clipboard.writeText(w.address!); toast('ok', 'Address copied'); }}><Icon name="copy" /></button>
          </div>
          <div className="acct-bals">
            <div><span>ACF balance</span><b className="mono">{fmt(acct?.acf, 4)}</b></div>
            <div><span>POL (gas)</span><b className={`mono ${noGas ? 'down' : ''}`}>{fmt(acct?.pol, 4)}</b></div>
          </div>
          {isTestnet && <div className="menu-h">Test tools</div>}
          {isLocal && w.isExternal && (
            <button className="menu-item" onClick={faucetPol}><Icon name="gas" /><span>Get 100 test POL</span><span /></button>
          )}
          {isTestnet && (
            <button className="menu-item" disabled={noGas} onClick={mintAcf}>
              <Icon name="plus" /><span>Get 10,000 test ACF</span><span className="muted small">{noGas ? 'needs POL' : ''}</span>
            </button>
          )}
          <div className="menu-sep" />
          {w.isExternal && (
            <button className="menu-item" onClick={() => { setOpen(false); w.switchAccount().catch(() => {}); }}><Icon name="wallet" /><span>Switch account</span><span /></button>
          )}
          <button className="menu-item danger" onClick={() => { w.disconnect(); setOpen(false); }}><Icon name="logout" /><span>Disconnect</span><span /></button>
        </div>
      )}
    </div>
  );
}

/** Deterministic gradient avatar from an address. */
export function avatarBg(addr: string) {
  const h1 = parseInt(addr.slice(2, 6), 16) % 360;
  const h2 = (h1 + 40 + (parseInt(addr.slice(6, 8), 16) % 80)) % 360;
  return `linear-gradient(135deg, hsl(${h1} 75% 60%), hsl(${h2} 70% 45%))`;
}

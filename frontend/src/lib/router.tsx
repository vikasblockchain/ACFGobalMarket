import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

/** Tiny history-API router: real URLs (/trade/XAU), back/forward, no dependency. */
const EVT = 'app:navigate';

export function navigate(to: string, opts: { replace?: boolean; keepScroll?: boolean } = {}) {
  const cur = location.pathname + location.search + location.hash;
  if (to !== cur) {
    if (opts.replace) history.replaceState(null, '', to);
    else history.pushState(null, '', to);
    window.dispatchEvent(new Event(EVT));
  }
  if (!opts.keepScroll && !to.includes('#')) window.scrollTo({ top: 0 });
}

export function useLocation() {
  const read = () => ({ path: location.pathname.replace(/\/+$/, '') || '/', search: location.search, hash: location.hash });
  const [loc, setLoc] = useState(read);
  useEffect(() => {
    const on = () => setLoc(read());
    window.addEventListener('popstate', on);
    window.addEventListener(EVT, on);
    return () => {
      window.removeEventListener('popstate', on);
      window.removeEventListener(EVT, on);
    };
  }, []);
  return loc;
}

export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={go} {...rest} />;
}

import { useCallback, useEffect, useState } from 'react';

const KEY = 'favorites';
const EVT = 'app:favorites';
const read = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '["XAU","EUR"]');
  } catch {
    return [];
  }
};

/** Starred markets, kept in localStorage and shared across the page. */
export function useFavorites() {
  const [favs, setFavs] = useState<string[]>(read);
  useEffect(() => {
    const on = () => setFavs(read());
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);
  const toggle = useCallback((code: string) => {
    const cur = read();
    const next = cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code];
    localStorage.setItem(KEY, JSON.stringify(next));
    window.dispatchEvent(new Event(EVT));
  }, []);
  return { favs, toggle, has: (c: string) => favs.includes(c) };
}

import { useEffect, useRef, useState } from 'react';

/** Calls `fn` now and every `ms`; returns latest value, error and a manual refresh. */
export function usePoll<T>(fn: (() => Promise<T>) | null, ms: number, deps: unknown[] = []) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!fnRef.current) {
      setData(undefined);
      return;
    }
    let alive = true;
    const run = () =>
      fnRef.current?.()
        .then((d) => alive && (setData(d), setError(undefined)))
        .catch((e: Error) => alive && setError(e.message));
    run();
    const t = setInterval(run, ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, tick, !!fn, ...deps]);

  return { data, error, refresh: () => setTick((x) => x + 1) };
}

/** Re-render every second (for countdowns / "x s ago"). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

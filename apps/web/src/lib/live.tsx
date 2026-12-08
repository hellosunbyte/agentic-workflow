import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from './api';

/**
 * Live events invalidate mounted resources. Refresh on connection/reconnection and on returning
 * to the app, with a visible-page fallback for events missed while the stream was unavailable.
 */
const LiveContext = createContext(0);

export function LiveProvider({ children }: { children: ReactNode }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const source = typeof EventSource === 'undefined' ? undefined : new EventSource('/api/stream');
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (document.visibilityState !== 'hidden') setTick((t) => t + 1);
    };
    const invalidate = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, 250);
    };
    if (source) {
      // The server does not replay missed events when EventSource reconnects.
      source.onopen = refresh;
      source.onmessage = invalidate;
    }
    const fallback = setInterval(refresh, 10000);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      if (timer) clearTimeout(timer);
      clearInterval(fallback);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
      if (source) {
        source.onopen = null;
        source.onmessage = null;
        source.close();
      }
    };
  }, []);
  return <LiveContext.Provider value={tick}>{children}</LiveContext.Provider>;
}

export interface Resource<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  reload: () => Promise<void>;
}

export function useResource<T>(url: string | null): Resource<T> {
  const tick = useContext(LiveContext);
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(url !== null);
  const latest = useRef(url);
  const requestId = useRef(0);

  useEffect(() => {
    latest.current = url;
    return () => {
      latest.current = null;
    };
  }, [url]);

  const load = useCallback(async () => {
    if (!url || latest.current !== url) return;
    const id = ++requestId.current;
    try {
      const d = await api.get<T>(url);
      if (latest.current === url && id === requestId.current) {
        setData(d);
        setError(undefined);
      }
    } catch (e) {
      if (latest.current === url && id === requestId.current) setError(e as Error);
    } finally {
      if (latest.current === url && id === requestId.current) setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    void load();
  }, [load, tick]);

  return { data, error, loading, reload: load };
}

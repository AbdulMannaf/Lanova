import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribe, type DataTopic } from '../services/events';
import { errorMessage } from '../services/errors';

export interface QueryState<T> {
  data: T | undefined;
  loading: boolean;
  /** True only for the very first load (no data yet). */
  initialLoading: boolean;
  error: string | null;
  refetch: () => void;
}

/**
 * Stale-while-revalidate data hook. Re-runs when `deps` change or when any of
 * `topics` is emitted by a service mutation, keeping all views in sync.
 */
export function useServiceQuery<T>(fn: () => Promise<T>, deps: unknown[], topics: DataTopic[] = []): QueryState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const run = useCallback(() => {
    const id = ++reqId.current;
    setLoading(true);
    fnRef
      .current()
      .then((d) => {
        if (id !== reqId.current) return;
        setData(d);
        setError(null);
      })
      .catch((e) => id === reqId.current && setError(errorMessage(e)))
      .finally(() => id === reqId.current && setLoading(false));
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(run, deps);

  const topicKey = topics.join(',');
  useEffect(() => {
    if (!topicKey) return;
    const set = new Set(topicKey.split(','));
    return subscribe((t) => set.has(t) && run());
  }, [topicKey, run]);

  return { data, loading, initialLoading: loading && data === undefined, error, refetch: run };
}

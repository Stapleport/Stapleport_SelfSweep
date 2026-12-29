import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export function useGatewayRead(caller, functionName, params, { pollMs = 0 } = {}) {
  const key = params ? JSON.stringify(params) : null;
  const request = useMemo(() => caller && key !== null
    ? () => caller(functionName, JSON.parse(key))
    : null, [caller, functionName, key]);
  const [result, setResult] = useState(null);
  const [fetching, setFetching] = useState(null);
  const active = useRef(null);
  const inFlight = useRef(null);
  const version = useRef(0);

  const refetch = useCallback(async () => {
    if (!request || active.current !== request || inFlight.current === request) return;
    const run = ++version.current;
    inFlight.current = request;
    setFetching(() => request);
    try {
      const data = await request();
      if (run !== version.current) return;
      if (inFlight.current === request) setResult({ request, data, error: null });
    } catch (e) {
      if (run !== version.current) return;
      if (inFlight.current === request) setResult({ request, error: String(e?.message || e) });
    } finally {
      if (run === version.current && inFlight.current === request) {
        inFlight.current = null;
        setFetching(null);
      }
    }
  }, [request]);

  useEffect(() => {
    if (!request) return;
    active.current = request;
    refetch();
    const id = pollMs && setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) refetch();
    }, pollMs);
    return () => {
      if (id) clearInterval(id);
      active.current = null;
      version.current++;
      inFlight.current = null;
    };
  }, [refetch, pollMs, request]);

  const current = result?.request === request ? result : null;
  return { data: current?.data, error: current?.error ?? null, isPending: !!request && !current, isFetching: !!request && fetching === request, refetch };
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export function useGatewayRead(caller, functionName, params, { pollMs = 0 } = {}) {
  const key = params ? JSON.stringify(params) : null;
  const request = useMemo(() => caller && key !== null
    ? () => caller(functionName, JSON.parse(key))
    : null, [caller, functionName, key]);
  const [result, setResult] = useState(null);
  const [fetching, setFetching] = useState(null);
  const inFlight = useRef(null);

  const refetch = useCallback(async () => {
    if (!request || inFlight.current === request) return;
    inFlight.current = request;
    setFetching(() => request);
    try {
      const data = await request();
      if (inFlight.current === request) setResult({ request, data, error: null });
    } catch (e) {
      if (inFlight.current === request) setResult({ request, error: String(e?.message || e) });
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        setFetching(null);
      }
    }
  }, [request]);

  useEffect(() => {
    if (!request) return;
    refetch();
    const id = pollMs && setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) refetch();
    }, pollMs);
    return () => {
      if (id) clearInterval(id);
      inFlight.current = null;
    };
  }, [refetch, pollMs, request]);

  const current = result?.request === request ? result : null;
  return { data: current?.data, error: current?.error ?? null, isPending: !!request && !current, isFetching: !!request && fetching === request, refetch };
}

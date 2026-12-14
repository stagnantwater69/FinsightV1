import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cachedApiGet, peekCachedApiData } from "../../lib/serverStateApi";
import { budgetRequest } from "../../lib/screenRequests";
import { getErrorMessage } from "../../lib/errors";
import { useServerStateRefresh } from "../../lib/useServerStateRefresh";
import type { BudgetTarget } from "../../lib/types";

/** The current month's budget for one business, cached and refreshed after any ledger or budget write. */
export function useBudget(businessProfileId: number | null) {
  const request = useMemo(() => (businessProfileId ? budgetRequest(businessProfileId) : null), [businessProfileId]);
  const generation = useRef(0);
  const cached = request ? peekCachedApiData<BudgetTarget>(request.url, { params: request.params }, request.scope)?.data ?? null : null;
  const [state, setState] = useState<{ key: number | null; data: BudgetTarget | null; error: string | null; loading: boolean }>({
    key: businessProfileId,
    data: cached,
    error: null,
    loading: !cached,
  });

  const load = useCallback(
    async (signal?: AbortSignal, force = false) => {
      if (!request) return;
      const id = ++generation.current;
      const key = request.params.businessProfileId;
      setState((s) => ({ key, data: s.key === key ? s.data : null, error: null, loading: true }));
      try {
        const { data } = await cachedApiGet<BudgetTarget>(request.url, { params: request.params, signal }, request.scope, { force });
        if (!signal?.aborted && generation.current === id) setState({ key, data, error: null, loading: false });
      } catch (error) {
        if (!signal?.aborted && generation.current === id) setState((s) => ({ ...s, error: getErrorMessage(error), loading: false }));
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useServerStateRefresh(request ? [{ ...request.scope, resource: request.url, params: request.params }] : [], (signal) => void load(signal, true));

  // Never show one business's budget under another's name.
  const owned = state.key === businessProfileId;
  return {
    data: owned ? state.data : null,
    error: owned ? state.error : null,
    loading: !owned || state.loading,
    reload: () => load(undefined, true),
    /** Puts a fresh response (e.g. from a save) on screen without another read. */
    replace: (data: BudgetTarget) => {
      generation.current++;
      setState({ key: businessProfileId, data, error: null, loading: false });
    },
  };
}

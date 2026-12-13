import { isAxiosError } from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../../lib/errors";
import { peekCachedApiData } from "../../lib/serverStateApi";
import { clearServerStateCache, subscribeToServerState } from "../../lib/serverStateCache";
import { useRevalidateOnReturn } from "../../lib/useRevalidateOnReturn";
import { useServerStateRefresh } from "../../lib/useServerStateRefresh";

export type AdminSnapshotRequest = { signal: AbortSignal; force: boolean };
export type AdminSnapshot<T> = { data: T | null; loading: boolean; error: string | null; reload: () => void };

function cachedSnapshot<T>(resource: string) {
  return peekCachedApiData<T>(resource, {}, { businessProfileId: null });
}

export function useAdminSnapshot<T>(resource: string, load: (request: AdminSnapshotRequest) => Promise<T>, navigationKey?: string): AdminSnapshot<T> {
  const [snapshot, setSnapshot] = useState<Omit<AdminSnapshot<T>, "reload">>(() => {
    const cached = cachedSnapshot<T>(resource);
    return { data: cached?.data ?? null, loading: !cached || cached.stale, error: null };
  });
  const active = useRef<AbortController | null>(null);

  const refresh = useCallback((force = false) => {
    if (active.current && !force) return;
    const cached = cachedSnapshot<T>(resource);
    if (cached && !cached.stale && !force) {
      setSnapshot({ data: cached.data, loading: false, error: null });
      return;
    }
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setSnapshot((previous) => ({ ...previous, loading: true, error: null }));
    void load({ signal: controller.signal, force }).then((data) => {
      if (controller.signal.aborted) return;
      setSnapshot({ data, loading: false, error: null });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      const denied = isAxiosError(error) && (error.response?.status === 401 || error.response?.status === 403);
      if (denied) clearServerStateCache();
      setSnapshot((previous) => ({
        data: denied ? null : previous.data,
        loading: false,
        error: getErrorMessage(error),
      }));
    }).finally(() => {
      if (active.current === controller) active.current = null;
    });
  }, [load, resource]);

  useEffect(() => { refresh(); }, [navigationKey, refresh]);
  useEffect(() => {
    const clear = () => {
      active.current?.abort();
      active.current = null;
    };
    const unsubscribe = subscribeToServerState((event) => {
      if (event.type !== "clear") return;
      clear();
      setSnapshot({ data: null, loading: false, error: null });
    });
    return () => { unsubscribe(); clear(); };
  }, []);
  useRevalidateOnReturn(() => refresh());
  useServerStateRefresh([{ resource, businessProfileId: null }], () => refresh(true));

  return { ...snapshot, reload: () => refresh(true) };
}

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { isServerStateAffected, subscribeToServerState } from "../lib/serverStateCache";
import { useBusinessProfiles } from "./BusinessProfileContext";
import type { Notification } from "../lib/types";

/**
 * The notification centre's single source of truth.
 *
 * Lifted into context rather than fetched per-component because three places
 * read the same list — the topbar bell, the dashboard's alerts panel, and the
 * /notifications page. Fetching separately meant marking one read on the
 * dashboard left the bell's badge stale until a reload, which reads as the
 * app losing track.
 *
 * Scoped to the selected business profile: an alert belongs to a business,
 * and showing another business's alerts under the current one's header would
 * be actively misleading.
 */

interface NotificationContextValue {
  notifications: Notification[];
  allLoaded: number;
  moreAvailable: boolean;
  moreUnread: boolean;
  loadingOlder: boolean;
  olderError: string | null;
  loadOlder: (unreadOnly: boolean) => Promise<void>;
  unreadCount: number;
  loading: boolean;
  error: string | null;
  markRead: (id: number) => Promise<void>;
  markAllRead: () => Promise<void>;
  refresh: () => Promise<void>;
}

const NotificationContext = createContext<NotificationContextValue | undefined>(undefined);

/** How often the bell re-checks the server for alerts raised elsewhere. */
const POLL_MS = 60_000;
const PAGE_SIZE = 50;

interface NotificationRefresh {
  businessProfileId: number;
  signal?: AbortSignal;
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const { selected } = useBusinessProfiles();
  return <BusinessNotifications key={selected?.id} businessProfileId={selected?.id}>{children}</BusinessNotifications>;
}

type Archive = {
  rows: Notification[];
  firstCursor: string | null;
  allCursor: string | null;
  unreadCursor: string | null;
  allLoaded: number;
  hiddenUnread: number;
};
const emptyArchive: Archive = {
  rows: [], firstCursor: null, allCursor: null, unreadCursor: null, allLoaded: 0, hiddenUnread: 0,
};

function unlisted(rows: Notification[], total: number) {
  return Number.isInteger(total) ? Math.max(0, total - rows.filter(item => !item.readStatus).length) : 0;
}

function BusinessNotifications({ children, businessProfileId }: { children: ReactNode; businessProfileId?: number }) {
  const [archive, setArchive] = useState(emptyArchive);
  const { rows: notifications, hiddenUnread } = archive;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const setNotifications = useCallback((apply: (rows: Notification[]) => Notification[]) => {
    setArchive(prev => ({ ...prev, rows: apply(prev.rows) }));
  }, []);
  const setHiddenUnread = useCallback((count: number) => {
    setArchive(prev => ({ ...prev, hiddenUnread: count }));
  }, []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const refreshSequence = useRef(0);
  const refreshCycle = useRef<Promise<void> | null>(null);
  const activeRefreshBusinessId = useRef<number | null>(null);
  const activeRefreshSignal = useRef<AbortSignal | undefined>(undefined);
  const queuedRefresh = useRef<NotificationRefresh | null>(null);
  const notificationActionSequence = useRef(0);
  const rowActionVersions = useRef(new Map<number, number>());

  const runRefresh = useCallback(async (request: NotificationRefresh) => {
    const requestId = refreshSequence.current;
    try {
      const { data, headers } = await api.get<Notification[]>("/notifications", {
        signal: request.signal,
        params: { businessProfileId: request.businessProfileId, pageSize: PAGE_SIZE },
      });
      if (request.signal?.aborted || requestId !== refreshSequence.current) return;
      // The server's total rides on a header; without it the badge counts the rows.
      const total = Number(headers?.["x-unread-count"]);
      const cursor = headers?.["x-next-cursor"] || null;
      setArchive(prev => {
        // Retain pages on a quiet poll. A changed boundary or unread total invalidates the tail.
        if (cursor && cursor === prev.firstCursor &&
            unlisted(data, total) === prev.hiddenUnread + prev.rows.slice(data.length).filter(row => !row.readStatus).length) {
          return { ...prev, rows: [...data, ...prev.rows.slice(data.length)] };
        }
        return { rows: data, firstCursor: cursor, allCursor: cursor, unreadCursor: cursor,
          allLoaded: data.length, hiddenUnread: unlisted(data, total) };
      });
      setOlderError(null);
      setError(null);
    } catch (err) {
      if (request.signal?.aborted || requestId !== refreshSequence.current) return;
      setError(getErrorMessage(err));
    } finally {
      if (!request.signal?.aborted && requestId === refreshSequence.current) setLoading(false);
    }
  }, []);

  /*
   * A poll and several mutation events can arrive together. Keep one request
   * active and collapse the burst into one follow-up, which must start after
   * the older snapshot settles. The sequence prevents that older snapshot
   * from publishing while a follow-up is queued.
   */
  const refresh = useCallback((signal?: AbortSignal, requiresFreshAfterActive = false): Promise<void> => {
    if (!businessProfileId) {
      refreshSequence.current += 1;
      queuedRefresh.current = null;
      setArchive(emptyArchive);
      setError(null);
      setLoading(false);
      return Promise.resolve();
    }

    const request = { businessProfileId, signal };
    if (refreshCycle.current) {
      if (
        requiresFreshAfterActive ||
        activeRefreshBusinessId.current !== businessProfileId ||
        activeRefreshSignal.current?.aborted
      ) {
        refreshSequence.current += 1;
        queuedRefresh.current = request;
      }
      return refreshCycle.current;
    }

    refreshSequence.current += 1;
    const runner = (async () => {
      let next: NotificationRefresh | null = request;
      while (next) {
        queuedRefresh.current = null;
        activeRefreshBusinessId.current = next.businessProfileId;
        activeRefreshSignal.current = next.signal;
        await runRefresh(next);
        next = queuedRefresh.current;
      }
    })();
    const cycle = runner.finally(() => {
      if (refreshCycle.current === cycle) {
        refreshCycle.current = null;
        activeRefreshBusinessId.current = null;
        activeRefreshSignal.current = undefined;
      }
    });
    refreshCycle.current = cycle;
    return cycle;
  }, [businessProfileId, runRefresh]);

  useEffect(() => {
    setLoading(true);
    const controller = new AbortController();
    refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  // Alerts are raised by work the user didn't necessarily start here — a CSV
  // import finishing, a duplicate detected on another device. Polling keeps
  // the badge honest without needing a socket.
  useEffect(() => {
    if (!businessProfileId) return;
    // The poll gets a controller too: clearing the interval stops the NEXT
    // tick, not the request the current one already sent.
    const controller = new AbortController();
    const id = window.setInterval(() => void refresh(controller.signal), POLL_MS);
    return () => {
      window.clearInterval(id);
      controller.abort();
    };
  }, [businessProfileId, refresh]);

  useEffect(() => {
    if (!businessProfileId) return;
    const controller = new AbortController();
    const unsubscribe = subscribeToServerState((event) => {
      if (event.type !== "invalidate") return;
      if (
        event.target.businessProfileId !== undefined &&
        event.target.businessProfileId !== businessProfileId
      ) return;
      if (!isServerStateAffected(
        { resource: "/notifications", businessProfileId, tags: ["notifications"] },
        event.target,
      )) return;
      void refresh(controller.signal, true);
    });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [businessProfileId, refresh]);

  const loadOlder = useCallback(async (unreadOnly: boolean) => {
    const cursor = unreadOnly ? archive.unreadCursor : archive.allCursor;
    if (!businessProfileId || !cursor || loadingOlder) return;
    const version = refreshSequence.current;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const { data, headers } = await api.get<Notification[]>("/notifications", {
        params: { businessProfileId, cursor, unreadOnly, pageSize: PAGE_SIZE },
      });
      if (version !== refreshSequence.current) return;
      const next = headers?.["x-next-cursor"] || null;
      setArchive(prev => {
        if ((unreadOnly ? prev.unreadCursor : prev.allCursor) !== cursor) return prev;
        // All must stay contiguous even if the owner first jumped ahead to older unread alerts.
        const rows = [...(unreadOnly ? prev.rows : prev.rows.slice(0, prev.allLoaded)), ...data];
        return {
          ...prev, rows, unreadCursor: next, hiddenUnread: unlisted(rows, Number(headers?.["x-unread-count"])),
          ...(unreadOnly ? {} : { allCursor: next, allLoaded: rows.length }),
        };
      });
    } catch (err) {
      if (version === refreshSequence.current) setOlderError(getErrorMessage(err));
    } finally {
      setLoadingOlder(false);
    }
  }, [archive, businessProfileId, loadingOlder]);

  const markRead = useCallback(async (id: number) => {
    if (!businessProfileId) return;
    const action = ++notificationActionSequence.current;
    setError(null);
    const previousReadStatus = notifications.find((item) => item.id === id)?.readStatus ?? false;
    rowActionVersions.current.set(id, action);
    refreshSequence.current += 1;
    // Optimistic: the badge drops immediately. Re-fetching first would leave
    // the count visibly lagging the click by a round trip.
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, readStatus: true } : n)));
    try {
      await api.patch(`/notifications/${id}/read`, undefined, {
        serverStateScope: { businessProfileId },
      });
      if (rowActionVersions.current.get(id) !== action) return;
      refreshSequence.current += 1;
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, readStatus: true } : n)));
      rowActionVersions.current.delete(id);
      if (notificationActionSequence.current === action) setError(null);
    } catch (err) {
      if (rowActionVersions.current.get(id) !== action) return;
      refreshSequence.current += 1;
      // Put it back rather than leave the UI claiming something it failed to
      // persist — an alert that silently un-reads itself on the next reload
      // is worse than one that never appeared to be read.
      setNotifications((prev) => prev.map((n) => (
        n.id === id ? { ...n, readStatus: previousReadStatus } : n
      )));
      rowActionVersions.current.delete(id);
      if (notificationActionSequence.current === action) setError(getErrorMessage(err));
    }
  }, [businessProfileId, notifications, setNotifications]);

  const markAllRead = useCallback(async () => {
    if (!businessProfileId) return;
    const action = ++notificationActionSequence.current;
    setError(null);
    const previousReadStatus = new Map(notifications.map((item) => [item.id, item.readStatus]));
    const affectedIds = new Set(previousReadStatus.keys());
    for (const id of affectedIds) rowActionVersions.current.set(id, action);
    refreshSequence.current += 1;
    // read-all clears the alerts the list does not show as well.
    const previousHiddenUnread = hiddenUnread;
    setHiddenUnread(0);
    setNotifications((prev) => prev.map((n) => (
      affectedIds.has(n.id) ? { ...n, readStatus: true } : n
    )));
    try {
      await api.patch("/notifications/read-all", null, {
        params: { businessProfileId },
        serverStateScope: { businessProfileId },
      });
      const ownedIds = new Set([...affectedIds].filter(
        (id) => rowActionVersions.current.get(id) === action,
      ));
      if (ownedIds.size === 0) return;
      refreshSequence.current += 1;
      setNotifications((prev) => prev.map((n) => (
        ownedIds.has(n.id) ? { ...n, readStatus: true } : n
      )));
      for (const id of ownedIds) rowActionVersions.current.delete(id);
      if (notificationActionSequence.current === action) setError(null);
    } catch (err) {
      if (notificationActionSequence.current === action) setHiddenUnread(previousHiddenUnread);
      const ownedIds = new Set([...affectedIds].filter(
        (id) => rowActionVersions.current.get(id) === action,
      ));
      if (ownedIds.size === 0) return;
      refreshSequence.current += 1;
      setNotifications((prev) => prev.map((n) => (
        ownedIds.has(n.id)
          ? { ...n, readStatus: previousReadStatus.get(n.id) ?? n.readStatus }
          : n
      )));
      for (const id of ownedIds) rowActionVersions.current.delete(id);
      if (notificationActionSequence.current === action) setError(getErrorMessage(err));
    }
  }, [businessProfileId, hiddenUnread, notifications, setHiddenUnread, setNotifications]);

  const unreadCount = notifications.reduce((n, item) => (item.readStatus ? n : n + 1), hiddenUnread);

  return (
    <NotificationContext.Provider
      value={{
        notifications, unreadCount, loading, error, markRead, markAllRead, refresh,
        allLoaded: archive.allLoaded, moreAvailable: !!archive.allCursor,
        moreUnread: !!archive.unreadCursor && hiddenUnread > 0, loadOlder, loadingOlder, olderError,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error("useNotifications must be used within a NotificationProvider");
  return ctx;
}

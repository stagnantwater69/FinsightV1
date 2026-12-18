import { useCallback, useEffect, useRef, useState } from "react";
import {
  type TextInstance,
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  RefreshControl,
  SectionList,
  Text,
  View,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, DropdownPill, Screen, T } from "../components/ui";
import { CONTENT_WIDTH } from "../components/ContentScrollView";
import { TAP_FLOOR } from "../components/touchTarget";
import { SubpageCard, SubpageHeader, SubpageIcon } from "../components/SubpageKit";
import { groupByDay, relativeTime } from "../lib/notificationGroups";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { api } from "../lib/api";
import { fetchServerState, peekServerState } from "../lib/serverStateCache";
import {
  describeActionFailure,
  describeLoadFailure,
  toLoadFailure,
  type LoadFailure,
} from "../lib/connectionState";
import { ACTION_LABELS, ALERT_TYPES, alertDestination, presentationFor, type AlertFilter, type AlertItem } from "../lib/notificationPresentation";
import { recordPath } from "../lib/chatLinks";
import { font, radius, space, typeScale } from "../theme/tokens";
import { useTheme } from "../context/ThemeContext";
import type { RecordItem } from "../lib/types";
import type { NotificationsScreenProps } from "../navigation/types";
import { openInTab } from "../navigation/openInTab";

/** GET /notifications returns at most this many rows (NOTIFICATION_LIST_LIMIT on the server). */
const NOTIFICATION_LIST_CAP = 500;

type AlertPage = {
  items: AlertItem[];
  cursor: string | null;
  totalUnread: number | null;
};

function unreadCount(rows: AlertItem[]) {
  return rows.filter((item) => !item.readStatus).length;
}

async function requestAlerts(businessProfileId: number, cursor?: string): Promise<AlertPage> {
  const page: AlertPage = { items: [], cursor: null, totalUnread: null };
  const query = cursor ? { businessProfileId, cursor } : { businessProfileId };
  const rows = await api.get<AlertItem[]>("/notifications", query, undefined, {
    onHeaders(headers) {
      const unread = headers.get("X-Unread-Count");
      if (unread && /^\d+$/.test(unread)) page.totalUnread = Number(unread);
      const next = headers.get("X-Next-Cursor");
      if (next && next !== cursor) page.cursor = next;
    },
  });
  page.items = rows.filter((row) => row.businessProfileId === businessProfileId);
  if (page.items.length !== rows.length) page.totalUnread = null;
  return page;
}

function AlertsEmpty({ title, body, icon, action }: {
  title: string;
  body: string;
  icon: keyof typeof Ionicons.glyphMap;
  action?: { label: string; onPress: () => void };
}) {
  const t = useTheme();
  return (
    <SubpageCard style={{ alignItems: "center", paddingHorizontal: space.xl, paddingVertical: space.xxl, gap: space.lg }}>
      <Ionicons name={icon} size={40} color={t.textMuted} accessibilityElementsHidden importantForAccessibility="no" />
      <T variant="title" accessibilityRole="header" style={{ textAlign: "center", color: t.textPrimary }}>{title}</T>
      <T style={{ textAlign: "center" }}>{body}</T>
      {action ? <Button title={action.label} variant="primary" onPress={action.onPress} style={{ width: "100%", maxWidth: 320, marginTop: space.sm }} /> : null}
    </SubpageCard>
  );
}

function AlertRow({ notification, clock, opening, disabled, onPress }: {
  notification: AlertItem;
  clock: number;
  opening: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const t = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [needsDisclosure, setNeedsDisclosure] = useState(false);
  const fullText = useRef<TextInstance>(null);
  const presentation = presentationFor(notification);
  const time = relativeTime(notification.dateCreated, clock);
  const destination = alertDestination(notification);
  const action = destination ? ACTION_LABELS[destination] : notification.readStatus ? null : "Mark as read";
  const actionLabel = destination
    ? `${notification.message}. ${opening ? "Opening record." : `${action}.`}${notification.readStatus && destination !== "target" ? " Already read." : ""}`
    : notification.readStatus ? `${notification.message}. Already read.` : `${notification.message}. Tap to mark as read.`;

  useEffect(() => {
    setExpanded(false);
    setNeedsDisclosure(false);
  }, [notification.businessProfileId, notification.id, notification.message]);

  const preview = (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.md }}>
      <View style={{ width: 40, height: 40, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
        <Ionicons name={presentation.icon} size={24} color={t.textMuted} accessibilityElementsHidden importantForAccessibility="no" />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: space.xs }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: space.sm }}>
          <T style={{ flexGrow: 1, flexBasis: 130, minWidth: 0, color: t.textPrimary, fontFamily: font.sansSemibold }}>{presentation.title}</T>
          <View style={{ borderRadius: radius.full, paddingHorizontal: space.sm, paddingVertical: space.xs, backgroundColor: notification.readStatus ? t.surfaceMuted : t.brandBorder }}>
            <T variant="caption" style={{ color: notification.readStatus ? t.textMuted : t.brandText }}>{notification.readStatus ? "Read" : "Unread"}</T>
          </View>
        </View>
        <View>
          <T selectable={expanded} numberOfLines={expanded ? undefined : 2} style={{ color: t.textSecondary, fontSize: typeScale.bodySm }}>{notification.message}</T>
          <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            style={{ position: "absolute", top: 0, left: 0, right: 0, height: 0, overflow: "hidden", opacity: 0 }}>
            <Text ref={fullText} accessible={false}
              style={{ position: "absolute", top: 0, left: 0, right: 0, fontFamily: font.sans, fontSize: typeScale.bodySm, lineHeight: 22 }}
              onTextLayout={({ nativeEvent }) => setNeedsDisclosure(nativeEvent.lines.length > 2)}
              onLayout={() => {
                const node = fullText.current as unknown as HTMLElement | null;
                if (typeof node?.getBoundingClientRect !== "function" || typeof globalThis.getComputedStyle !== "function") return;
                const lineHeight = Number.parseFloat(globalThis.getComputedStyle(node).lineHeight);
                if (lineHeight > 0) setNeedsDisclosure(node.getBoundingClientRect().height > lineHeight * 2.1);
              }}>
              {notification.message}
            </Text>
          </View>
        </View>
        <T variant="caption" style={{ marginTop: space.xs }}>{time}</T>
      </View>
    </View>
  );

  return (
    <SubpageCard tone={notification.readStatus ? "default" : "mint"} style={{ paddingBottom: action || needsDisclosure || expanded ? space.xs : space.lg }}>
      {action ? (
        <Pressable accessible={false} importantForAccessibility="no" accessibilityRole="button" onPress={onPress} disabled={disabled}
          style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>
          {preview}
        </Pressable>
      ) : (
        <Pressable disabled accessibilityRole="button" accessibilityLabel={actionLabel} accessibilityHint="Read alert" accessibilityState={{ disabled: true }} style={{ minHeight: TAP_FLOOR }}>
          {preview}
        </Pressable>
      )}
      {action || needsDisclosure || expanded ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.md, marginTop: space.md, borderTopWidth: 1, borderTopColor: notification.readStatus ? t.border : t.brandBorder }}>
          {action ? (
            <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={actionLabel}
              accessibilityHint={notification.readStatus ? "Read alert" : "Unread alert"} accessibilityState={{ disabled, busy: opening }}
              style={({ pressed }) => ({ minWidth: TAP_FLOOR, minHeight: TAP_FLOOR, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: space.xs, opacity: pressed ? 0.65 : 1 })}>
              {opening ? <ActivityIndicator color={t.textPrimary} size="small" /> : null}
              <T style={{ color: t.brandText, fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, flexShrink: 1 }}>{opening ? "Opening record..." : action}</T>
              {!opening ? <Ionicons name="chevron-forward" size={16} color={t.textPrimary} accessibilityElementsHidden importantForAccessibility="no" /> : null}
            </Pressable>
          ) : null}
          {needsDisclosure || expanded ? (
            <Pressable onPress={() => setExpanded((value) => !value)} accessibilityRole="button"
              accessibilityLabel={`${expanded ? "Show less" : "Read full alert"}: ${presentation.title}, ${time}`}
              accessibilityState={{ expanded }} aria-expanded={expanded}
              style={({ pressed }) => ({ minWidth: TAP_FLOOR, minHeight: TAP_FLOOR, maxWidth: "100%", justifyContent: "center", opacity: pressed ? 0.65 : 1 })}>
              <T variant="caption" style={{ color: t.textPrimary, fontFamily: font.sansSemibold, textDecorationLine: "underline" }}>{expanded ? "Show less" : "Read full alert"}</T>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </SubpageCard>
  );
}

function AlertsNotice({ title, body, onRetry, retryLabel, busy = false, assertive = false }: {
  title?: string;
  body: string;
  onRetry?: () => void;
  retryLabel?: string;
  busy?: boolean;
  assertive?: boolean;
}) {
  const t = useTheme();
  return (
    <View style={{ backgroundColor: t.surfaceMuted, padding: space.lg, borderRadius: radius.md, gap: space.md, marginBottom: space.md }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.md }}>
        <Ionicons name="alert-circle-outline" size={22} color={t.textPrimary} accessibilityElementsHidden importantForAccessibility="no" />
        <View accessible accessibilityRole="alert" accessibilityLiveRegion={assertive ? "assertive" : "polite"}
          accessibilityLabel={title ? `${title}. ${body}` : body} style={{ flex: 1, gap: space.xs }}>
          {title ? <T style={{ color: t.textPrimary, fontFamily: font.sansSemibold }}>{title}</T> : null}
          <T style={{ fontSize: typeScale.bodySm }}>{body}</T>
        </View>
      </View>
      {onRetry ? <Button title={retryLabel ?? "Try again"} variant="secondary" loading={busy} onPress={onRetry} /> : null}
    </View>
  );
}

/**
 * Everything FinSight has flagged, and a way to clear it.
 *
 * The Dashboard already shows the five most recent alerts, but read-only —
 * there was no way to see the rest or to mark anything as read on mobile at
 * all, so the list only ever grew. This is the screen web has at
 * /notifications.
 *
 * Read state is updated OPTIMISTICALLY. Marking something read is a trivial,
 * idempotent action the owner has just requested, and making them watch a
 * spinner for it would be worse than the rare case of it failing — which is
 * reported and rolled back below.
 */
export function NotificationsScreen({ navigation }: NotificationsScreenProps) {
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { selected } = useBusinessProfiles();
  const selectedBusinessProfileId = selected?.id ?? null;
  const selectedBusinessProfileIdRef = useRef<number | null>(selectedBusinessProfileId);
  selectedBusinessProfileIdRef.current = selectedBusinessProfileId;
  const requestVersionRef = useRef(0);
  const loadingBusinessProfileIdRef = useRef<number | null>(null);
  const actionSequenceRef = useRef(0);
  const actionTokenByNotificationRef = useRef(new Map<number, number>());
  const openRequestVersionRef = useRef(0);
  const openingRequest = useRef<object | null>(null);
  const readAllRequest = useRef<object | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [loadedBusinessId, setLoadedBusinessId] = useState<number | null>(null);
  const [notifications, setNotifications] = useState<AlertItem[]>([]);
  const [alertType, setAlertType] = useState<AlertFilter>("all");
  const [cursor, setCursor] = useState<string | null>(null);
  const [olderUnread, setOlderUnread] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const moreRequest = useRef<object | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  /** A failed row action — a different reassurance from a failed list load. */
  const [error, setError] = useState<string | null>(null);
  /** A failed fetch, kept as a descriptor. See lib/connectionState.ts. */
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const [openingNotificationId, setOpeningNotificationId] = useState<number | null>(null);

  useEffect(() => {
    requestVersionRef.current += 1;
    actionTokenByNotificationRef.current.clear();
    readAllRequest.current = null;
    openingRequest.current = null;
    setMarkingAll(false);
    loadingBusinessProfileIdRef.current = null;
    setNotifications([]);
    setFilter("all");
    setAlertType("all");
    setCursor(null);
    setOlderUnread(null);
    setMoreFailed(false);
    setLoadingMore(false);
    moreRequest.current = null;
    setLoadedBusinessId(null);
    setLoadedAt(null);
    setLoadFailure(null);
    setError(null);
    openRequestVersionRef.current += 1;
    setOpeningNotificationId(null);
  }, [selectedBusinessProfileId]);

  useEffect(() => () => {
    selectedBusinessProfileIdRef.current = null;
    requestVersionRef.current += 1;
    loadingBusinessProfileIdRef.current = null;
    actionTokenByNotificationRef.current.clear();
    openRequestVersionRef.current += 1;
  }, []);

  const load = useCallback(
    async (isRefresh = false) => {
      if (selectedBusinessProfileId === null) return;
      const requestBusinessProfileId = selectedBusinessProfileId;
      if (loadingBusinessProfileIdRef.current === requestBusinessProfileId) return;
      moreRequest.current = null;
      setLoadingMore(false);
      loadingBusinessProfileIdRef.current = requestBusinessProfileId;
      const requestVersion = ++requestVersionRef.current;
      const query = { businessProfileId: requestBusinessProfileId };
      // Reads still in flight stay read, whichever copy of the list arrives.
      const show = (page: AlertPage, at: number) => {
        const list = page.items;
        setCursor(page.cursor);
        setMoreFailed(false);
        setOlderUnread(page.totalUnread == null ? null : Math.max(0, page.totalUnread - unreadCount(list)));
        const pendingReadIds = actionTokenByNotificationRef.current;
        setNotifications(list.map((notification) => pendingReadIds.has(notification.id)
          ? { ...notification, readStatus: true }
          : notification));
        setLoadedAt(at);
        setLoadedBusinessId(requestBusinessProfileId);
        setLoadFailure(null);
      };
      /*
       * A return visit shows the list it left at once and refreshes behind it.
       * The saved copy is cleared by any notification, recurring-schedule or
       * record change (lib/serverStateCache.ts), so it never shows a read
       * notification as unread. Pulling to refresh always asks the server.
       */
      const cached = isRefresh ? null : peekServerState<AlertPage>("/notifications", query);
      if (isRefresh) {
        setRefreshing(true);
      } else if (cached) {
        show(cached.data, cached.updatedAt);
        setRefreshing(cached.stale);
      } else {
        setLoading(true);
      }
      setError(null);
      setClock(Date.now());
      try {
        const snapshot = await fetchServerState<AlertPage>({
          path: "/notifications",
          query,
          fetcher: () => requestAlerts(requestBusinessProfileId),
          force: isRefresh,
        });
        if (
          requestVersionRef.current !== requestVersion ||
          selectedBusinessProfileIdRef.current !== requestBusinessProfileId
        ) return;
        show(snapshot.data, snapshot.updatedAt);
      } catch (err) {
        if (
          requestVersionRef.current !== requestVersion ||
          selectedBusinessProfileIdRef.current !== requestBusinessProfileId
        ) return;
        setLoadFailure(toLoadFailure(err));
      } finally {
        if (loadingBusinessProfileIdRef.current === requestBusinessProfileId) {
          loadingBusinessProfileIdRef.current = null;
          if (selectedBusinessProfileIdRef.current === requestBusinessProfileId) {
            setLoading(false);
            setRefreshing(false);
          }
        }
      }
    },
    [selectedBusinessProfileId],
  );

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  async function loadMore() {
    const businessId = selectedBusinessProfileIdRef.current;
    if (!businessId || businessId !== loadedBusinessId || !cursor || markingAll || moreRequest.current || loadingBusinessProfileIdRef.current) return;
    const request = {};
    moreRequest.current = request;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const page = await requestAlerts(businessId, cursor);
      if (moreRequest.current !== request || businessId !== selectedBusinessProfileIdRef.current) return;
      const ids = new Set(notifications.map((item) => item.id));
      const extra = page.items.filter((item) => !ids.has(item.id));
      setNotifications((current) => [...current, ...extra]);
      setCursor(page.cursor);
      setOlderUnread((previous) => !page.cursor ? 0 : previous === null ? null : Math.max(0, previous - unreadCount(extra)));
    } catch {
      if (moreRequest.current === request && businessId === selectedBusinessProfileIdRef.current) setMoreFailed(true);
    } finally {
      if (moreRequest.current === request) {
        moreRequest.current = null;
        setLoadingMore(false);
      }
    }
  }

  async function markRead(id: number) {
    if (!selected || loadedBusinessId !== selected.id || actionTokenByNotificationRef.current.has(id)) return;
    requestVersionRef.current += 1;
    const token = ++actionSequenceRef.current;
    const previousReadStatus = notifications.find((notification) => notification.id === id)?.readStatus ?? false;
    actionTokenByNotificationRef.current.set(id, token);
    setError(null);
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, readStatus: true } : n)));
    try {
      await api.patch(
        `/notifications/${id}/read`,
        undefined,
        { cacheScope: { businessProfileId: selected.id } },
      );
      if (
        actionTokenByNotificationRef.current.get(id) === token &&
        selectedBusinessProfileIdRef.current === selected.id
      ) {
        // A refresh begun while this write was pending may have read the old
        // unread row before the server committed it. Its eventual response is
        // older than the successful mutation even if it arrives afterward.
        requestVersionRef.current += 1;
      }
    } catch (err) {
      // Roll back this row only if no newer action or successful load has
      // replaced its state in the meantime.
      if (actionTokenByNotificationRef.current.get(id) === token && selectedBusinessProfileIdRef.current === selected.id) {
        actionTokenByNotificationRef.current.delete(id);
        setNotifications((current) => current.map((notification) =>
          notification.id === id
            ? { ...notification, readStatus: previousReadStatus }
            : notification,
        ));
        setError(describeActionFailure(toLoadFailure(err), "The alert is still unread."));
      }
    } finally {
      if (actionTokenByNotificationRef.current.get(id) === token) {
        actionTokenByNotificationRef.current.delete(id);
      }
    }
  }

  async function markAllRead() {
    if (!selected || loadedBusinessId !== selected.id || readAllRequest.current) return;
    const request = {};
    readAllRequest.current = request;
    moreRequest.current = null;
    setLoadingMore(false);
    setMarkingAll(true);
    requestVersionRef.current += 1;
    const token = ++actionSequenceRef.current;
    const previousReadStatus = new Map(
      notifications.map((notification) => [notification.id, notification.readStatus]),
    );
    for (const notification of notifications) {
      actionTokenByNotificationRef.current.set(notification.id, token);
    }
    const cleared = unreadCount(notifications) + (olderUnread ?? 0);
    setError(null);
    setNotifications((prev) => prev.map((n) => ({ ...n, readStatus: true })));
    try {
      await api.patch("/notifications/read-all", undefined, {
        query: { businessProfileId: selected.id },
        cacheScope: { businessProfileId: selected.id },
      });
      if (selectedBusinessProfileIdRef.current === selected.id && readAllRequest.current === request) {
        setOlderUnread(0);
        requestVersionRef.current += 1;
      } else {
        return;
      }
      /*
       * SAY SO. Marking everything read succeeds by making the button that did
       * it disappear and the eyebrow above it change to "All caught up" — a
       * clear enough confirmation to see, and nothing at all to hear. The
       * control the reader was parked on is simply gone, with no statement
       * that it worked.
       *
       * announceForAccessibility rather than a live region: the thing that
       * changed is the absence of a control, so there is no element left to
       * hang a region on. It is a no-op when no reader is running.
       */
      AccessibilityInfo.announceForAccessibility(
        cleared === 1 ? "1 alert marked as read." : `${cleared} alerts marked as read.`,
      );
    } catch (err) {
      const rollbackIds = new Set<number>();
      for (const id of previousReadStatus.keys()) {
        if (actionTokenByNotificationRef.current.get(id) === token) {
          rollbackIds.add(id);
          actionTokenByNotificationRef.current.delete(id);
        }
      }
      if (rollbackIds.size > 0 && selectedBusinessProfileIdRef.current === selected.id) {
        setNotifications((current) => current.map((notification) =>
          rollbackIds.has(notification.id)
            ? { ...notification, readStatus: previousReadStatus.get(notification.id) ?? notification.readStatus }
            : notification,
        ));
        setError(describeActionFailure(toLoadFailure(err), "Your alerts are still unread."));
      }
    } finally {
      if (readAllRequest.current === request) {
        readAllRequest.current = null;
        setMarkingAll(false);
      }
      for (const id of previousReadStatus.keys()) {
        if (actionTokenByNotificationRef.current.get(id) === token) {
          actionTokenByNotificationRef.current.delete(id);
        }
      }
    }
  }

  async function openNotification(notification: AlertItem) {
    const businessProfileId = selectedBusinessProfileIdRef.current;
    if (businessProfileId === null || notification.businessProfileId !== businessProfileId || openingRequest.current) return;

    if (!notification.readStatus) void markRead(notification.id);
    if (!navigation) return;
    switch (alertDestination(notification)) {
      case "target": return openInTab(navigation, "Insights", "RecoveryTarget");
      case "categories": return openInTab(navigation, "Records", "RecordsList", {
        businessProfileId, type: "expense", categoryStatus: "undetermined",
      });
      case "importReview": return openInTab(navigation, "Records", "ImportReview", {
        businessProfileId, id: notification.importBatchId!, kind: "csv", title: "Review import", summary: null,
      });
      case "importRecords": return openInTab(navigation, "Records", "RecordsList", {
        businessProfileId, importBatchId: notification.importBatchId!,
      });
      case "history": return openInTab(navigation, "Records", "History", { businessProfileId, initialTab: "csv" });
      case "calendar": return openInTab(navigation, "Dashboard", "PaymentCalendar");
      case "dashboard": return openInTab(navigation, "Dashboard", "DashboardHome");
      case "review": return openInTab(navigation, "Insights", "ExpenseBehavior", { section: "alerts" });
      case null: return;
    }
    if (notification.expenseRecordId === null || notification.expenseRecordId === undefined) return;

    const recordId = notification.expenseRecordId;
    const opening = {};
    openingRequest.current = opening;
    const requestVersion = ++openRequestVersionRef.current;
    setOpeningNotificationId(notification.id);
    setError(null);
    try {
      const record = await api.get<RecordItem>(recordPath("expense", recordId));
      if (
        openRequestVersionRef.current !== requestVersion ||
        selectedBusinessProfileIdRef.current !== businessProfileId
      ) return;
      if (record.id !== recordId || record.businessProfileId !== businessProfileId) {
        setError("That alert no longer points to a record in this business.");
        return;
      }
      if (navigation) openInTab(navigation, "Records", "EditRecord", { record });
    } catch {
      if (
        openRequestVersionRef.current === requestVersion &&
        selectedBusinessProfileIdRef.current === businessProfileId
      ) {
        setError("That record couldn't be opened. It may have been deleted.");
      }
    } finally {
      if (openingRequest.current === opening) {
        openingRequest.current = null;
        setOpeningNotificationId(null);
      }
    }
  }

  const currentNotifications = selected && loadedBusinessId === selected.id ? notifications : [];
  const hasLoaded = selected !== null && loadedBusinessId === selected.id;
  const typed = alertType === "all" ? currentNotifications : currentNotifications.filter((row) => presentationFor(row).kind === alertType);
  const unread = unreadCount(currentNotifications) + (markingAll ? 0 : olderUnread ?? 0);
  const capped = !!cursor || (olderUnread === null && currentNotifications.length >= NOTIFICATION_LIST_CAP);
  const atLeast = (count: number, exact = false) => (capped && !exact ? `${count}+` : String(count));
  const unreadLabel = atLeast(unread, olderUnread !== null);
  const visible = filter === "unread" ? typed.filter((item) => !item.readStatus) : typed;
  const canLoadMore = hasLoaded && !!cursor && (filter === "all" || olderUnread !== 0);
  const groups = groupByDay(visible, clock);
  const notice = describeLoadFailure(loadFailure, {
    hasData: currentNotifications.length > 0,
    lastUpdatedAt: loadedAt,
    now: clock,
    subject: "your alerts",
  });
  const initialLoading = loading && currentNotifications.length === 0;

  const header = (
    <SubpageHeader title="Alerts" onBack={() => {
      if (navigation?.canGoBack?.()) navigation.goBack();
      else if (navigation) openInTab(navigation, "More", "MoreHome");
    }} />
  );

  if (!selected) {
    return (
      <Screen>
        {header}
        <View style={{ padding: space.lg }}><AlertsEmpty title="Set up a business first" body="Alerts belong to a business profile." icon="business-outline" /></View>
      </Screen>
    );
  }

  return (
    <Screen>
      {header}
      <SectionList
        style={{ flex: 1, width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center" }}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: Math.max(insets.bottom, space.lg) }}
        sections={initialLoading ? [] : groups.map((group) => ({ title: group.label, data: group.items }))}
        keyExtractor={(notification) => `${notification.businessProfileId}:${notification.id}`}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={5}
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={t.textPrimary} colors={[t.textPrimary]} />}
        ListHeaderComponent={
          <View style={{ paddingTop: space.xs }}>
            <SubpageCard tone="mint" style={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.md, marginBottom: space.md }}>
              <SubpageIcon name="storefront-outline" />
              <View style={{ flex: 1, minWidth: 0, gap: space.xs }}>
                <T style={{ color: t.textPrimary, fontFamily: font.sansSemibold }}>{selected.name}</T>
                <T variant="caption" accessibilityLiveRegion="polite">{hasLoaded ? `${unreadLabel} unread` : loadFailure ? "Alerts unavailable" : "Checking alerts"}</T>
              </View>
            </SubpageCard>
            {hasLoaded ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginBottom: space.sm }}>
                {[
                    { label: `All (${atLeast(typed.length)})`, value: "all" },
                    { label: `Unread (${alertType === "all" ? unreadLabel : atLeast(unreadCount(typed), olderUnread === 0)})`, value: "unread" },
                  ].map(({ label, value }) => {
                    const active = filter === value;
                    return (
                      <Pressable key={value} accessibilityRole="button" accessibilityLabel={`Filter alerts, ${label}`}
                        accessibilityState={{ selected: active }} aria-pressed={active} onPress={() => setFilter(value as "all" | "unread")}
                        style={({ pressed }) => ({ flexGrow: 1, flexBasis: 100, minHeight: TAP_FLOOR, alignItems: "center", justifyContent: "center", paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: active ? t.brandBorder : t.border,
                          backgroundColor: active ? t.brandSurface : t.surface, opacity: pressed ? 0.75 : 1 })}>
                        <T style={{ textAlign: "center", color: active ? t.brandText : t.textPrimary, fontSize: typeScale.bodySm, fontFamily: font.sansSemibold }}>{label}</T>
                      </Pressable>
                    );
                  })}
                <DropdownPill<AlertFilter> key={selected.id} sheetTitle="Alert type" icon="filter-outline"
                  options={ALERT_TYPES} value={alertType} onChange={setAlertType} />
                {alertType === "all" && (unread > 0 || markingAll) ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Mark all read" accessibilityState={{ disabled: markingAll, busy: markingAll }} disabled={markingAll} onPress={() => void markAllRead()}
                    style={({ pressed }) => ({ flexGrow: 1, minHeight: TAP_FLOOR, maxWidth: "100%", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.sm, paddingHorizontal: space.sm, paddingVertical: space.sm, opacity: markingAll ? 0.7 : pressed ? 0.65 : 1 })}>
                    {markingAll ? <ActivityIndicator color={t.brandText} size="small" /> : null}
                    <T style={{ color: t.brandText, fontFamily: font.sansMedium, fontSize: typeScale.bodySm, flexShrink: 1 }}>{markingAll ? "Marking read..." : "Mark all as read"}</T>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {error ? <AlertsNotice body={error} assertive /> : null}
            {notice ? <AlertsNotice title={notice.title} body={notice.body} onRetry={() => void load(true)} retryLabel={notice.retryLabel} busy={refreshing} assertive={notice.kind === "cannot-load"} /> : null}
            {initialLoading ? <ActivityIndicator accessibilityLabel="Loading alerts" color={t.textPrimary} style={{ marginVertical: space.xxl }} /> : null}
          </View>
        }
        ListFooterComponent={canLoadMore ? (
          <View style={{ paddingVertical: space.lg, gap: space.sm }}>
            {moreFailed ? <T accessibilityRole="alert">Older alerts couldn’t load. Please try again.</T> : null}
            <Button variant="secondary" title="Load older alerts" onPress={() => void loadMore()}
              loading={loadingMore} disabled={loadingMore || markingAll || refreshing} />
          </View>
        ) : undefined}
        ListEmptyComponent={loading || loadFailure || !hasLoaded ? undefined : canLoadMore || alertType !== "all" ? (
          <AlertsEmpty title={canLoadMore ? "No matches in loaded alerts" : "No matching alerts"}
            body={canLoadMore ? "Check older alerts or clear your filters." : "Try another type or view all alerts."}
            icon="filter-outline" action={{ label: "Clear filters", onPress: () => { setAlertType("all"); setFilter("all"); } }} />
        ) : currentNotifications.length === 0 ? (
          <AlertsEmpty title="No alerts yet" body="FinSight will flag possible duplicates, unusually large expenses and anything else worth a second look here." icon="notifications-outline" />
        ) : (
          <AlertsEmpty title="All alerts read" body="You can still review the records behind earlier alerts." icon="checkmark-circle-outline"
            action={{ label: "View all alerts", onPress: () => setFilter("all") }} />
        )}
        renderSectionHeader={({ section }) => (
          <T variant="heading" accessibilityRole="header" style={{ color: t.textPrimary, fontFamily: font.sansSemibold, paddingTop: space.lg, paddingBottom: space.sm }}>
            {section.title}
          </T>
        )}
        renderItem={({ item: notification }) => (
          <AlertRow notification={notification} clock={clock} opening={openingNotificationId === notification.id}
            disabled={openingNotificationId !== null || (notification.readStatus && !alertDestination(notification))}
            onPress={() => void openNotification(notification)} />
        )}
        ItemSeparatorComponent={() => <View style={{ height: space.md }} />}
      />
    </Screen>
  );
}

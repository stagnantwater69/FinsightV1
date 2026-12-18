import { Ionicons } from "@expo/vector-icons";
import { useMemo, useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { ContentScrollView } from "../../components/ContentScrollView";
import { formatDateLabel } from "../../components/DateField";
import { useFabClearance } from "../../components/floatingTabBarLayout";
import { NumberedPagination } from "../../components/NumberedPagination";
import { SkeletonList } from "../../components/Skeleton";
import { Button, Card, DropdownPill, ErrorNote, T } from "../../components/ui";
import { useTheme } from "../../context/ThemeContext";
import { businessToday } from "../../lib/businessDate";
import { activitySource, activitySummary, activityTitle, changeLabel, changeValue, type ActivityItem } from "../../lib/activityHistory";
import { useInsight } from "../../lib/useInsight";
import { font, space } from "../../theme/tokens";

const pageSize = 10;
const ranges = [
  { value: 0, label: "Any time" },
  { value: 24, label: "Last 24 hours" },
  { value: 168, label: "Last 7 days" },
  { value: 720, label: "Last 30 days" },
];
type Page = { items: ActivityItem[]; totalCount: number };
const figures = { fontFamily: font.monoMedium, fontVariant: ["tabular-nums" as const] };

function dateFormatter(timeZone = "Asia/Manila") {
  const options = { hour: "numeric", minute: "2-digit" } as const;
  try {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "Asia/Manila" });
  }
}

export function ActivityTimeline({ businessProfileId, timezone, tab, onViewImports }: {
  businessProfileId: number;
  timezone?: string;
  tab: "all" | "records";
  onViewImports: () => void;
}) {
  const [hours, setHours] = useState(0);
  const [page, setPage] = useState(1);
  const bottom = useFabClearance();
  const dates = useMemo(() => dateFormatter(timezone), [timezone]);
  const range = useMemo(() => hours ? { dateFrom: new Date(Date.now() - hours * 3600000).toISOString() } : {}, [hours]);
  const { data, loading, error, load, refreshing } = useInsight<Page>(
    "/activity-history", { businessProfileId, tab, page, pageSize, ...range },
    [businessProfileId, tab, page, hours], { staleTimeMs: 0 },
  );
  const groups = useMemo(() => {
    const byDay = new Map<string, ActivityItem[]>();
    for (const item of data?.items ?? []) {
      const day = businessToday(timezone, new Date(item.createdAt));
      const group = byDay.get(day);
      if (group) group.push(item);
      else byDay.set(day, [item]);
    }
    return Array.from(byDay);
  }, [data, timezone]);
  const today = businessToday(timezone);
  const pages = Math.ceil((data?.totalCount ?? 0) / pageSize);
  return (
    <ContentScrollView key={page} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: bottom + space.xl }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}>
      <DropdownPill options={ranges} value={hours} sheetTitle="Activity time range" icon="calendar-outline"
        onChange={value => { setHours(value); setPage(1); }} />
      {error ? <>
        <ErrorNote>{error}</ErrorNote>
        <Button title="Retry activity" onPress={load} variant="secondary" />
      </> : null}
      {loading ? <SkeletonList count={4} /> : null}
      {data && !data.items.length ? (
        page > 1 ? <Button title="Back to latest activity" onPress={() => setPage(1)} variant="secondary" /> :
          <T variant="heading">{hours ? "No activity in this period" : tab === "all" ? "No activity yet" : "No record changes yet"}</T>
      ) : null}
      {groups.map(([day, items]) => (
        <View key={day} style={{ gap: space.sm }}>
          <T accessibilityRole="header" style={{ fontFamily: font.sansSemibold }}>
            {formatDateLabel(day, today)}
          </T>
          <Card>
            {items.map((item, index) => (
              <ActivityRow key={item.id} item={item} first={index === 0} when={dates.format(new Date(item.createdAt))}
                onViewImports={onViewImports} />
            ))}
          </Card>
        </View>
      ))}
      {pages > 1 && page <= pages ? (
        <NumberedPagination page={page - 1} totalPages={pages} reachablePages={pages} busy={loading || refreshing}
          available hasNext={page < pages} onPage={index => setPage(index + 1)} onNext={() => setPage(page + 1)} />
      ) : null}
      <T variant="caption">Only changes made since activity tracking began appear here.</T>
    </ContentScrollView>
  );
}

function ActivityRow({ item, first, when, onViewImports }: { item: ActivityItem; first: boolean; when: string; onViewImports: () => void }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const title = activityTitle(item);
  const summary = activitySummary(item);
  const source = activitySource(item);
  const details = item.details;
  const canExpand = Boolean(source || details?.vendor || details?.date || details?.category || details?.changes?.length);
  return (
    <View style={{ borderTopWidth: first ? 0 : 1, borderColor: t.border }}>
      <Pressable disabled={!canExpand} accessibilityRole={canExpand ? "button" : "text"}
        accessibilityState={canExpand ? { expanded: open } : undefined}
        accessibilityLabel={[title, item.label, summary, when].filter(Boolean).join(", ")}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => ({ paddingVertical: space.md, flexDirection: "row", gap: space.sm,
          alignItems: "center", opacity: pressed ? 0.7 : 1 })}>
        <View style={{ flex: 1, gap: space.xs }}>
          <T variant="caption">{when}</T>
          <T style={{ fontFamily: font.displayBold }}>{title}</T>
          {item.label && item.label !== title ? <T>{item.label}</T> : null}
          {summary ? <T style={figures}>{summary}</T> : null}
        </View>
        {canExpand ? <Ionicons name={open ? "chevron-up" : "chevron-down"} size={18} color={t.textMuted} /> : null}
      </Pressable>
      {item.entityType === "CSV_IMPORT" ? (
        <Button variant="ghost" title="View imports" onPress={onViewImports} style={{ alignSelf: "flex-start" }} />
      ) : null}
      {open && canExpand ? (
        <View style={{ paddingBottom: space.md, gap: space.xs }}>
          {source ? <T variant="caption">{source}</T> : null}
          {details?.date ? <T>Record date · {details.date}</T> : null}
          {details?.vendor ? <T>Vendor · {details.vendor}</T> : null}
          {details?.category ? <T>Category · {details.category}</T> : null}
          {details?.changes?.map(change => (
            <View key={change.field}>
              <T variant="caption">{changeLabel(change)}</T>
              <T style={change.field === "amount" ? figures : undefined}>
                {`${changeValue(change, "from")} → ${changeValue(change, "to")}`}
              </T>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

import type { ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, T } from "../../../components/ui";
import { useTheme } from "../../../context/ThemeContext";
import { font, radius, space, typeScale } from "../../../theme/tokens";

export interface SummaryNote {
  icon: keyof typeof Ionicons.glyphMap;
  tone: "warning" | "muted";
  text: string;
  accessibilityLabel?: string;
}

/** The file, the ready/skipped split and its notes, shared by Review and Confirm. */
export function ImportSummaryCard({ title, fileName, action, counts, notes = [] }: {
  title?: string;
  fileName: string;
  action?: ReactNode;
  counts?: { ready: number; skipped: number };
  notes?: SummaryNote[];
}) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const stacked = width < 360 || fontScale > 1.2;
  const total = counts ? counts.ready + counts.skipped : 0;
  const stats = counts ? ([
    [counts.ready, "Ready to import", t.brandText, t.brandSolid],
    [counts.skipped, "Will be skipped", t.statusText.warning, t.statusSolid.warning],
  ] as const) : [];
  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.md, padding: space.lg, paddingBottom: counts ? space.md : space.lg }}>
        <Ionicons name="document-text-outline" size={24} color={t.textMuted} accessible={false} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          {title ? <T variant="label" numberOfLines={1}>{title}</T> : null}
          <T variant="label" numberOfLines={2}>{fileName}</T>
        </View>
        {action}
      </View>
      {counts ? (
        <View style={{ paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.md }}>
          <View style={{ flexDirection: stacked ? "column" : "row", gap: stacked ? space.sm : 0 }}>
            {stats.map(([count, label, color], i) => (
              <View
                key={label}
                accessible
                accessibilityLabel={`${label}: ${count.toLocaleString()}`}
                style={{ flex: stacked ? undefined : 1, gap: 2, paddingLeft: !stacked && i > 0 ? space.lg : 0, borderLeftWidth: !stacked && i > 0 ? 1 : 0, borderLeftColor: t.border }}
              >
                <T style={{ fontFamily: font.monoSemibold, fontSize: typeScale.titleLg, color: i === 0 ? t.textPrimary : count > 0 ? color : t.textMuted }}>{count.toLocaleString()}</T>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
                  <View style={{ width: 8, height: 8, borderRadius: radius.full, backgroundColor: stats[i][3] }} />
                  <T variant="caption">{label}</T>
                </View>
              </View>
            ))}
          </View>
          {total > 0 ? (
            <View accessible={false} style={{ flexDirection: "row", height: 6, borderRadius: radius.full, overflow: "hidden", backgroundColor: t.surfaceMuted, gap: counts.ready && counts.skipped ? 2 : 0 }}>
              {counts.ready > 0 ? <View style={{ flex: counts.ready, backgroundColor: t.brandSolid }} /> : null}
              {counts.skipped > 0 ? <View style={{ flex: counts.skipped, backgroundColor: t.statusSolid.warning }} /> : null}
            </View>
          ) : null}
        </View>
      ) : null}
      {notes.length > 0 ? (
        <View style={{ borderTopWidth: 1, borderTopColor: t.border, backgroundColor: t.surfaceMuted, paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm }}>
          {notes.map((note) => (
            <View key={note.text} style={{ flexDirection: "row", alignItems: "flex-start", gap: space.sm }}>
              <Ionicons name={note.icon} size={16} color={note.tone === "warning" ? t.statusText.warning : t.textMuted} style={{ marginTop: 1 }} accessible={false} />
              <T variant="caption" accessibilityLabel={note.accessibilityLabel} style={{ flex: 1, minWidth: 0, color: note.tone === "warning" ? t.statusText.warning : t.textSecondary }}>{note.text}</T>
            </View>
          ))}
        </View>
      ) : null}
    </Card>
  );
}

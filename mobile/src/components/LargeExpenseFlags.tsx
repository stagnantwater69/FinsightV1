import { View } from "react-native";
import { Button, Card, ListCardRow, T } from "./ui";
import { SkeletonBox } from "./Skeleton";
import { useTheme } from "../context/ThemeContext";
import { formatMoney } from "../lib/money";
import { flagReasonText } from "../lib/flagReasons";
import { formatDueDate } from "../lib/recurringAgenda";
import { font, radius, space, typeScale } from "../theme/tokens";
import type { ExpenseCategory, RecordItem } from "../lib/types";

/**
 * The flagged records on this Review page, expenses and sales alike. A row
 * opens that one record (FlagDetailScreen), where it is compared with the
 * record it may copy and decided. Whole re-imported files are decided in bulk
 * by ImportDuplicateCards above this list.
 */
export function LargeExpenseFlags({
  items,
  loading,
  error,
  onRetry,
  profile,
  categories,
  flaggedTotal,
  onOpen,
}: {
  items: RecordItem[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  profile: { expectedMonthlyExpenses: number; largeExpenseThresholdPercent: number };
  categories: readonly ExpenseCategory[];
  /** Records flagged in total, from /records/flagged/count; null when that count failed. */
  flaggedTotal: number | null;
  onOpen: (record: RecordItem) => void;
}) {
  const t = useTheme();
  const total = flaggedTotal;
  const visible = items;
  const categoryName = (r: RecordItem) => r.type === "sales" ? "Sale" : categories.find((c) => c.id === r.categoryId)?.name ?? "Expense";

  if (!loading && !error && total === 0 && items.length === 0) return null;

  // A later Review page can hold only findings.
  if (!loading && !error && visible.length === 0) return null;

  const allDuplicates = visible.length > 0 && visible.every((r) => r.duplicateStatus === "Flagged" && !r.largeExpenseFlag);
  const reason = (r: RecordItem) => {
    const text = flagReasonText(r, profile);
    return text.charAt(0).toUpperCase() + text.slice(1);
  };

  return (
    <View style={{ gap: space.md }}>
      <View style={{ gap: space.xs }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <T accessibilityRole="header" style={{ flex: 1, fontSize: typeScale.body, fontFamily: font.sansSemibold, color: t.textPrimary }}>Flagged records</T>
          {total !== null && total > 0 ? (
            <View style={{ borderRadius: radius.full, paddingHorizontal: space.md, paddingVertical: space.xs, backgroundColor: t.statusSurface.warning }}>
              <T style={{ fontSize: typeScale.caption, fontFamily: font.sansSemibold, color: t.statusText.warning }}>{`${total} to review`}</T>
            </View>
          ) : null}
        </View>
        <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>
          {allDuplicates ? "Check these records for possible duplicates." : "Check these large or repeated records."}
        </T>
      </View>

      {error && items.length === 0 ? (
        <Card>
          <T variant="caption">Flagged records couldn't load.</T>
          <Button title="Try again" accessibilityLabel="Try again, flagged records" variant="ghost" onPress={() => onRetry()} style={{ marginTop: space.sm }} />
        </Card>
      ) : loading ? (
        <Card>
          <View accessible accessibilityLabel="Loading flagged records" style={{ gap: space.sm }}>
            <SkeletonBox height={56} />
            <SkeletonBox height={56} />
          </View>
        </Card>
      ) : (
        <>
          <View style={{ gap: space.sm }}>
            {visible.map((r) => {
              const duplicate = r.duplicateStatus === "Flagged";
              return (
                <ListCardRow
                  key={r.id}
                  icon={duplicate ? "copy-outline" : "flag-outline"}
                  title={r.description.split(";")[0].trim() || r.description}
                  // The why first, in amber; what and when after it, quietly.
                  subtitle={<><T variant="caption" style={{ fontFamily: font.sansMedium, color: t.statusText.warning }}>{reason(r)}</T>{` · ${categoryName(r)} · ${formatDueDate(r.date) || r.date.slice(0, 10)}`}</>}
                  amount={formatMoney(r.amount)}
                  accessibilityLabel={`${r.description}, ${formatMoney(r.amount)}, ${categoryName(r)}, ${r.date.slice(0, 10)}, ${flagReasonText(r, profile)}. Check this record.`}
                  onPress={() => onOpen(r)}
                />
              );
            })}
          </View>
        </>
      )}
    </View>
  );
}

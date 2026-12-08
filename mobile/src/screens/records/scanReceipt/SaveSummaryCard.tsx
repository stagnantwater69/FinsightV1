import { View } from "react-native";
import { Card, Money, T } from "../../../components/ui";
import { useTheme } from "../../../context/ThemeContext";
import * as haptics from "../../../lib/haptics";
import type { ReconciliationPlan } from "../../../lib/receiptConfirm";
import type { ExpenseCategory } from "../../../lib/types";
import { font, radius, space, typeScale } from "../../../theme/tokens";
import { CategoryChips } from "./CategoryChips";
import { GapOption } from "./GapOption";

/** The records an itemised receipt will become, and how any gap to the total is settled. */
export function SaveSummaryCard({
  gap,
  itemGroups,
  itemsTotal,
  categories,
  proposed = [],
  everyItemHasCategory,
  planResolved,
  canFileGapOnItsOwn,
  plan,
  onPlan,
  gapCategoryId,
  onGapCategory,
  stackedFigures,
}: {
  /** Total minus items, in centavos. */
  gap: number;
  itemGroups: [number | null, { total: number; count: number }][];
  itemsTotal: number;
  categories: ExpenseCategory[];
  /** New categories FinSight proposes, labelled until saving creates them. */
  proposed?: { id: number; name: string }[];
  everyItemHasCategory: boolean;
  planResolved: boolean;
  canFileGapOnItsOwn: boolean;
  plan: ReconciliationPlan;
  onPlan: (plan: ReconciliationPlan) => void;
  gapCategoryId: number | null;
  onGapCategory: (id: number | null) => void;
  stackedFigures: boolean;
}) {
  const proposedLabel = (id: number) => { const p = proposed.find((c) => c.id === id); return p ? `${p.name} (new)` : "Category"; };
  const { brand, border, ink, statusText, statusSurface } = useTheme();
  return (
    <Card emphasis>
      <View>
        <View
          style={{
            flexDirection: stackedFigures ? "column" : "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: space.sm,
            marginBottom: space.sm,
          }}
        >
          <View style={{ flex: 1 }}>
            <T variant="heading" accessibilityRole="header" style={{ color: brand[900] }}>
              What gets saved
            </T>
          </View>
          {/*
            Whether the receipt balances, stated as a badge rather
            than left for the owner to work out by comparing two
            numbers in different places. Colour is never the only
            signal — the badge carries a glyph and words.
          */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: space.sm,
              paddingVertical: 3,
              borderRadius: radius.full,
              // The wash under the balance badge, paired with the
              // `statusText` step written on it. Both halves have
              // to come from the same family or the pair stops
              // clearing contrast the moment the page goes dark —
              // these were Light's literal surfaces, which left a
              // near-white pill behind light green text in Dark.
              backgroundColor: gap === 0 ? statusSurface.good : statusSurface.warning,
            }}
          >
            <T
              style={{
                fontSize: typeScale.micro,
                color: gap === 0 ? statusText.good : statusText.warning,
              }}
            >
              {gap === 0
                ? "✓ Balances"
                : `⚠ ${gap > 0 ? "Short" : "Over"} PHP ${(Math.abs(gap) / 100).toFixed(2)}`}
            </T>
          </View>
        </View>
        {itemGroups.map(([catId, g]) => (
          <View
            key={String(catId)}
            style={{ flexDirection: stackedFigures ? "column" : "row", justifyContent: "space-between", gap: space.sm, marginTop: space.sm }}
          >
            <T style={{ flex: 1, fontSize: typeScale.label, color: catId == null ? statusText.warning : ink[700] }}>
              {catId == null
                ? "Not categorised yet"
                : (categories.find((c) => c.id === catId)?.name ?? proposedLabel(catId))}
              <T variant="caption"> ({g.count} item{g.count === 1 ? "" : "s"})</T>
            </T>
            <Money value={g.total} size={13} decimals />
          </View>
        ))}
        {/* The three figures behind the badge, side by side, so the gap is read rather than worked out. */}
        {gap !== 0 ? (
          <View style={{ marginTop: space.md, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: border, gap: space.xs }}>
            {([
              ["Receipt total", itemsTotal + gap / 100],
              ["Items total", itemsTotal],
            ] as const).map(([label, value]) => (
              <View key={label} style={{ flexDirection: stackedFigures ? "column" : "row", justifyContent: "space-between", gap: stackedFigures ? 0 : space.sm }}>
                <T style={{ fontSize: typeScale.label, color: ink[700] }}>{label}</T>
                <Money value={value} size={13} decimals />
              </View>
            ))}
            <View style={{ flexDirection: stackedFigures ? "column" : "row", justifyContent: "space-between", gap: stackedFigures ? 0 : space.sm }}>
              <T style={{ fontSize: typeScale.label, color: statusText.warning, fontFamily: font.sansSemibold }}>{gap > 0 ? "Missing from items" : "Extra in items"}</T>
              <Money value={Math.abs(gap) / 100} size={13} decimals color={statusText.warning} />
            </View>
          </View>
        ) : null}
        <T
          variant="caption"
          style={{ marginTop: space.sm, color: everyItemHasCategory && planResolved ? statusText.good : statusText.warning }}
        >
          {!everyItemHasCategory
            ? "⚠ Every item needs a category before this can be saved."
            : gap === 0
              ? `✓ ${itemGroups.length} record${itemGroups.length === 1 ? "" : "s"} will be saved, adding up to the receipt total.`
              : plan === "shrink"
                ? `✓ The receipt will be saved as PHP ${itemsTotal.toFixed(2)} — the items' own total.`
                : planResolved
                  ? "✓ Ready to save."
                  : gap > 0
                    ? `⚠ The items come to PHP ${itemsTotal.toFixed(2)}, which is PHP ${(gap / 100).toFixed(2)} less than the total above.`
                    : `⚠ The items come to PHP ${itemsTotal.toFixed(2)}, which is PHP ${(-gap / 100).toFixed(2)} more than the total above.`}
        </T>
      </View>

      {/*
        Accounting for the difference.

        A gap is normal rather than a mistake: a VAT-exclusive
        register adds tax on top of the printed lines, a discount
        takes money off, and OCR sometimes just misses a line. So the
        screen asks what the difference IS instead of blocking until
        the arithmetic works — which, on a VAT-exclusive receipt, it
        never would. The total never changes on its own; only the
        last option touches it, and only to figures read off the
        receipt.
      */}
      {everyItemHasCategory && gap !== 0 ? (
        <View style={{ marginTop: space.md }}>
          <T variant="label" style={{ color: ink[700], marginBottom: 4 }}>
            {gap > 0
              ? `What is the missing PHP ${(gap / 100).toFixed(2)}?`
              : `What is the extra PHP ${(-gap / 100).toFixed(2)}?`}
          </T>
          <T variant="caption" style={{ marginBottom: space.xs }}>
            {gap > 0
              ? "Receipts often add tax or a service charge on top of the item prices, and sometimes a line just doesn't scan."
              : "A discount or a voided line usually explains this."}
          </T>

          <GapOption
            selected={plan === "proportional"}
            onPress={() => {
              haptics.tapped();
              onPlan("proportional");
            }}
            title={gap > 0 ? "Tax or a service charge" : "A discount on the whole receipt"}
            detail="Split across the categories above, in proportion to what each came to. Keeps every category's spending accurate."
          />
          {canFileGapOnItsOwn ? (
            <GapOption
              selected={plan === "category"}
              onPress={() => {
                haptics.tapped();
                onPlan("category");
              }}
              title="A separate charge to track on its own"
              detail="Saved as its own expense record under one category."
            >
              {plan === "category" ? (
                <View style={{ marginTop: space.sm }}>
                  <CategoryChips
                    categories={categories}
                    value={gapCategoryId}
                    onChange={onGapCategory}
                    label="the remaining amount"
                  />
                </View>
              ) : null}
            </GapOption>
          ) : null}
          <GapOption
            selected={plan === "shrink"}
            onPress={() => {
              haptics.tapped();
              onPlan("shrink");
            }}
            title="FinSight misread the receipt total"
            detail={`Save PHP ${itemsTotal.toFixed(2)} — the items' own total — instead of the amount above.`}
          />
        </View>
      ) : null}
    </Card>
  );
}

import { View } from "react-native";
import { T } from "../../../components/ui";
import { ResultDetails } from "../../../components/ResultDetails";
import type { ReceiptScanResult } from "./types";
import { useTheme } from "../../../context/ThemeContext";
import { formatMoney } from "../../../lib/money";
import { space } from "../../../theme/tokens";

/** Receipt facts read off the paper that are not form fields, shown only when any were found. Sits at the foot of the receipt-totals card. */
export function PrintedDetails({ details }: { details: ReceiptScanResult["receiptDetails"] }) {
  const { border } = useTheme();
  if (!details || !Object.values(details).some((value) => value !== null)) return null;
  return (
    <View style={{ marginTop: space.sm, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: border }}>
    <ResultDetails label="as printed on the receipt" title="As printed on the receipt">
      {([
        ["Currency", details.currency],
        ["Time", details.transactionTime],
        ["Subtotal", details.subtotal],
        ["Tax", details.tax],
        ["Tip", details.tip],
        ["Discount", details.discount],
        ["Payment", details.paymentMethod],
        ["Receipt number", details.receiptNumber],
      ] as const).filter(([, value]) => value !== null).map(([label, value]) => (
        <T key={label} variant="caption">{label}: {typeof value === "number" ? formatMoney(value) : value}</T>
      ))}
    </ResultDetails>
    </View>
  );
}

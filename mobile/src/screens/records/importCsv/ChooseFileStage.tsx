import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { CONTENT_WIDTH, ContentScrollView } from "../../../components/ContentScrollView";
import { Button, ErrorNote, T } from "../../../components/ui";
import { ResultDetails } from "../../../components/ResultDetails";
import { TAP_FLOOR } from "../../../components/touchTarget";
import { useTheme } from "../../../context/ThemeContext";
import { radius, space } from "../../../theme/tokens";
import { ImportSteps } from "./ImportSteps";

const REQUIREMENTS = [
  "Column names in the first row",
  "Date, description and amount",
  "One record per row, in pesos",
] as const;

export function ChooseFileStage({ businessName, bottomPadding, busy, error, onChoose }: {
  businessName: string;
  bottomPadding: number;
  busy: boolean;
  error: string | null;
  onChoose: () => void;
}) {
  const t = useTheme();
  return (
    <>
      <ContentScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg }}>
        <T variant="caption">{businessName}</T>
        <ImportSteps current={0} />
        <View style={{ gap: space.sm }}>
          <T variant="title" accessibilityRole="header">Import a CSV</T>
          <T>Sales, expenses or both.</T>
        </View>
        <Pressable onPress={onChoose} disabled={busy} accessibilityRole="button" accessibilityLabel="Choose a CSV file from your phone or cloud storage" accessibilityState={{ disabled: busy }} style={{ minHeight: TAP_FLOOR, alignItems: "center", gap: space.sm, paddingVertical: space.xxl, paddingHorizontal: space.lg, borderWidth: 1, borderStyle: "dashed", borderColor: t.borderStrong, borderRadius: radius.lg, backgroundColor: t.brandSurface }}>
          <Ionicons name="document-text-outline" size={42} color={t.textMuted} accessible={false} />
          <T variant="heading">Choose a CSV file</T>
          <T variant="caption">Up to 5 MB</T>
        </Pressable>
        <View style={{ gap: space.sm }}>
          <T variant="heading" accessibilityRole="header">Your file needs</T>
          {REQUIREMENTS.map((item) => (
            <View key={item} style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <Ionicons name="checkmark" size={18} color={t.textMuted} accessible={false} />
              <T style={{ flex: 1, minWidth: 0 }}>{item}</T>
            </View>
          ))}
        </View>
        <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.sm }}>
          <ResultDetails label="CSV example" title="See an example">
            <T variant="caption" selectable>{"date,description,amount,category,vendor\n2026-09-01,Coffee beans,450,Inventory,Local supplier"}</T>
            <T variant="caption">Category and vendor are optional. Mixed file? Add a type column: sale or expense.</T>
          </ResultDetails>
        </View>
      </ContentScrollView>
      <View style={{ width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center", borderTopWidth: 1, borderTopColor: t.border, backgroundColor: t.surface, padding: space.md, paddingBottom: bottomPadding, gap: space.sm }}>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <Button title="Choose a CSV file" variant="primary" onPress={onChoose} loading={busy} />
        <T variant="caption" style={{ textAlign: "center" }}>Nothing is added until you confirm.</T>
      </View>
    </>
  );
}

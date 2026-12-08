import { View } from "react-native";
import { CONTENT_WIDTH, ContentScrollView } from "../../../components/ContentScrollView";
import { Button, Callout, T } from "../../../components/ui";
import { useTheme } from "../../../context/ThemeContext";
import { space } from "../../../theme/tokens";
import { ImportSteps } from "./ImportSteps";
import { ImportSummaryCard, type SummaryNote } from "./ImportSummaryCard";

export function ConfirmImportStage({ businessName, title, fileName, ready, skipped, excluded, duplicates, newCategories, bottomPadding, busy, alreadyImported, onImport, onBack }: {
  businessName: string;
  title: string;
  fileName: string;
  ready: number;
  skipped: number;
  excluded: number;
  duplicates: number;
  newCategories: string[];
  bottomPadding: number;
  busy: boolean;
  /** The repeat-file warning, when this exact file was imported before. */
  alreadyImported?: string | null;
  onImport: () => void;
  onBack: () => void;
}) {
  const t = useTheme();
  const notes: SummaryNote[] = [
    ...(excluded > 0 ? [{ icon: "remove-circle-outline", tone: "muted", text: `Includes ${excluded.toLocaleString()} you left out.`, accessibilityLabel: `Left out by you: ${excluded.toLocaleString()}, included in will be skipped` } as const] : []),
    ...(duplicates > 0 ? [{ icon: "copy-outline", tone: "warning", text: `${duplicates.toLocaleString()} possible duplicate${duplicates === 1 ? "" : "s"} · Imported and flagged` } as const] : []),
    ...(newCategories.length > 0 ? [{ icon: "pricetag-outline", tone: "muted", text: `New categories: ${newCategories.join(", ")}` } as const] : []),
  ];
  return (
    <>
      <ContentScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg }}>
        <ImportSteps current={2} />
        <View style={{ gap: space.xs }}>
          <T variant="title" accessibilityRole="header">Import these records?</T>
          <T variant="caption">Adding to {businessName}</T>
        </View>
        {alreadyImported ? <Callout tone="warn">{alreadyImported}</Callout> : null}
        <ImportSummaryCard title={title} fileName={fileName} counts={{ ready, skipped }} notes={notes} />
      </ContentScrollView>
      <View style={{ width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center", borderTopWidth: 1, borderTopColor: t.border, backgroundColor: t.surface, padding: space.md, paddingBottom: bottomPadding, gap: space.sm }}>
        <Button title={`Import ${ready.toLocaleString()} record${ready === 1 ? "" : "s"}${alreadyImported ? " anyway" : ""}`} variant="primary" onPress={onImport} loading={busy} disabled={ready === 0} />
        <Button title="Back to review" variant="secondary" onPress={onBack} disabled={busy} />
      </View>
    </>
  );
}

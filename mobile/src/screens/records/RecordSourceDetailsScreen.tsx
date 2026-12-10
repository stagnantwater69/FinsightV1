import { useCallback, useRef, useState } from "react";
import { Image, Linking, type ScrollViewInstance, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { ContentScrollView } from "../../components/ContentScrollView";
import { Button, Card, ErrorNote, Money, Screen, T } from "../../components/ui";
import { useFabClearance } from "../../components/floatingTabBarLayout";
import { useBusinessProfiles } from "../../context/BusinessProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { api } from "../../lib/api";
import { type RecordSourceDetails, type SourceRecord } from "../../lib/types";
import { useImportOperation } from "../../lib/useImportOperation";
import type { RecordsScreenProps } from "../../navigation/types";
import { radius, space } from "../../theme/tokens";

export function RecordSourceDetailsScreen({ route }: RecordsScreenProps<"RecordSourceDetails">) {
  const { businessProfileId, recordId, recordType } = route.params;
  const { selected } = useBusinessProfiles();
  const active = selected?.id === businessProfileId;
  const operation = useImportOperation(selected?.id);
  const bottom = useFabClearance();
  const scroll = useRef<ScrollViewInstance>(null);
  const revealed = useRef(false);
  const [details, setDetails] = useState<RecordSourceDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (cursor?: string) => {
    if (!active) return;
    const task = operation.begin();
    if (!task) return;
    setLoading(true);
    setError(null);
    try {
      const page = await api.get<RecordSourceDetails>(
        "/records/source",
        { businessProfileId, recordId, recordType, cursor },
        task.controller.signal,
      );
      if (!operation.current(task)) return;
      if (page.selectedRecord.id !== recordId || page.selectedRecord.type !== recordType) {
        setError("The source details could not be loaded.");
        return;
      }
      setDetails((previous) => cursor && previous?.sourceId === page.sourceId && previous.kind === page.kind
        ? { ...page, records: [...previous.records, ...page.records] }
        : page);
    } catch {
      if (operation.current(task)) setError(cursor ? "The next records could not be loaded." : "The source details could not be loaded.");
    } finally {
      if (operation.current(task)) setLoading(false);
      operation.finish(task);
    }
  }, [active, businessProfileId, operation, recordId, recordType]);

  useFocusEffect(useCallback(() => {
    revealed.current = false;
    setDetails(null);
    void load();
    return () => operation.cancel();
  }, [load, operation]));

  return (
    <Screen>
      <ContentScrollView ref={scroll} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: bottom }}>
        {!active ? <ErrorNote>This record belongs to a different business.</ErrorNote> : details ? (
          <>
            <T variant="title" accessibilityRole="header">{details.title}</T>
            <View onLayout={({ nativeEvent: { layout } }) => {
              if (revealed.current || !scroll.current) return;
              revealed.current = true;
              scroll.current.scrollTo({ y: Math.max(0, layout.y - space.lg), animated: false });
            }}>
              <SourceRecordCard record={details.selectedRecord} selected />
            </View>
            <Card>
              <T variant="title" accessibilityRole="header">
                {details.kind === "receipt_scan" ? "Original receipt" : "Original CSV"}
              </T>
              {details.files.length ? details.files.map((file, index) => (
                <SourceFile key={file.url} file={file} image={details.kind === "receipt_scan"} index={index} />
              )) : (
                <T style={{ marginTop: space.sm }}>The original file is unavailable.</T>
              )}
            </Card>
            <T variant="title" accessibilityRole="header">Other records from this upload</T>
            {details.records.length ? details.records.map((record) => (
              <SourceRecordCard key={`${record.type}:${record.id}`} record={record} />
            )) : <T>No other records are linked to this upload.</T>}
            {error ? <ErrorNote>{error}</ErrorNote> : null}
            {details.nextCursor ? (
              <Button title={error ? "Try again" : "Load more records"} variant="secondary" loading={loading} onPress={() => void load(details.nextCursor!)} />
            ) : null}
          </>
        ) : loading ? <T accessibilityLiveRegion="polite">Loading source details…</T> : (
          <>
            {error ? <ErrorNote>{error}</ErrorNote> : null}
            <Button title="Try again" variant="secondary" onPress={() => void load()} />
          </>
        )}
      </ContentScrollView>
    </Screen>
  );
}

function SourceRecordCard({ record, selected = false }: { record: SourceRecord; selected?: boolean }) {
  const t = useTheme();
  return (
    <Card style={selected ? { backgroundColor: t.brandSurface, borderColor: t.brandBorder, borderWidth: 2 } : undefined}>
      {selected ? <T variant="label" style={{ color: t.brandText }}>Selected record</T> : null}
      <T variant="title">{record.description}</T>
      <T variant="caption">{record.type === "expense" ? "Expense" : "Sale"} · {record.date.slice(0, 10)}</T>
      <Money value={record.amount} weight="semibold" style={{ marginTop: space.xs }} />
    </Card>
  );
}

function SourceFile({ file, image, index }: { file: RecordSourceDetails["files"][number]; image: boolean; index: number }) {
  const t = useTheme();
  const [previewFailed, setPreviewFailed] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);

  async function open() {
    setOpenFailed(false);
    try {
      await Linking.openURL(file.url);
    } catch {
      setOpenFailed(true);
    }
  }

  return (
    <View style={{ gap: space.sm, marginTop: space.md, ...(index > 0 ? { borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.md } : {}) }}>
      <T variant="label">{file.label}</T>
      {image && !previewFailed ? (
        <Image
          source={{ uri: file.url }}
          resizeMode="contain"
          onError={() => setPreviewFailed(true)}
          accessible
          accessibilityRole="image"
          accessibilityLabel={file.label}
          style={{ width: "100%", height: 260, backgroundColor: t.surfaceMuted, borderRadius: radius.sm }}
        />
      ) : image ? <T variant="caption">Preview unavailable.</T> : null}
      <Button title={image ? `Open ${file.label.toLowerCase()}` : "Download original CSV"} variant="secondary" onPress={() => void open()} />
      {openFailed ? <ErrorNote>The file could not be opened. Try again.</ErrorNote> : null}
    </View>
  );
}

import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatDateLabel } from "../../components/DateField";
import { NumberedPagination } from "../../components/NumberedPagination";
import { RisingSheet } from "../../components/RisingSheet";
import { SkeletonList } from "../../components/Skeleton";
import { Button, Card, ErrorNote, Field, T } from "../../components/ui";
import { useTheme } from "../../context/ThemeContext";
import { api, errorMessage } from "../../lib/api";
import { amountInputError, formatMoney, parseAmountInput } from "../../lib/money";
import { useInsight } from "../../lib/useInsight";
import { font, radius, space } from "../../theme/tokens";

type Deposit = { id: number; amount: number; date: string; createdAt: string };
type FundsPage = { items: Deposit[]; totalCount: number; page: number; pageSize: number };
type FundsRequest = { businessProfileId: number; amount: number; clientRequestId: string };
const PAGE_SIZE = 10;

export function AddFundsDialog({ profile, onClose, onSaved }: {
  profile: { id: number; name: string };
  onClose: () => void;
  onSaved: (deposit: Deposit) => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [raw, setRaw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const active = useRef(true);
  const pending = useRef<FundsRequest | null>(null);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function save() {
    if (sending.current) return;
    const invalid = amountInputError(raw);
    const amount = parseAmountInput(raw);
    if (invalid || amount === null) {
      setError(invalid);
      return;
    }
    sending.current = true;
    setSaving(true);
    setError(null);
    try {
      // A retry after a lost response must identify the original deposit.
      if (pending.current?.amount !== amount || pending.current.businessProfileId !== profile.id) {
        const { randomUUID } = await import("expo-crypto");
        pending.current = { businessProfileId: profile.id, amount, clientRequestId: randomUUID() };
      }
      if (!active.current) return;
      const deposit = await api.post<Deposit>("/records/funds", pending.current);
      if (active.current) onSaved(deposit);
    } catch (err) {
      if (active.current) {
        setError(errorMessage(err));
        sending.current = false;
        setSaving(false);
      }
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!sending.current) onClose(); }}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={{ flex: 1, justifyContent: "flex-end", backgroundColor: t.scrim }}>
        <RisingSheet>
          <ScrollView keyboardShouldPersistTaps="handled" accessibilityViewIsModal
            style={{ flexGrow: 0, maxHeight: "90%", backgroundColor: t.surfaceRaised, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}
            contentContainerStyle={{ padding: space.xl, paddingBottom: space.lg + insets.bottom, gap: space.md }}>
            <View>
              <T variant="caption">{profile.name}</T>
              <T variant="heading" accessibilityRole="header">Add funds</T>
            </View>
            <T>Available funds are the money you set aside for your business.</T>
            <Field label="Amount (₱)" value={raw} keyboardType="decimal-pad" placeholder="0.00"
              onChangeText={value => { setRaw(value); setError(null); }} editable={!saving}
              onSubmitEditing={() => void save()} returnKeyType="done" />
            {error ? <ErrorNote>{error}</ErrorNote> : null}
            <T variant="caption">This increases available funds on your dashboard. Sales and profit stay the same.</T>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
              <Button title="Cancel" variant="secondary" onPress={onClose} disabled={saving} style={{ flexGrow: 1, flexBasis: 90 }} />
              <Button title="Save funds" loading={saving} disabled={saving} onPress={() => void save()} style={{ flexGrow: 2, flexBasis: 128 }} />
            </View>
          </ScrollView>
        </RisingSheet>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function FundsList({ businessProfileId, today }: { businessProfileId: number; today: string }) {
  const t = useTheme();
  const [page, setPage] = useState(1);
  const { data, loading, refreshing, error, load } = useInsight<FundsPage>(
    "/records/funds", { businessProfileId, page, pageSize: PAGE_SIZE }, [businessProfileId, page], { staleTimeMs: 0 },
  );
  const pages = Math.max(1, Math.ceil((data?.totalCount ?? 0) / PAGE_SIZE));
  return (
    <View style={{ gap: space.md }}>
      {error ? <>
        <ErrorNote>{error}</ErrorNote>
        <Button title="Retry funds" variant="secondary" onPress={load} />
      </> : null}
      {loading ? <SkeletonList count={3} /> : null}
      {data ? (
        <Card>
          <T variant="heading" accessibilityRole="header">{data.totalCount ? "Funds added" : "No funds added yet"}</T>
          {data.items.map(item => (
            <View key={item.id} accessible style={{ marginTop: space.md, paddingTop: space.md,
              borderTopWidth: 1, borderColor: t.border, flexDirection: "row", flexWrap: "wrap",
              gap: space.sm, alignItems: "center", justifyContent: "space-between" }}>
              <T>{formatDateLabel(item.date, today)}</T>
              <T style={{ fontFamily: font.monoSemibold, fontVariant: ["tabular-nums"], color: t.statusText.good }}>
                {formatMoney(item.amount, { signed: true })}
              </T>
            </View>
          ))}
        </Card>
      ) : null}
      {pages > 1 ? (
        <NumberedPagination page={page - 1} totalPages={pages} reachablePages={pages} busy={loading || refreshing}
          available hasNext={page < pages} onPage={value => setPage(value + 1)} onNext={() => setPage(page + 1)} />
      ) : null}
    </View>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { type TextInputInstance, Alert } from "react-native";
import { Button, Card, ErrorNote, Field, T } from "../../components/ui";
import { FormScreen } from "../../components/FormScreen";
import { useBusinessProfiles } from "../../context/BusinessProfileContext";
import { useAuth } from "../../context/AuthContext";
import { api, getFieldErrors } from "../../lib/api";
import { saveFailureMessage } from "../../lib/connectionState";
import { setFlash } from "../../lib/flash";
import { DateField } from "../../components/DateField";
import * as haptics from "../../lib/haptics";
import { space } from "../../theme/tokens";
import { FIELD_LIMITS } from "../../lib/fieldLimits";
import { amountInputError, parseAmountInput } from "../../lib/money";
import { useDiscardGuard } from "../../lib/useDiscardGuard";
import { businessToday } from "../../lib/businessDate";
import { AvailableFundsBaselineChoice, useAvailableFundsBaselineChoice } from "../../components/AvailableFundsBaselineChoice";
import { useImportOperation } from "../../lib/useImportOperation";
import { useManualRecordRecovery } from "../../lib/useManualRecordRecovery";
import { isDefiniteManualRecordRejection, verifiedManualRecordResult, type ManualRecordIntent } from "../../lib/manualRecordRecovery";
import { handOffSavedRecord } from "../../lib/savedRecordHandoff";
import type { RecordItem } from "../../lib/types";
import { ManualRecordRecoveryNotice } from "../../components/ManualRecordRecoveryNotice";
import type { RecordsScreenProps } from "../../navigation/types";

export function AddSalesScreen({ navigation, route }: RecordsScreenProps<"AddSales">) {
  const { selected } = useBusinessProfiles();
  const { profile: owner } = useAuth();
  const [date, setDate] = useState(() => businessToday(selected?.timezone));
  const baselineChoice = useAvailableFundsBaselineChoice(date);
  const clearBaselineDecision = baselineChoice.setDecision;
  const [description, setDescription] = useState("Daily sales");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Validation messages, each shown on its own field; `error` is for request and recovery problems.
  const [fieldErrors, setFieldErrors] = useState<{ amount?: string; description?: string }>({});
  const retryHint = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const operation = useImportOperation(selected?.id);
  const retryPrompt = useRef<string | null>(null);
  const flight = useRef<{ intent: ManualRecordIntent; unknown: boolean } | null>(null);
  const formScope = `${owner?.id}:${selected?.id}`;
  const currentFormScope = useRef(formScope);
  currentFormScope.current = formScope;
  const businessTimezone = useRef(selected?.timezone);
  businessTimezone.current = selected?.timezone;
  const frozen = useRef(true);
  const recovery = useManualRecordRecovery(owner?.id, selected?.id, "sales", (draft) => {
    setDate(draft.date); setDescription(draft.description); setAmount(draft.amount);
  }, { date, description, amount });
  frozen.current = busy || recovery.frozen;
  const leaving = useDiscardGuard(navigation, false, !busy && Boolean(amount.trim() || description.trim() !== "Daily sales"));
  useEffect(() => {
    retryPrompt.current = null;
    setDate(businessToday(businessTimezone.current));
    setDescription("Daily sales");
    setAmount("");
    setError(null);
    setFieldErrors({});
    setBusy(false);
    clearBaselineDecision(null);
    return () => { retryPrompt.current = null; };
  }, [owner?.id, selected?.id, clearBaselineDecision]);
  useFocusEffect(useCallback(() => () => { if (flight.current) flight.current.unknown = true; operation.cancel(); setBusy(false); }, [operation]));
  // Filled in from Ask FinSight once the saved-request check has finished, then cleared so it applies once.
  const prefill = route?.params?.prefill;
  const formLocked = busy || recovery.frozen;
  useEffect(() => {
    if (!prefill || formLocked) return;
    setDescription(prefill.description);
    setAmount(String(prefill.amount));
    navigation.setParams({ prefill: undefined });
  }, [prefill, formLocked, navigation]);
  // The date field is a pressable, so the chain is Amount → Description.
  const amountRef = useRef<TextInputInstance>(null);
  const descriptionRef = useRef<TextInputInstance>(null);
  // A server-rejected field is focused once the inputs are editable again.
  const [focusRequest, setFocusRequest] = useState<"amount" | "description" | null>(null);
  useEffect(() => {
    if (!focusRequest || busy) return;
    (focusRequest === "amount" ? amountRef : descriptionRef).current?.focus();
    setFocusRequest(null);
  }, [focusRequest, busy]);

  if (!selected) return null;

  async function submit(retryApproval?: ManualRecordIntent) {
    if (currentFormScope.current !== formScope) return;
    const pending = recovery.intent;
    if (recovery.loading || (recovery.error && recovery.confirmedRecordId === null)) return;
    if (retryApproval && (pending?.key !== retryApproval.key || !recovery.current(retryApproval))) return;
    if (pending && recovery.confirmedRecordId !== null) {
      const task = operation.begin();
      if (!task) return;
      setBusy(true);
      try {
        if (await recovery.confirm(pending, recovery.confirmedRecordId) && operation.current(task)) { leaving.current = true; setFlash("Sales record saved."); navigation.goBack(); }
      } finally { if (operation.current(task)) setBusy(false); operation.finish(task); }
      return;
    }
    if (pending && !retryApproval) {
      if (retryPrompt.current) return;
      retryPrompt.current = pending.key;
      Alert.alert("Check records before saving again", "The previous request may have saved this sales record. Retrying checks the same saved request and keeps its original details.", [
        { text: "Cancel", style: "cancel", onPress: () => { retryPrompt.current = null; } },
        { text: "Check records", onPress: () => { retryPrompt.current = null; if (recovery.current(pending)) navigation.push("RecordsList"); } },
        { text: "Retry previous save", onPress: () => { retryPrompt.current = null; if (recovery.current(pending)) void submit(pending); } },
      ], { cancelable: true, onDismiss: () => { if (retryPrompt.current === pending.key) retryPrompt.current = null; } });
      return;
    }
    const value = parseAmountInput(amount) ?? 0;
    if (!retryApproval) {
      const problems = {
        amount: amountInputError(amount) ?? undefined,
        description: description.trim() ? undefined : "Give this sales record a description.",
      };
      setFieldErrors(problems);
      if (problems.amount) return amountRef.current?.focus();
      if (problems.description) return descriptionRef.current?.focus();
      if (!baselineChoice.check()) return;
    }
    const task = operation.begin();
    if (!task) return;
    frozen.current = true;
    let intent = retryApproval;
    let attempt: { intent: ManualRecordIntent; unknown: boolean } | null = null;
    let cleared = false;
    setError(null);
    setBusy(true);
    try {
      intent = retryApproval ? await recovery.retry(retryApproval) : await recovery.prepare({
        businessProfileId: selected!.id,
        date,
        description: description.trim(),
        amount: value,
        ...baselineChoice.requestFields(),
      }, { date, description, amount });
      if (!operation.current(task) || !recovery.current(intent)) return;
      attempt = { intent, unknown: false };
      flight.current = attempt;
      const result = await api.post("/records/sales", { ...intent.payload, idempotencyKey: intent.key }, { signal: task.controller.signal });
      const recordId = verifiedManualRecordResult(result, intent.scope);
      if (!operation.current(task) || !recovery.current(intent)) return;
      if (!await recovery.confirm(intent, recordId) || !operation.current(task)) return;
      // Verified above as this business's record; the list shows it before its refetch lands.
      handOffSavedRecord(result as RecordItem);
      haptics.succeeded();
      leaving.current = true;
      setFlash("Sales record saved.");
      navigation.goBack();
    } catch (err) {
      if (intent && !retryApproval && !attempt?.unknown && isDefiniteManualRecordRejection(err)) {
        try { await recovery.clear(intent); cleared = true; }
        catch { if (operation.current(task)) setError("The request was rejected, but its saved recovery could not be cleared. Check your records before starting another save."); return; }
      }
      // See the same catch in AddExpenseScreen: the typed figures survive, and
      // the wording says that without implying a later sync.
      if (operation.current(task) && (retryApproval || !(await baselineChoice.absorb(err))) && operation.current(task)) {
        const serverFields = cleared ? getFieldErrors(err) : {};
        const mapped = { amount: serverFields.amount, description: serverFields.description };
        if (mapped.amount || mapped.description) {
          setFieldErrors(mapped);
          setFocusRequest(mapped.amount ? "amount" : "description");
        }
        // The general note stays unless every rejected field is already shown on the form.
        const keys = Object.keys(serverFields);
        if (keys.length === 0 || !keys.every((key) => key in mapped && serverFields[key])) {
          retryHint.current = saveFailureMessage(err, "Retry previous save");
          setError(retryHint.current);
        }
      }
    } finally {
      if (operation.current(task)) setBusy(false);
      operation.finish(task);
      if (flight.current === attempt) flight.current = null;
    }
  }

  function resolvePrevious() {
    const expectedKey = recovery.error && recovery.confirmedRecordId === null ? null : recovery.intent?.key ?? null;
    Alert.alert("Start a new record?", "The previous save may have completed. Check your records first. Clearing its recovery lets you edit these details and create a separate record.", [
      { text: "Keep previous request", style: "cancel" },
      { text: "I checked; start new", onPress: async () => {
        if (currentFormScope.current !== formScope) return;
        const task = operation.begin(); if (!task) return;
        setBusy(true);
        try { await recovery.discard(expectedKey); if (operation.current(task)) setError(null); }
        catch { if (operation.current(task)) setError("The previous request could not be cleared. Check your records and try clearing it again."); }
        finally { if (operation.current(task)) setBusy(false); operation.finish(task); }
      } },
    ]);
  }

  return (
    <FormScreen
      footer={<Button title="Save sales record" variant="primary" onPress={() => void submit()} loading={busy} disabled={recovery.frozen} />}
    >
      <Card>
        <ManualRecordRecoveryNotice recovery={recovery} busy={busy} onRetry={() => void submit()} onCheckRecords={() => navigation.push("RecordsList")} onResolve={resolvePrevious} />
        <T variant="caption" style={{ marginBottom: space.md }}>
          A sales figure you record for monitoring — not a receipt for a customer.
        </T>
        {/* Decimal keypad: the return key exists on Android only; on iOS the pinned Save button sends the form. */}
        <Field
          ref={amountRef}
          label="Amount (PHP)"
          editable={!busy && !recovery.frozen}
          value={amount}
          error={fieldErrors.amount}
          onChangeText={(value) => { if (!frozen.current && currentFormScope.current === formScope) { setAmount(value); setFieldErrors((e) => ({ ...e, amount: undefined })); } }}
          keyboardType="decimal-pad"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => descriptionRef.current?.focus()}
        />
        <Field
          ref={descriptionRef}
          label="Description"
          editable={!busy && !recovery.frozen}
          value={description}
          error={fieldErrors.description}
          maxLength={FIELD_LIMITS.recordDescription}
          onChangeText={(value) => { if (!frozen.current && currentFormScope.current === formScope) { setDescription(value); setFieldErrors((e) => ({ ...e, description: undefined })); } }}
          returnKeyType="done"
          // Mirrors the button's own `loading` guard, so a return key
          // pressed twice cannot post the record twice.
          onSubmitEditing={() => {
            if (!busy) submit();
          }}
        />
        <DateField label="Date" value={date} today={businessToday(selected?.timezone)} onChange={(value) => { if (!frozen.current && currentFormScope.current === formScope) setDate(value); }} disabled={busy || recovery.frozen} />
        {!recovery.intent ? <AvailableFundsBaselineChoice choice={baselineChoice} disabled={busy || recovery.frozen} /> : null}
        {/* The notice hides Retry previous save while recovery.error is set, so a stale hint naming it would point at nothing. */}
        {error && !(recovery.error && error === retryHint.current) ? <ErrorNote>{error}</ErrorNote> : null}
      </Card>
    </FormScreen>
  );
}

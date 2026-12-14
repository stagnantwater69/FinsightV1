import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { type TextInputInstance, Alert } from "react-native";
import { Button, Card, ErrorNote, Field } from "../../components/ui";
import { FormScreen } from "../../components/FormScreen";
import { useBusinessProfiles } from "../../context/BusinessProfileContext";
import { useAuth } from "../../context/AuthContext";
import { api, getFieldErrors } from "../../lib/api";
import { saveFailureMessage } from "../../lib/connectionState";
import { setFlash } from "../../lib/flash";
import { DateField } from "../../components/DateField";
import { CategorySuggestionAction } from "../../components/CategorySuggestionAction";
import { useImportOperation } from "../../lib/useImportOperation";
import * as haptics from "../../lib/haptics";
import { FIELD_LIMITS } from "../../lib/fieldLimits";
import { amountInputError, parseAmountInput } from "../../lib/money";
import { useDiscardGuard } from "../../lib/useDiscardGuard";
import { CategoryPicker } from "./shared";
import { businessToday } from "../../lib/businessDate";
import { useManualRecordRecovery } from "../../lib/useManualRecordRecovery";
import { isDefiniteManualRecordRejection, verifiedManualRecordResult, type ManualRecordIntent } from "../../lib/manualRecordRecovery";
import { handOffSavedRecord } from "../../lib/savedRecordHandoff";
import type { RecordItem } from "../../lib/types";
import { ManualRecordRecoveryNotice } from "../../components/ManualRecordRecoveryNotice";
import type { RecordsScreenProps } from "../../navigation/types";
import { openInTab } from "../../navigation/openInTab";

type FieldErrors = { amount?: string; description?: string; category?: string };

export function AddExpenseScreen({ navigation, route }: RecordsScreenProps<"AddExpense">) {
  const { selected, categories, refreshCategories, createCategory } = useBusinessProfiles();
  const { profile: owner } = useAuth();
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const openCategoryPicker = useRef<() => void>(null);
  const [acceptingCategory, setAcceptingCategory] = useState(false);
  const [date, setDate] = useState(() => businessToday(selected?.timezone));
  const [description, setDescription] = useState("");
  const [vendor, setVendor] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Validation messages, each shown on its own field; `error` is for request and recovery problems.
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const clearFieldError = (key: keyof FieldErrors) => setFieldErrors((current) => (current[key] ? { ...current, [key]: undefined } : current));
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
  const recovery = useManualRecordRecovery(owner?.id, selected?.id, "expense", (draft) => {
    setCategoryId(draft.categoryId ?? null); setDate(draft.date); setDescription(draft.description); setVendor(draft.vendor ?? ""); setAmount(draft.amount);
  }, { date, description, vendor, amount, categoryId });
  frozen.current = busy || recovery.frozen;
  const leaving = useDiscardGuard(navigation, false, !busy && Boolean(categoryId || description.trim() || vendor.trim() || amount.trim()));
  useEffect(() => {
    retryPrompt.current = null;
    setCategoryId(null);
    setAcceptingCategory(false);
    setDate(businessToday(businessTimezone.current));
    setDescription("");
    setVendor("");
    setAmount("");
    setError(null);
    setFieldErrors({});
    setBusy(false);
    return () => { retryPrompt.current = null; };
  }, [owner?.id, selected?.id]);
  useFocusEffect(useCallback(() => () => {
    if (flight.current) flight.current.unknown = true;
    operation.cancel();
    setBusy(false);
    setAcceptingCategory(false);
  }, [operation]));
  // Filled in from the payment calendar once the saved-request check has finished, then cleared so it applies once.
  const prefill = route?.params?.prefill;
  const from = route?.params?.from;
  const formLocked = busy || recovery.frozen;
  useEffect(() => {
    navigation.setOptions?.({ title: from === "PaymentCalendar" ? "Record payment" : "Add expense" });
  }, [from, navigation]);
  useEffect(() => {
    if (!prefill || formLocked) return;
    setCategoryId(prefill.categoryId);
    setDescription(prefill.description);
    setVendor(prefill.vendor);
    setAmount(String(prefill.amount));
    navigation.setParams({ prefill: undefined });
  }, [prefill, formLocked, navigation]);
  function finish() {
    leaving.current = true;
    if (from === "PaymentCalendar") {
      // The calendar shows its own "Payment recorded" status, so no flash here.
      navigation.setParams({ from: undefined });
      navigation.goBack();
      openInTab(navigation, "Dashboard", "PaymentCalendar", { recorded: true });
      return;
    }
    setFlash("Expense saved.");
    navigation.goBack();
  }
  /*
   * The keyboard chain runs Amount → Description → Vendor, the text fields at
   * the top of the form. The category picker and the date field after them are
   * pressables and cannot carry a return key.
   */
  const amountRef = useRef<TextInputInstance>(null);
  const descriptionRef = useRef<TextInputInstance>(null);
  const vendorRef = useRef<TextInputInstance>(null);
  // A server-rejected field is focused once the inputs are editable again.
  const [focusRequest, setFocusRequest] = useState<"amount" | "description" | null>(null);
  useEffect(() => {
    if (!focusRequest || busy) return;
    (focusRequest === "amount" ? amountRef : descriptionRef).current?.focus();
    setFocusRequest(null);
  }, [focusRequest, busy]);

  if (!selected) return null;

  function applyCategory(value: number) {
    if (frozen.current || currentFormScope.current !== formScope) return;
    setCategoryId(value);
    clearFieldError("category");
  }

  async function acceptProposal(categoryKey: string) {
    if (frozen.current || currentFormScope.current !== formScope) throw new Error("Expense changed.");
    const task = operation.begin();
    if (!task) throw new Error("A save is already in progress.");
    setAcceptingCategory(true);
    try {
      const category = await createCategory({ categoryKey });
      if (!operation.current(task)) throw new Error("Expense changed.");
      return category;
    } finally {
      if (operation.current(task)) setAcceptingCategory(false);
      operation.finish(task);
    }
  }

  async function submit(retryApproval?: ManualRecordIntent) {
    if (acceptingCategory || currentFormScope.current !== formScope) return;
    const pending = recovery.intent;
    if (recovery.loading || (recovery.error && recovery.confirmedRecordId === null)) return;
    if (retryApproval && (pending?.key !== retryApproval.key || !recovery.current(retryApproval))) return;
    if (pending && recovery.confirmedRecordId !== null) {
      const task = operation.begin();
      if (!task) return;
      setBusy(true);
      try {
        if (await recovery.confirm(pending, recovery.confirmedRecordId) && operation.current(task)) finish();
      } finally { if (operation.current(task)) setBusy(false); operation.finish(task); }
      return;
    }
    if (pending && !retryApproval) {
      if (retryPrompt.current) return;
      retryPrompt.current = pending.key;
      Alert.alert("Check records before saving again", "The previous request may have saved this expense. Retrying checks the same saved request and keeps its original details.", [
        { text: "Cancel", style: "cancel", onPress: () => { retryPrompt.current = null; } },
        { text: "Check records", onPress: () => { retryPrompt.current = null; if (recovery.current(pending)) navigation.push("RecordsList"); } },
        { text: "Retry previous save", onPress: () => { retryPrompt.current = null; if (recovery.current(pending)) void submit(pending); } },
      ], { cancelable: true, onDismiss: () => { if (retryPrompt.current === pending.key) retryPrompt.current = null; } });
      return;
    }
    const value = parseAmountInput(amount) ?? 0;
    if (!retryApproval) {
      const problems: FieldErrors = {
        amount: amountInputError(amount) ?? undefined,
        description: description.trim() ? undefined : "Give this expense a description.",
        category: categoryId ? undefined : "Choose a category.",
      };
      setFieldErrors(problems);
      if (problems.amount || problems.description || problems.category) {
        // Top to bottom, so the owner lands on the first thing to fix.
        if (problems.amount) amountRef.current?.focus();
        else if (problems.description) descriptionRef.current?.focus();
        return;
      }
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
        categoryId: categoryId!,
        date,
        description: description.trim(),
        vendor: vendor.trim() || undefined,
        amount: value,
      }, { date, description, vendor, amount, categoryId });
      if (!operation.current(task) || !recovery.current(intent)) return;
      attempt = { intent, unknown: false };
      flight.current = attempt;
      const result = await api.post("/records/expenses", { ...intent.payload, idempotencyKey: intent.key }, { signal: task.controller.signal });
      const recordId = verifiedManualRecordResult(result, intent.scope);
      if (!operation.current(task) || !recovery.current(intent)) return;
      if (!await recovery.confirm(intent, recordId) || !operation.current(task)) return;
      // Verified above as this business's record; the list shows it before its refetch lands.
      handOffSavedRecord(result as RecordItem);
      haptics.succeeded();
      // The haptic is silent for anyone who has haptics off; the flash is what
      // the owner actually sees once the list comes back.
      finish();
    } catch (err) {
      if (intent && !retryApproval && !attempt?.unknown && isDefiniteManualRecordRejection(err)) {
        try { await recovery.clear(intent); cleared = true; }
        catch { if (operation.current(task)) setError("The request was rejected, but its saved recovery could not be cleared. Check your records before starting another save."); return; }
      }
      // The form keeps every field — nothing here is cleared on a failure and
      // the screen only navigates away on success — so the message is allowed
      // to say so. It stops short of promising a background retry, because
      // there is no queue behind it. See lib/connectionState.ts.
      if (operation.current(task)) {
        const serverFields = cleared ? getFieldErrors(err) : {};
        const mapped: FieldErrors = { amount: serverFields.amount, description: serverFields.description, category: serverFields.categoryId };
        if (mapped.amount || mapped.description || mapped.category) {
          setFieldErrors(mapped);
          if (mapped.amount || mapped.description) setFocusRequest(mapped.amount ? "amount" : "description");
        }
        // The general note stays unless every rejected field is already shown on the form.
        const keys = Object.keys(serverFields);
        if (keys.length === 0 || !keys.every((key) => ["amount", "description", "categoryId"].includes(key) && serverFields[key])) {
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
      footer={<Button title="Save expense" variant="primary" onPress={() => void submit()} loading={busy} disabled={recovery.frozen || acceptingCategory} />}
    >
      <Card>
        <ManualRecordRecoveryNotice recovery={recovery} busy={busy} onRetry={() => void submit()} onCheckRecords={() => navigation.push("RecordsList")} onResolve={resolvePrevious} />
        {/*
          The amount leads: it is the one field every expense needs. On iOS
          its decimal pad has no return key, so the pinned Save button below
          is how the form is sent; on Android the return key moves on.
        */}
        <Field
          ref={amountRef}
          label="Amount (PHP)"
          editable={!busy && !recovery.frozen}
          value={amount}
          error={fieldErrors.amount}
          onChangeText={(value) => { if (!frozen.current && currentFormScope.current === formScope) { setAmount(value); clearFieldError("amount"); } }}
          keyboardType="decimal-pad"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => descriptionRef.current?.focus()}
        />
        {/*
          `submitBehavior="submit"` keeps the keyboard up between fields so
          it does not flicker shut and open on every hop. It is the
          replacement for the prop React Native 0.86 deprecated; see the
          same note on the login form in AuthScreens.
        */}
        <Field
          ref={descriptionRef}
          label="Description"
          editable={!busy && !recovery.frozen}
          value={description}
          error={fieldErrors.description}
          maxLength={FIELD_LIMITS.recordDescription}
          onChangeText={(value) => { if (!frozen.current && currentFormScope.current === formScope) { setDescription(value); clearFieldError("description"); } }}
          placeholder="e.g. Rice sacks"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => vendorRef.current?.focus()}
        />
        <Field
          ref={vendorRef}
          label="Vendor (optional)"
          editable={!busy && !recovery.frozen}
          value={vendor}
          maxLength={FIELD_LIMITS.vendor}
          onChangeText={(value) => { if (!frozen.current && currentFormScope.current === formScope) setVendor(value); }}
          returnKeyType="done"
          // Mirrors the button's own `loading` guard, so a return key
          // pressed twice cannot post the expense twice.
          onSubmitEditing={() => {
            if (!busy) submit();
          }}
        />
        {/* The suggestion reads the description and vendor above, so it sits right under the field it fills. */}
        <CategoryPicker
          key={formScope}
          openRef={openCategoryPicker}
          disabled={busy || recovery.frozen || acceptingCategory}
          categories={categories}
          value={categoryId}
          error={fieldErrors.category}
          onChange={applyCategory}
          onCreated={refreshCategories}
        />
        {!busy && !recovery.frozen ? (
          <CategorySuggestionAction
            key={formScope}
            businessId={selected.id}
            description={description}
            vendor={vendor}
            categories={categories}
            value={categoryId}
            onApply={applyCategory}
            onAcceptProposal={acceptProposal}
            onChooseExisting={() => openCategoryPicker.current?.()}
          />
        ) : null}
        <DateField label="Date" value={date} today={businessToday(selected?.timezone)} onChange={(value) => { if (!frozen.current && currentFormScope.current === formScope) setDate(value); }} disabled={busy || recovery.frozen} />
        {/* The notice hides Retry previous save while recovery.error is set, so a stale hint naming it would point at nothing. */}
        {error && !(recovery.error && error === retryHint.current) ? <ErrorNote>{error}</ErrorNote> : null}
      </Card>
    </FormScreen>
  );
}

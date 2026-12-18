import { useCallback, useEffect, useRef, useState } from "react";
import { type TextInputInstance, Alert as RNAlert, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Button, Card, ErrorNote, Field, Screen, SelectChip, T } from "../../components/ui";
import { AskAboutRecord } from "../../components/AskAboutRecord";
import { FormScreen } from "../../components/FormScreen";
import { useImportOperation } from "../../lib/useImportOperation";
import { useBusinessProfiles } from "../../context/BusinessProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { api, getFieldErrors } from "../../lib/api";
import { describeActionFailure, saveFailureMessage, toLoadFailure } from "../../lib/connectionState";
import { DateField, formatDateLabel } from "../../components/DateField";
import { businessToday } from "../../lib/businessDate";
import * as haptics from "../../lib/haptics";
import { RecordOriginPanel, type RecordOrigin } from "../../components/RecordOrigin";
import {
  type ExpenseCostSnapshot,
  buildExpenseUpdatePayload,
  buildSalesUpdatePayload,
  needsCategory,
  recordSourceParams,
  recordUpdatePath,
} from "../../lib/recordUpdate";
import { space } from "../../theme/tokens";
import { COST_TYPE_CHOICES, EXPENSE_COST_TYPE_LABELS, RECORD_SOURCE_LABELS, type RecordSource } from "../../lib/types";
import { FIELD_LIMITS } from "../../lib/fieldLimits";
import { amountInputError, parseAmountInput } from "../../lib/money";
import { useDiscardGuard } from "../../lib/useDiscardGuard";
import { returnFromFlagDetail } from "../../lib/flaggedRecordsNavigation";
import { setFlash } from "../../lib/flash";
import { badges, CategoryPicker } from "./shared";
import type { RecordsScreenProps } from "../../navigation/types";

type FieldErrors = { amount?: string; description?: string; category?: string };

export function EditRecordScreen({ route, navigation }: RecordsScreenProps<"EditRecord">) {
  const { selected, categories, refreshCategories } = useBusinessProfiles();
  const t = useTheme();
  const record = route.params.record;
  function finishChange() {
    if (route.params.fromReview) returnFromFlagDetail(navigation as never);
    else navigation.goBack();
  }
  const selectedBusinessProfileId = selected?.id ?? null;
  const selectedBusinessProfileIdRef = useRef(selectedBusinessProfileId);
  selectedBusinessProfileIdRef.current = selectedBusinessProfileId;
  const recordIsInSelectedBusiness = selectedBusinessProfileId === record.businessProfileId;
  const isExpense = record.type === "expense";
  const sourceParams = recordSourceParams(record);
  const savedAmount = record.amount.toFixed(2);
  // The same test the list applies before it offers the swipe, so a record
  // that can be resolved by gesture can be resolved by tap and vice versa.
  const needsResolving = record.reviewStatus === "Needs Review" || record.duplicateStatus === "Flagged";

  const [categoryId, setCategoryId] = useState<number | null>(record.categoryId ?? null);
  const [correction, setCorrection] = useState<ExpenseCostSnapshot | null>(null);
  // When the category changes, the server assigns its cost type on save.
  const category = isExpense && categoryId === record.categoryId ? categories.find(c => c.id === categoryId) : undefined;
  const savedCost = record.costBehaviorSnapshot ?? category?.costBehavior;
  const canCorrect = category && !needsCategory(category.name) && (savedCost === "FIXED" || savedCost === "VARIABLE" || savedCost === "UNCLASSIFIED");
  const costChange = canCorrect && correction !== savedCost ? correction : null;
  const [date, setDate] = useState(record.date.slice(0, 10));
  const [description, setDescription] = useState(record.description);
  const [vendor, setVendor] = useState(record.vendor ?? "");
  const [amount, setAmount] = useState(savedAmount);
  const [error, setError] = useState<string | null>(null);
  // Validation messages, each shown on its own field; `error` is for request problems.
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const clearFieldError = (key: keyof FieldErrors) => setFieldErrors((current) => (current[key] ? { ...current, [key]: undefined } : current));
  const [busy, setBusy] = useState(false);
  const operation = useImportOperation(selected?.id);
  useFocusEffect(useCallback(() => () => { operation.cancel(); setBusy(false); }, [operation]));
  // False once the business no longer matches, so the reset below cannot raise a discard prompt.
  const amountChanged = amount !== savedAmount && (parseAmountInput(amount) !== record.amount || amountInputError(amount) !== null);
  const edited = recordIsInSelectedBusiness && (costChange !== null || categoryId !== (record.categoryId ?? null) || date !== record.date.slice(0, 10) || description !== record.description || vendor !== (record.vendor ?? "") || amountChanged);
  // Leaving mid-save would cancel the PATCH through the focus cleanup above and leave its outcome unknown.
  const leaving = useDiscardGuard(navigation, busy, !busy && edited);
  useEffect(() => {
    navigation.setOptions?.({ title: isExpense ? "Edit expense" : "Edit sale" });
  }, [isExpense, navigation]);
  /*
   * Same order as Add: Amount, Description, then Vendor on an expense. Vendor
   * only exists on an expense (a sales record has no such field server-side),
   * so on a sales record Description is the last text field and sends the form.
   */
  const amountRef = useRef<TextInputInstance>(null);
  const descriptionRef = useRef<TextInputInstance>(null);
  const vendorRef = useRef<TextInputInstance>(null);
  // A rejected field is focused once the inputs are editable again.
  const [focusRequest, setFocusRequest] = useState<"amount" | "description" | null>(null);
  useEffect(() => {
    if (!focusRequest || busy) return;
    (focusRequest === "amount" ? amountRef : descriptionRef).current?.focus();
    setFocusRequest(null);
  }, [focusRequest, busy]);

  /**
   * Where this record came from.
   *
   * Only the single-record endpoint carries it, so it is fetched here rather
   * than travelling in the route params with the rest of the record. A
   * failure is silent: the panel is context, and losing it should degrade the
   * screen rather than block editing.
   */
  const [origin, setOrigin] = useState<RecordOrigin | null>(null);
  const [loadingOrigin, setLoadingOrigin] = useState(true);

  useEffect(() => {
    if (recordIsInSelectedBusiness) return;
    setCategoryId(null);
    setCorrection(null);
    setDate("");
    setDescription("");
    setVendor("");
    setAmount("");
    setOrigin(null);
    setLoadingOrigin(false);
    setError(null);
    setFieldErrors({});
    setBusy(false);
  }, [recordIsInSelectedBusiness]);

  useEffect(() => () => {
    selectedBusinessProfileIdRef.current = null;
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (selectedBusinessProfileId !== record.businessProfileId) {
        setOrigin(null);
        setLoadingOrigin(false);
        return;
      }
      let cancelled = false;
      setOrigin(null);
      setLoadingOrigin(true);
      (async () => {
        try {
          const detail = await api.get<{ origin: RecordOrigin | null }>(
            recordUpdatePath(record.type, record.id),
          );
          if (!cancelled) setOrigin(detail.origin ?? null);
        } catch {
          // Context only — a record with no visible provenance is still fully
          // editable, which is what this screen is for.
        } finally {
          if (!cancelled) setLoadingOrigin(false);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [record.type, record.id, record.businessProfileId, selectedBusinessProfileId]),
  );

  if (!selected) return null;

  if (!recordIsInSelectedBusiness) {
    return (
      <Screen>
        <View style={{ padding: space.lg }}>
          <Card>
            <T variant="title" style={{ marginBottom: space.sm }}>Record unavailable</T>
            <T variant="body">
              This record belongs to a different business. Return to records to continue with the selected business.
            </T>
            <Button
              title="Back to records"
              variant="primary"
              onPress={() => navigation.goBack()}
              style={{ marginTop: space.lg }}
            />
          </Card>
        </View>
      </Screen>
    );
  }

  function recordCanBeMutated() {
    return selectedBusinessProfileIdRef.current === record.businessProfileId;
  }

  async function save() {
    if (!recordCanBeMutated()) return;
    const value = parseAmountInput(amount) ?? 0;
    const problems: FieldErrors = {
      amount: amountInputError(amount) ?? undefined,
      description: description.trim() ? undefined : "Give this record a description.",
      category: isExpense && !categoryId ? "Choose a category." : undefined,
    };
    setFieldErrors(problems);
    if (problems.amount || problems.description || problems.category) {
      // Top to bottom, so the owner lands on the first thing to fix.
      if (problems.amount) amountRef.current?.focus();
      else if (problems.description) descriptionRef.current?.focus();
      return;
    }
    const task = operation.begin();
    if (!task) return;
    setError(null);
    setBusy(true);
    try {
      const input = {
        date,
        description,
        amount: value,
        categoryId,
        costBehaviorSnapshot: costChange ?? undefined,
        vendor,
      };
      await api.patch(
        recordUpdatePath(record.type, record.id),
        // Expense and sales take DIFFERENT fields — a sales record has no
        // category and no vendor server-side. Built in lib/recordUpdate so
        // that distinction is tested rather than remembered.
        isExpense ? buildExpenseUpdatePayload(input) : buildSalesUpdatePayload(input),
        { cacheScope: { businessProfileId: record.businessProfileId }, signal: task.controller.signal },
      );
      if (!operation.current(task)) return;
      haptics.succeeded();
      leaving.current = true;
      setFlash("Record updated.");
      finishChange();
    } catch (err) {
      // Every edit is still in the fields — this screen only leaves on
      // success — so the message says so, and says nothing about saving later.
      if (operation.current(task)) {
        const serverFields = getFieldErrors(err);
        const rendered = isExpense ? ["amount", "description", "categoryId"] : ["amount", "description"];
        const mapped: FieldErrors = { amount: serverFields.amount, description: serverFields.description, category: isExpense ? serverFields.categoryId : undefined };
        if (mapped.amount || mapped.description || mapped.category) {
          setFieldErrors(mapped);
          if (mapped.amount || mapped.description) setFocusRequest(mapped.amount ? "amount" : "description");
        }
        // The general note stays unless every rejected field is already shown on the form.
        const keys = Object.keys(serverFields);
        if (keys.length === 0 || !keys.every((key) => rendered.includes(key) && serverFields[key])) setError(saveFailureMessage(err, "Save changes"));
      }
    } finally {
      if (operation.current(task)) setBusy(false);
      operation.finish(task);
    }
  }

  /**
   * Clearing a flag without the swipe.
   *
   * On the list this is a left-swipe, which is a gesture some owners cannot
   * make at all — with a screen reader driving the phone there is nothing to
   * swipe. The review queue offers the same action, but only for the records
   * `/records/flagged` hands back; this screen opens for every record, which
   * makes it the one place the alternative works for all of them. The gesture
   * stays exactly as it was: this is a second route to the action, not a
   * replacement for the first.
   */
  async function resolve() {
    if (!recordCanBeMutated()) return;
    const task = operation.begin();
    if (!task) return;
    setError(null);
    setBusy(true);
    try {
      // The identical patch the swipe action and the review queue both send.
      await api.patch(recordUpdatePath(record.type, record.id), {
        duplicateStatus: "Not a Duplicate",
        reviewStatus: "Reviewed",
      }, { cacheScope: { businessProfileId: record.businessProfileId }, signal: task.controller.signal });
      if (!operation.current(task)) return;
      haptics.succeeded();
      // Word for word what the list says when the swipe does this, so the app
      // does not describe one action two ways.
      leaving.current = true;
      setFlash("Marked reviewed and not a duplicate.");
      finishChange();
    } catch (err) {
      if (operation.current(task)) setError(describeActionFailure(toLoadFailure(err), "The record's flags are unchanged."));
    } finally {
      if (operation.current(task)) setBusy(false);
      operation.finish(task);
    }
  }

  /**
   * Deleting asks first, through the platform's own dialog.
   *
   * Web offers an undo toast instead; mobile has no toast system yet, so the
   * confirmation comes BEFORE the deletion rather than the reprieve after it.
   * Either way the owner gets one chance to stop — what must not happen is a
   * tap that destroys a record with neither.
   */
  function confirmDelete() {
    if (busy || !recordCanBeMutated()) return;
    RNAlert.alert(
      "Delete this record?",
      `"${record.description}" will be removed. This cannot be undone.`,
      [
        { text: "Keep it", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            if (!recordCanBeMutated()) return;
            const task = operation.begin();
            if (!task) return;
            setBusy(true);
            setError(null);
            try {
              await api.delete(
                recordUpdatePath(record.type, record.id),
                undefined,
                { cacheScope: { businessProfileId: record.businessProfileId }, signal: task.controller.signal },
              );
              if (!operation.current(task)) return;
              haptics.committed();
              // A deletion leaves the screen the same way a save does, and the
              // record it removed is gone from the list behind it — so without
              // a line here the only evidence is an absence.
              leaving.current = true;
              setFlash("Record deleted.");
              finishChange();
            } catch (err) {
              if (operation.current(task)) setError(describeActionFailure(toLoadFailure(err), "The record is still in your books."));
            } finally {
              if (operation.current(task)) setBusy(false);
              operation.finish(task);
            }
          },
        },
      ],
    );
  }

  return (
    <FormScreen
      footer={<Button title="Save changes" variant="primary" onPress={() => void save()} loading={busy} />}
    >
      <Card>
        <T variant="caption" style={{ marginBottom: space.md }}>
          {RECORD_SOURCE_LABELS[record.source as RecordSource] ?? record.source} ·{" "}
          {formatDateLabel(record.date.slice(0, 10), businessToday(selected.timezone))}
        </T>

        {badges(record)}
        <AskAboutRecord key={record.type + record.id} record={record} disabled={busy || edited} />

        {sourceParams ? (
          <Button title="View source" variant="secondary" style={{ marginTop: space.md, alignSelf: "flex-start" }} onPress={() => navigation.navigate("RecordSourceDetails", sourceParams)} />
        ) : null}

        {/*
          The evidence behind this record — the lines read off the receipt,
          or the file it was imported from. Fetched rather than passed in
          route params, because the list endpoint does not carry it.
        */}
        {origin ? (
          <View style={{ marginTop: space.md }}>
            <RecordOriginPanel origin={origin} recordAmount={record.amount} />
          </View>
        ) : loadingOrigin ? (
          <View style={{ marginTop: space.md }}>
            <T variant="caption">Loading where this came from…</T>
          </View>
        ) : null}

        <View style={{ marginTop: space.md }}>
          {/* Decimal keypad: the return key exists on Android only; on iOS the pinned Save button sends the form. */}
          <Field
            ref={amountRef}
            label="Amount (PHP)"
            editable={!busy}
            value={amount}
            error={fieldErrors.amount}
            onChangeText={(value) => { setAmount(value); clearFieldError("amount"); }}
            keyboardType="decimal-pad"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => { if (!busy) descriptionRef.current?.focus(); }}
          />
          <Field
            ref={descriptionRef}
            label="Description"
            editable={!busy}
            value={description}
            error={fieldErrors.description}
            maxLength={FIELD_LIMITS.recordDescription}
            onChangeText={(value) => { setDescription(value); clearFieldError("description"); }}
            returnKeyType={isExpense ? "next" : "done"}
            submitBehavior={isExpense ? "submit" : undefined}
            onSubmitEditing={() => {
              if (busy) return;
              if (isExpense) vendorRef.current?.focus();
              else void save();
            }}
          />
          {isExpense ? (
            <>
              <Field
                ref={vendorRef}
                label="Vendor (optional)"
                editable={!busy}
                value={vendor}
                maxLength={FIELD_LIMITS.vendor}
                onChangeText={setVendor}
                returnKeyType="done"
                // Mirrors the button's own `loading` guard, so a return key
                // pressed twice cannot send the edit twice.
                onSubmitEditing={() => {
                  if (!busy) void save();
                }}
              />
              <CategoryPicker
                disabled={busy}
                categories={categories}
                value={categoryId}
                error={fieldErrors.category}
                onChange={(value) => { setCategoryId(value); setCorrection(null); clearFieldError("category"); }}
                onCreated={refreshCategories}
              />
              {canCorrect ? (
                <View style={{ gap: space.xs }}>
                  <T variant="label">Cost type</T>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
                    {COST_TYPE_CHOICES.map(value => (
                      <SelectChip
                        key={value}
                        label={value === "FIXED" ? "Fixed" : value === "VARIABLE" ? "Variable" : EXPENSE_COST_TYPE_LABELS[value]}
                        selected={(costChange ?? savedCost) === value}
                        disabled={busy}
                        onPress={() => setCorrection(value === savedCost ? null : value)}
                      />
                    ))}
                  </View>
                  <T variant="caption">Changes apply only to this expense.</T>
                </View>
              ) : null}
            </>
          ) : null}
          <DateField label="Date" value={date} today={businessToday(selected?.timezone)} onChange={setDate} disabled={busy} />
        </View>

        {error ? <ErrorNote>{error}</ErrorNote> : null}

        {/*
          Offered only when there is something to clear — the badges above
          are what it answers, and with none of them showing the button
          would be a control for a state the record is not in.
        */}
        {needsResolving ? (
          <Button title="Looks right — mark reviewed" variant="ghost" onPress={resolve} disabled={busy} style={{ marginTop: space.md }} />
        ) : null}
        {/* Set apart and in the danger style, so it never reads as one more safe action. */}
        <View style={{ height: 1, backgroundColor: t.border, marginTop: space.lg, marginBottom: space.md }} />
        <Button title="Delete record" variant="danger" onPress={confirmDelete} disabled={busy} />
      </Card>
    </FormScreen>
  );
}

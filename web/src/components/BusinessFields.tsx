/**
 * The business-profile fields, in the two groups the onboarding wizard splits
 * them across.
 *
 * They live here rather than inside BusinessProfileForm because the wizard and
 * the edit form ask for exactly the same things and must not drift: a hint
 * reworded in one place and not the other is how an owner ends up being told
 * two different stories about the same number.
 */
import { InfoTip } from "./InfoTip";
import { LargeExpenseThresholdGuide, MonthlyEstimateGuide } from "../lib/figureGuides";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CalendarDays, Divide, Equal, Target, Wallet } from "lucide-react";
import { api } from "../lib/api";
import { todayIso } from "../lib/dates";
import { monthBounds } from "../lib/paymentCalendar";
import type { OperatingDayOverride, OperatingDayOverridePage, OperatingScheduleEntry } from "../lib/types";
import { monthLabel } from "../lib/reportingPeriod";
import { Checkbox, Field, MoneyInput, SelectInput, TextInput } from "./Field";
import { Button } from "./Button";
import { InfoNote } from "./ui";
import { formatMoney } from "./Money";
import { FIELD_LIMITS } from "../lib/fieldLimits";
import {
  BUSINESS_TYPES,
  OTHER_BUSINESS_TYPE,
  isVeryLowEstimate,
  matchBusinessType,
  thresholdDisplayValue,
  type BusinessFieldErrors,
  type BusinessProfileDraft,
  type BusinessSetupDraft,
  type BusinessTextField,
} from "../lib/businessProfileDraft";

interface GroupProps {
  draft: BusinessProfileDraft;
  errors: BusinessFieldErrors;
  update: (key: BusinessTextField, value: string) => void;
  compact?: boolean;
  autoFocus?: boolean;
  /** Full-width profile settings; setup and compact forms retain their copy. */
  settings?: boolean;
  /** Setup screens: one-line hints, and the daily target drawn as a sum
   * instead of the written note. */
  brief?: boolean;
}

interface NumbersGroupProps extends GroupProps {
  /** Existing profiles reset their funds anchor when the amount changes. */
  existingProfile?: boolean;
  /** The saved business being edited. Once it has an operating schedule, the
   * schedule decides the open days and the per-month field no longer applies. */
  scheduleProfileId?: number;
  scheduleTimeZone?: string;
  /** Settings view mode: the saved values as text, not inputs. */
  readOnly?: boolean;
  /** "I'm not sure yet" for the monthly expense estimate. Omitted in view mode. */
  setExpensesUnsure?: (unsure: boolean) => void;
}

/** Same sentence on web and mobile, wherever the target would otherwise be shown. */
export const UNSURE_TARGET_COPY =
  "Record a complete month, then choose whether to use its confirmed expenses as your estimate.";

/** One saved value in a settings card's view mode; the same row My profile uses. */
export function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-b border-paper-200 py-4">
      <dt className="text-xs font-semibold text-ink-500">{label}</dt>
      <dd className="mt-1 break-words text-sm font-medium text-ink-900">{children}</dd>
    </div>
  );
}

function money(value: string) {
  return <span className="figure">{value.trim() === "" ? "Not set" : formatMoney(Number(value))}</span>;
}

function useOpenDaysThisMonth(profileId: number | undefined, timeZone: string | undefined) {
  const month = todayIso(timeZone).slice(0, 7);
  const [result, setResult] = useState<{ profileId: number; month: string; days: number | null } | null>(null);
  useEffect(() => {
    if (profileId === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    const resource = `/business-profiles/${profileId}`;
    void (async () => {
      try {
        const { data: schedule } = await api.get<OperatingScheduleEntry[]>(`${resource}/operating-schedule`, { signal });
        if (signal.aborted || !Array.isArray(schedule) || schedule.length !== 7) return;
        setResult({ profileId, month, days: null });

        const { first, last } = monthBounds(month);
        const { data } = await api.get<OperatingDayOverridePage | OperatingDayOverride[]>(`${resource}/operating-overrides`, {
          params: { from: first, to: last, pageSize: 31 },
          signal,
        });
        if (signal.aborted) return;
        const weekdays = new Map(schedule.map(({ weekday, isOpen }) => [weekday, isOpen]));
        const overrides = new Map((Array.isArray(data) ? data : data.items).map(({ date, type }) => [date, type === "OPEN"]));
        let days = 0;
        for (let day = 1; day <= Number(last.slice(-2)); day++) {
          const date = `${month}-${String(day).padStart(2, "0")}`;
          const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
          if (overrides.get(date) ?? weekdays.get(weekday)) days++;
        }
        setResult({ profileId, month, days });
      } catch {
        // Keep the weekly-schedule label when its date overrides are unavailable.
      }
    })();
    return () => controller.abort();
  }, [profileId, month]);
  return result && result.profileId === profileId && result.month === month ? result : null;
}

export function BusinessBasicsFields({
  draft,
  errors,
  update,
  compact = false,
  autoFocus = true,
  settings = false,
  brief = false,
}: Omit<GroupProps, "draft" | "update"> & {
  draft: Pick<BusinessSetupDraft, "name" | "type">;
  update: (key: "name" | "type", value: string) => void;
}) {
  /*
   * A type that is not on the list can only have come from "Other" — either
   * typed just now, or loaded from a profile created before the picker existed.
   * Deriving the initial state this way means reopening such a profile shows
   * the value in the free-text box rather than silently snapping it to the
   * first option in the list and discarding it on the next save.
   *
   * Matched case-insensitively, so a stored "Food Business" selects the list's
   * "Food business" instead of being treated as something the list has no word
   * for. See matchBusinessType.
   */
  const listed = matchBusinessType(draft.type);
  const [showCustomType, setShowCustomType] = useState(
    () => draft.type !== "" && listed === null,
  );

  return (
    <>
      <Field label="Business name" htmlFor="name" required error={errors.name}>
        <TextInput
          value={draft.name}
          onChange={(e) => update("name", e.target.value)}
          placeholder="e.g. Aling Nena Sari-Sari Store"
          maxLength={FIELD_LIMITS.businessName}
          autoFocus={autoFocus}
        />
      </Field>

      <Field
        label="Business type"
        htmlFor="type"
        required
        error={errors.type}
        hint={
          compact || brief
            ? undefined
            : settings
              ? "Choose a type, or select Other to enter your own."
              : "Helps FinSight compare you against the right kind of business."
        }
      >
        <SelectInput
          /* The canonical option, not the raw value — a stored "Food Business"
             has no matching <option> and would render the select as blank. */
          value={showCustomType ? OTHER_BUSINESS_TYPE : (listed ?? "")}
          onChange={(e) => {
            const next = e.target.value;
            if (next === OTHER_BUSINESS_TYPE) {
              setShowCustomType(true);
              // Cleared rather than kept: the box below is empty, and leaving
              // the old value in state would save a type the owner can no
              // longer see.
              update("type", "");
            } else {
              setShowCustomType(false);
              update("type", next);
            }
          }}
        >
          <option value="">Choose one…</option>
          {BUSINESS_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
          <option value={OTHER_BUSINESS_TYPE}>Other…</option>
        </SelectInput>
      </Field>

      {showCustomType ? (
        <Field label="Tell us what kind" htmlFor="customType">
          <TextInput
            value={draft.type}
            onChange={(e) => update("type", e.target.value)}
            placeholder="e.g. Tire shop, laundry, printing"
            maxLength={FIELD_LIMITS.businessType}
            autoFocus={autoFocus}
          />
        </Field>
      ) : null}
    </>
  );
}

export function BusinessOperatingDaysField({ draft, errors, update }: {
  draft: BusinessSetupDraft;
  errors: BusinessFieldErrors;
  update: (key: "operatingDays", value: string) => void;
}) {
  return (
    <Field label="Operating days per month" hint="How many days you usually open each month." required error={errors.operatingDays}>
      <TextInput
        type="number"
        inputMode="numeric"
        min={1}
        max={31}
        value={draft.operatingDays}
        onChange={(event) => update("operatingDays", event.currentTarget.value)}
        onWheel={(event) => event.currentTarget.blur()}
      />
    </Field>
  );
}

/**
 * What the two figures above actually produce, using the owner's OWN numbers.
 *
 * This preview uses the starting estimate. The active Recovery Target moves to
 * monthly expenses worked out from confirmed expenses once there are some
 * (resolveMonthlyExpenseBasisForOwnedBusiness).
 */
function DailyTargetNote({
  draft,
  compact = false,
}: {
  draft: BusinessProfileDraft;
  compact?: boolean;
}) {
  const expenses = Number(draft.expectedMonthlyExpenses);
  const days = Number(draft.operatingDays);
  const ready =
    Number.isFinite(expenses) &&
    expenses > 0 &&
    Number.isInteger(days) &&
    days > 0;

  if (draft.expensesUnsure) {
    return <InfoNote>No daily sales target yet. {UNSURE_TARGET_COPY}</InfoNote>;
  }

  if (!ready) {
    return (
      <InfoNote>
        Your starting monthly estimate divided by operating days gives the
        initial daily sales target. After you mark a past month of expenses
        complete, FinSight uses that month's confirmed expenses instead.
      </InfoNote>
    );
  }

  return (
    <InfoNote>
      <b className="font-semibold text-ink-700">Starting daily sales target:</b>{" "}
      <span className="figure font-semibold text-ink-900">
        {formatMoney(expenses / days)}
      </span>
      {compact ? (
        " per operating day."
      ) : (
        <>
          {" "}
          from <span className="figure">
            {formatMoney(expenses)}
          </span> across <span className="figure">{days}</span> open{" "}
          {days === 1 ? "day" : "days"}.
        </>
      )}
    </InfoNote>
  );
}

/**
 * The daily target, drawn as the sum it is: monthly expenses divided by open
 * days. Seeing the two inputs turn into the one output explains why the
 * screen asks for them better than a paragraph did.
 */
function TargetPreview({ draft }: { draft: BusinessProfileDraft }) {
  if (draft.expensesUnsure) {
    return <InfoNote>No daily sales target yet. {UNSURE_TARGET_COPY}</InfoNote>;
  }
  const expenses = Number(draft.expectedMonthlyExpenses);
  const days = Number(draft.operatingDays);
  const ready = expenses > 0 && Number.isInteger(days) && days > 0;
  const cells = [
    { Icon: Wallet, label: "Monthly expenses", value: expenses > 0 ? formatMoney(expenses) : null },
    { Icon: CalendarDays, label: "Open days", value: Number.isInteger(days) && days > 0 ? String(days) : null },
    { Icon: Target, label: "Daily sales target", value: ready ? formatMoney(expenses / days) : null },
  ];
  return (
    <div className="rounded-2xl border border-paper-200 bg-paper-50 p-4" aria-live="polite">
      <div className="grid grid-cols-1 items-center justify-items-stretch gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-3">
        {cells.map(({ Icon, label, value }, i) => {
          const result = i === 2;
          return (
            <div key={label} className="contents">
              {i > 0 ? (
                <span aria-hidden className="mx-auto flex h-6 w-6 items-center justify-center text-ink-500">
                  {i === 1 ? <Divide className="h-3.5 w-3.5" /> : <Equal className="h-3.5 w-3.5" />}
                </span>
              ) : null}
              <div
                className={`min-w-0 rounded-xl px-2.5 py-2.5 text-center transition-colors duration-300 sm:px-3 ${
                  result && ready ? "bg-brand-700 text-white shadow-sm" : "bg-paper ring-1 ring-paper-200"
                }`}
              >
                <Icon aria-hidden className={`mx-auto h-4 w-4 ${result && ready ? "text-brand-100" : "text-ink-500"}`} />
                <p className={`mt-1 truncate text-xs ${result && ready ? "text-brand-100" : "text-ink-600"}`}>{label}</p>
                <p
                  key={value ?? "empty"}
                  className={`figure mt-0.5 truncate text-sm font-semibold sm:text-base ${value ? "animate-fade-up" : ""} ${
                    result && ready ? "text-white" : "text-ink-900"
                  }`}
                >
                  {value ?? <span className="text-ink-600">?</span>}
                </p>
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-center text-xs text-ink-600">
        Your first target. Once a full month of records is in, FinSight uses those instead.
      </p>
    </div>
  );
}

export function BusinessNumbersFields({
  draft,
  errors,
  update,
  compact = false,
  existingProfile = false,
  settings = false,
  brief = false,
  scheduleProfileId,
  scheduleTimeZone,
  readOnly = false,
  setExpensesUnsure,
}: NumbersGroupProps) {
  // The low-estimate question is asked once per value; keeping it never changes the number.
  const [keptLow, setKeptLow] = useState<string | null>(null);
  const schedule = useOpenDaysThisMonth(scheduleProfileId, scheduleTimeZone);
  const scheduled = schedule !== null;
  const openDays = schedule?.days == null ? null : schedule;
  const scheduleHref = `/business-profiles/${scheduleProfileId}/operating-schedule`;
  if (readOnly) {
    return (
      <>
        <dl className="grid gap-x-8 sm:grid-cols-2 xl:grid-cols-1">
          <DetailRow label="Opening balance">{money(draft.availableFunds)}</DetailRow>
          <DetailRow label="Monthly expense estimate">
            {draft.expensesUnsure ? "Not sure yet" : money(draft.expectedMonthlyExpenses)}
          </DetailRow>
          <DetailRow label="Operating days">
            {scheduled ? (
              <>
                {openDays ? `${openDays.days} days open in ${monthLabel(openDays.month)}` : "From your weekly schedule"}
                {" · "}
                <Link to={scheduleHref} className="tap-inline font-semibold link-action">
                  Edit schedule
                </Link>
              </>
            ) : (
              `${draft.operatingDays} days a month`
            )}
          </DetailRow>
          <DetailRow label="Flag single expenses over">
            {draft.expensesUnsure ? "Needs a monthly estimate" : money(thresholdDisplayValue(draft))}
          </DetailRow>
        </dl>
        {scheduled ? null : <DailyTargetNote draft={draft} compact={compact} />}
      </>
    );
  }
  return (
    <>
      {/* These values are starting inputs; records can replace them in active figures. */}
      <div className={`grid gap-x-6 gap-y-4 sm:grid-cols-2 ${settings ? "xl:grid-cols-1 2xl:grid-cols-2" : ""}`}>
        <Field
          label="Opening balance"
          fillRow
          htmlFor="availableFunds"
          required
          error={errors.availableFunds}
          hint={
            brief
              ? "Cash the business has right now."
              : compact
              ? undefined
              : existingProfile
                ? "Cash on hand now. Changing it starts a new balance today."
                : "Enter the amount the business has available now. FinSight uses this as the starting point for confirmed sales and expenses."
          }
        >
          <MoneyInput
            min={0}
            inputMode="decimal"
            value={draft.availableFunds}
            onChange={(e) => update("availableFunds", e.target.value)}
            placeholder="0"
          />
        </Field>
        <Field
          label="Starting monthly expense estimate"
          fillRow
          htmlFor="expectedMonthlyExpenses"
          required
          labelInfo={
            <InfoTip title="What the monthly estimate is for" label="About the starting monthly expense estimate">
              <MonthlyEstimateGuide />
            </InfoTip>
          }
          error={errors.expectedMonthlyExpenses}
          // On the label row, not under the box: below it, fillRow pushed the
          // Opening balance box down to line up with the checkbox instead.
          wrapLabelAction
          labelAction={
            setExpensesUnsure ? (
              <div className="-my-1">
                <Checkbox label="I'm not sure yet" checked={draft.expensesUnsure} onChange={setExpensesUnsure} />
              </div>
            ) : undefined
          }
          hint={
            brief
              ? "Rent, stock, wages and bills in a normal month."
              : compact
              ? undefined
              : settings
                ? "Used until you mark a past month of expenses complete."
                : "Enter your best estimate for a normal month. FinSight uses it until you mark a past month of expenses complete."
          }
        >
          <MoneyInput
            min={0}
            inputMode="decimal"
            value={draft.expectedMonthlyExpenses}
            onChange={(e) => update("expectedMonthlyExpenses", e.target.value)}
            placeholder={draft.expensesUnsure ? "Not sure yet" : "0"}
            disabled={draft.expensesUnsure}
          />
        </Field>
      </div>
      {/* Under the row, not inside the field, so it never pushes the boxes out of line. */}
      {isVeryLowEstimate(draft) && keptLow !== draft.expectedMonthlyExpenses ? (
        <div className="flex flex-wrap items-center gap-x-2 text-xs leading-relaxed text-tone-accent" role="status">
          That&rsquo;s very low for rent, stock, wages and bills in a month. Keep it?
          <Button type="button" variant="ghost" size="sm" onClick={() => setKeptLow(draft.expectedMonthlyExpenses)}>
            Keep it
          </Button>
        </div>
      ) : null}

      <div className={`grid gap-x-6 gap-y-4 sm:grid-cols-2 ${settings ? "xl:grid-cols-1 2xl:grid-cols-2" : ""}`}>
        {scheduled ? (
          // Laid out like the field beside it (label, hint, box) so the two rows line up.
          <div className="flex flex-col">
            <p className="text-sm font-medium text-ink-800">Operating days</p>
            <p className="mt-1 text-xs leading-relaxed text-ink-500">
              From your schedule.{" "}
              <Link to={scheduleHref} className="tap-inline font-semibold link-action">
                Edit schedule
              </Link>
              {compact || settings ? null : <> Your daily sales target is spread across these days.</>}
            </p>
            <p className="mt-2 flex min-h-10 items-center rounded-xl bg-paper-50 px-3.5 py-2 text-sm text-ink-700 ring-1 ring-paper-200 sm:mt-auto">
              {openDays ? (
                <span>
                  <span className="figure font-semibold text-ink-900">{openDays.days}</span> days open in{" "}
                  {monthLabel(openDays.month)}
                </span>
              ) : (
                "From your weekly schedule"
              )}
            </p>
          </div>
        ) : (
          <Field
            label="Operating days per month"
            fillRow
            htmlFor="operatingDays"
            required
            error={errors.operatingDays}
            hint={
              brief
                ? "Days you are open in a normal month."
                : compact
                ? undefined
                : settings
                  ? "Open days in a normal month."
                  : "How many days a month the business is actually open. Used to spread your target across the days you can actually sell."
            }
          >
            <TextInput
              type="number"
              inputMode="numeric"
              min={1}
              max={31}
              value={draft.operatingDays}
              onChange={(e) => update("operatingDays", e.target.value)}
              // Same wheel guard MoneyInput carries: scrolling the page with the
              // pointer over a focused number input silently edits it. The
              // stepper arrows are kept here — unlike on the money fields they
              // step by a useful 1, and 26→27 is a real way to answer this.
              onWheel={(e) => e.currentTarget.blur()}
            />
          </Field>
        )}

        {/*
          ASKED IN PESOS, STORED AS A PERCENT — see lib/largeExpenseThreshold.ts.
          Marked optional rather than required because it is the one field here
          that is not a fact about the business: it is a setting, it has a
          sensible default, and an owner who does not know what to put should be
          able to move past it rather than stall on it.
        */}
        <Field
          label="Flag single expenses over"
          fillRow
          htmlFor="largeExpenseThresholdPesos"
          optional
          labelInfo={
            <InfoTip title="What the large-expense flag does" label="About the large-expense flag">
              <LargeExpenseThresholdGuide />
            </InfoTip>
          }
          error={errors.largeExpenseThresholdPesos}
          hint={
            brief
              ? "Bigger expenses get a second look. We suggest an amount."
              : compact
              ? undefined
              : settings
                ? "Bigger expenses get flagged for review."
                : "Expenses this big are flagged for a second look; they still count. FinSight suggests an amount from your starting monthly estimate, and you can change it anytime."
          }
        >
          <MoneyInput
            min={0}
            inputMode="decimal"
            disabled={draft.expensesUnsure}
            value={draft.expensesUnsure ? "" : thresholdDisplayValue(draft)}
            onChange={(e) =>
              update("largeExpenseThresholdPesos", e.target.value)
            }
            placeholder={draft.expensesUnsure ? "Needs a monthly estimate" : "0"}
          />
        </Field>
      </div>

      {/* Lives with the fields it is computed from, so both screens that ask
          these questions show the same answer. */}
      {/* With a schedule, the Operating days box above already says how the target is spread. */}
      {scheduled ? null : brief ? <TargetPreview draft={draft} /> : <DailyTargetNote draft={draft} compact={compact} />}
    </>
  );
}

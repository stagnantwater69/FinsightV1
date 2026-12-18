import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { todayIso } from "../lib/dates";
import { monthBounds } from "../lib/paymentCalendar";
import type { OperatingDayOverride, OperatingDayOverridePage, OperatingScheduleEntry } from "../lib/types";
import { monthLabel } from "../lib/reportingPeriod";
import { Field, SelectInput, TextInput } from "./Field";
import { FIELD_LIMITS } from "../lib/fieldLimits";
import {
  BUSINESS_TYPES,
  OTHER_BUSINESS_TYPE,
  matchBusinessType,
  type BusinessFieldErrors,
  type BusinessSetupDraft,
} from "../lib/businessProfileDraft";

interface GroupProps {
  draft: Pick<BusinessSetupDraft, "name" | "type">;
  errors: BusinessFieldErrors;
  update: (key: "name" | "type", value: string) => void;
  compact?: boolean;
  autoFocus?: boolean;
  /** Full-width profile settings; setup and compact forms retain their copy. */
  settings?: boolean;
  brief?: boolean;
}

/** One saved value in a settings card's view mode; the same row My profile uses. */
export function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-b border-paper-200 py-4">
      <dt className="text-xs font-semibold text-ink-500">{label}</dt>
      <dd className="mt-1 break-words text-sm font-medium text-ink-900">{children}</dd>
    </div>
  );
}

function useOpenDaysThisMonth(profileId: number, timeZone: string | undefined) {
  const month = todayIso(timeZone).slice(0, 7);
  const [result, setResult] = useState<{ profileId: number; month: string; days: number | null } | null>(null);
  useEffect(() => {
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
}: GroupProps) {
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

export function BusinessScheduleLink({ profileId, timeZone }: { profileId: number; timeZone?: string }) {
  const schedule = useOpenDaysThisMonth(profileId, timeZone);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 text-sm">
      <Link className="tap-inline font-semibold link-action" to={`/business-profiles/${profileId}/operating-schedule`}>
        Operating schedule
      </Link>
      {schedule?.days != null ? (
        <span className="figure text-ink-600">{schedule.days} days open in {monthLabel(schedule.month)}</span>
      ) : null}
    </div>
  );
}

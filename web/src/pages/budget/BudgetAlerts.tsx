import { useEffect, useState } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Field";
import { useToast } from "../../components/Toast";
import { api } from "../../lib/api";
import { getErrorMessage } from "../../lib/errors";
import type { BudgetAlertPreferences } from "../../lib/types";

const url = "/insights/budget/alerts";

export function BudgetAlerts({ profileId, onClose, setSaving }: {
  profileId: number; onClose: () => void; setSaving: (saving: boolean) => void;
}) {
  const toast = useToast();
  const [preferences, setPreferences] = useState<BudgetAlertPreferences | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void api.get<BudgetAlertPreferences>(url, { params: { businessProfileId: profileId }, signal })
      .then(({ data }) => { if (!signal.aborted) setPreferences(data); })
      .catch(err => { if (!signal.aborted) setError(getErrorMessage(err)); });
    return () => controller.abort();
  }, [profileId, reload]);

  async function save() {
    setBusy(true);
    setSaving(true);
    setError(null);
    try {
      await api.put(url, { businessProfileId: profileId, preferences });
      toast("Saved budget alerts");
      onClose();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
      setSaving(false);
    }
  }

  if (!preferences) return error ? (
    <div role="alert">{error} <Button variant="ghost" size="sm" onClick={() => { setError(null); setReload(n => n + 1); }}>Try again</Button></div>
  ) : <p role="status">Loading alerts…</p>;

  const thresholds = [...new Set([75, 90, 100, ...preferences.thresholds])].sort((a, b) => a - b);
  return (
    <fieldset disabled={busy} className="max-w-xl">
      <legend className="font-semibold text-ink-900">Notify me when spending reaches</legend>
      <div className="my-2 flex flex-wrap items-center gap-x-6">
        {thresholds.map(n => (
          <Checkbox key={n} label={`${n}%`} checked={preferences.thresholds.includes(n)}
            onChange={checked => setPreferences({
              ...preferences, thresholds: checked ? [...preferences.thresholds, n].sort((a, b) => a - b) : preferences.thresholds.filter(t => t !== n),
            })} />
        ))}
      </div>
      <Checkbox label="Warn me if spending could exceed the budget" checked={preferences.forecast}
        onChange={forecast => setPreferences({ ...preferences, forecast })} />
      <Checkbox label="Apply these alerts to individual categories too" checked={preferences.categories}
        onChange={categories => setPreferences({ ...preferences, categories })} />
      <Checkbox label="Notify me if upcoming bills exceed the remaining budget" checked={preferences.bills}
        onChange={bills => setPreferences({ ...preferences, bills })} />
      {preferences.thresholds.length > 3 ? <p role="alert" className="text-sm text-tone-danger">Choose up to three percentages.</p> : null}
      {error ? <p role="alert" className="mt-2 text-sm text-tone-danger">{error}</p> : null}
      <div className="mt-4 flex gap-2">
        <Button size="sm" disabled={preferences.thresholds.length > 3} onClick={() => void save()}>{busy ? "Saving…" : "Save alerts"}</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </fieldset>
  );
}

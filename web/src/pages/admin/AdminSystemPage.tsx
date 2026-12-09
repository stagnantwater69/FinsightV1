import { Button } from "../../components/Button";
import { AdminPageHeader, LoadState, StatusChip } from "./AdminApp";
import { adminApi, formatWhen, useAdminData } from "./adminApi";

/** Each queue: its waiting count, the age of the oldest waiting job, and its failures. */
const QUEUES: { label: string; count: string; age?: string; failed?: string }[] = [
  { label: "Receipt scans", count: "queuedReceiptScans", age: "oldestQueuedReceiptScanAgeSeconds" },
  { label: "CSV imports waiting", count: "pendingCsvImports", age: "oldestPendingCsvImportAgeSeconds" },
  { label: "CSV imports running", count: "processingCsvImports", age: "oldestProcessingCsvImportAgeSeconds" },
  { label: "CSV uploads staged", count: "stagedCsvUploads", age: "oldestStagedCsvUploadAgeSeconds" },
  { label: "Expense analysis", count: "queuedAnalysisJobs", age: "oldestQueuedAnalysisJobAgeSeconds", failed: "failedAnalysisJobs" },
  { label: "Receipt image clean-up", count: "queuedReceiptPurges", age: "oldestQueuedReceiptPurgeAgeSeconds", failed: "failedReceiptPurges" },
  { label: "CSV file clean-up", count: "queuedCsvSourcePurges", age: "oldestQueuedCsvSourcePurgeAgeSeconds", failed: "failedCsvSourcePurges" },
  { label: "Account deletions stalled", count: "stalledAccountDeletions" },
];

function age(seconds: number | null | undefined) {
  if (seconds == null) return "None waiting";
  if (seconds < 90) return `${seconds} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} days`;
}

export function AdminSystemPage() {
  const { data, loading, error, reload } = useAdminData(adminApi.system, "system");
  return (
    <>
      <AdminPageHeader title="System status">
        Queue depths from the database. Counts only: no job here shows whose record it is.
      </AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="space-y-4">
          <section className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-paper-200 bg-paper p-4 text-sm">
            <span className="flex items-center gap-2">
              Database <StatusChip status={data.database === "ok" ? "ACTIVE" : "SUSPENDED"} label={data.database === "ok" ? "Reachable" : "Unreachable"} />
            </span>
            <span className="text-ink-500">API up for {age(data.uptimeSeconds)}</span>
            <span className="text-ink-500">Checked {formatWhen(data.checkedAt)}</span>
            <Button type="button" variant="secondary" size="sm" className="ml-auto" onClick={reload} disabled={loading}>
              {loading ? "Checking…" : "Check again"}
            </Button>
          </section>
          {data.queues ? (
            <div className="overflow-x-auto rounded-xl border border-paper-200 bg-paper">
              <table className="w-full text-sm">
                <caption className="sr-only">Background queues</caption>
                <thead>
                  <tr className="border-b border-paper-200 text-left text-xs text-ink-500">
                    <th scope="col" className="px-4 py-2 font-semibold">Queue</th>
                    <th scope="col" className="px-4 py-2 text-right font-semibold">Waiting</th>
                    <th scope="col" className="px-4 py-2 text-right font-semibold">Oldest</th>
                    <th scope="col" className="px-4 py-2 text-right font-semibold">Failed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-paper-200">
                  {QUEUES.map((queue) => {
                    const failed = queue.failed ? (data.queues![queue.failed] ?? 0) : null;
                    const count = data.queues![queue.count] ?? 0;
                    const alarming = (failed ?? 0) > 0 || (queue.count === "stalledAccountDeletions" && count > 0);
                    return (
                      <tr key={queue.label}>
                        <th scope="row" className="px-4 py-2.5 text-left font-semibold text-ink-800">{queue.label}</th>
                        <td className={`figure px-4 py-2.5 text-right ${alarming && failed === null ? "font-bold text-tone-danger" : ""}`}>{count}</td>
                        <td className="px-4 py-2.5 text-right text-ink-500">{queue.age ? age(data.queues![queue.age]) : ""}</td>
                        <td className={`figure px-4 py-2.5 text-right ${failed ? "font-bold text-tone-danger" : "text-ink-500"}`}>{failed ?? ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p role="alert" className="text-sm text-tone-danger">Queue counts are unavailable while the database can't be reached.</p>
          )}
          <p className="text-xs text-ink-500">
            Worker heartbeats live on the server's disk and aren't visible here. A climbing "Oldest" age is the sign a worker is behind or down.
          </p>
        </div>
      ) : null}
    </>
  );
}

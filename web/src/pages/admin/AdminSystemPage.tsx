import { TriangleAlert } from "lucide-react";
import { Button } from "../../components/Button";
import { AdminPageHeader, AdminTable, LoadState, StatusChip } from "./AdminPageParts";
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

const WORKER_ALL_LANES = "receipt,csv,analysis,maintenance";

function age(seconds: number | null | undefined) {
  if (seconds == null) return "None waiting";
  if (seconds < 90) return `${seconds} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} days`;
}

export function AdminSystemPage() {
  const { data, loading, error, reload } = useAdminData(adminApi.system, "system");
  const staleWorkers = data?.workers?.filter((worker) => worker.stale) ?? [];
  return (
    <>
      <AdminPageHeader title="System status">
        Check database connectivity, queue delays, and worker check-ins.
      </AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="space-y-4">
          {data.queueWarnings.length > 0 ? (
            <section role="alert" className="admin-incident rounded-lg p-4">
              <h2 className="flex items-center gap-2 font-bold"><TriangleAlert size={17} aria-hidden /> Queues running behind</h2>
              <ul className="ml-6 mt-1 space-y-0.5">
                {data.queueWarnings.map((warning) => (
                  <li key={warning.queue}>
                    {warning.label}: oldest job waiting {age(warning.ageSeconds)}, limit {age(warning.limitSeconds)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {staleWorkers.length > 0 ? (
            <section className="admin-incident rounded-lg p-4" aria-labelledby="worker-check-in-warning">
              <h2 id="worker-check-in-warning" className="flex items-center gap-2 font-bold"><TriangleAlert size={17} aria-hidden /> Worker check-ins overdue</h2>
              <p className="ml-6 mt-1">See the last check-in time for each affected worker below.</p>
            </section>
          ) : null}
          <section aria-label="Availability" className="admin-panel flex flex-wrap items-center gap-x-6 gap-y-2 p-4">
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
            <AdminTable label="Background queues table scroll area">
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
                    const late = data.queueWarnings.some((warning) => warning.label === queue.label);
                    return (
                      <tr key={queue.label}>
                        <th scope="row" className="px-4 py-2.5 text-left font-semibold text-ink-800">{queue.label}</th>
                        <td className={`figure px-4 py-2.5 text-right ${alarming && failed === null ? "font-bold text-tone-danger" : ""}`}>{count}</td>
                        <td className={`px-4 py-2.5 text-right ${late ? "font-bold text-tone-danger" : "text-ink-500"}`}>{queue.age ? age(data.queues![queue.age]) : ""}</td>
                        <td className={`figure px-4 py-2.5 text-right ${failed ? "font-bold text-tone-danger" : "text-ink-500"}`}>{failed ?? ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </AdminTable>
          ) : (
            <p role="alert" className="text-sm text-tone-danger">Queue counts are unavailable while the database can't be reached.</p>
          )}
          {data.workers ? (
            <section className="admin-panel p-4">
              <h2 className="font-semibold text-ink-900">Workers</h2>
              {data.workers.length === 0 ? (
                <p className="mt-1 font-semibold text-tone-accent">No worker has checked in yet.</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {data.workers.map((worker) => (
                    <li key={worker.name} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-semibold text-ink-800">{worker.name === WORKER_ALL_LANES ? "All lanes" : worker.name.replaceAll(",", ", ")}</span>
                      <StatusChip status={worker.stale ? "SUSPENDED" : "ACTIVE"} label={worker.stale ? "Not checking in" : "Running"} />
                      <span className="text-ink-500">Last seen {formatWhen(worker.beatAt)}, started {formatWhen(worker.startedAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-xs text-ink-500">Each worker checks in every 30 seconds. One that misses 90 seconds has stopped or lost the database.</p>
            </section>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

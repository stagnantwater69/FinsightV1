import { prisma } from "../config/prisma";
import { countStalledAccountDeletions } from "./accountDeletion.service";
import { countStalledReceiptPurges } from "./receiptPurge.service";
import { countFailedCsvSourcePurges } from "./csvSourcePurge.service";

/**
 * The operational counters behind the readiness probe's detail and the admin
 * System page: queue depths, the age of the oldest waiting job per queue, and
 * the failures nobody is retrying. About twenty queries; counts and ages only,
 * never a row of anyone's data.
 */
export async function readinessDetail() {
  const readinessNow = new Date();
  const [
    queuedScans,
    oldestQueuedScan,
    queuedCsvImports,
    oldestQueuedCsvImport,
    pendingCsvImports,
    oldestPendingCsvImport,
    processingCsvImports,
    oldestProcessingCsvImport,
    queuedAnalysisJobs,
    oldestQueuedAnalysisJob,
    failedAnalysisJobs,
    queuedReceiptPurges,
    oldestQueuedReceiptPurge,
    failedReceiptPurges,
    queuedCsvSourcePurges,
    oldestQueuedCsvSourcePurge,
    failedCsvSourcePurges,
    stagedCsvUploads,
    oldestStagedCsvUpload,
    stalledAccountDeletions,
  ] = await Promise.all([
    prisma.receiptScan.count({ where: { processingStatus: "Processing" } }),
    prisma.receiptScan.findFirst({
      where: { processingStatus: "Processing" },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    prisma.cSVImportBatch.count({ where: { processingStatus: { in: ["PENDING", "PROCESSING"] } } }),
    prisma.cSVImportBatch.findFirst({
      where: { processingStatus: { in: ["PENDING", "PROCESSING"] } },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    prisma.cSVImportBatch.count({
      where: { processingStatus: "PENDING", nextAttemptAt: { lte: readinessNow } },
    }),
    prisma.cSVImportBatch.findFirst({
      where: { processingStatus: "PENDING", nextAttemptAt: { lte: readinessNow } },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    prisma.cSVImportBatch.count({ where: { processingStatus: "PROCESSING" } }),
    prisma.cSVImportBatch.findFirst({
      where: { processingStatus: "PROCESSING" },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    prisma.analysisJob.count({ where: { status: { in: ["PENDING", "PROCESSING"] } } }),
    prisma.analysisJob.findFirst({
      where: { status: { in: ["PENDING", "PROCESSING"] } },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    prisma.analysisJob.count({ where: { status: "FAILED" } }),
    prisma.receiptPurgeJob.count({ where: { status: { in: ["PENDING", "PROCESSING", "RETRY"] } } }),
    prisma.receiptPurgeJob.findFirst({
      where: { status: { in: ["PENDING", "PROCESSING", "RETRY"] } },
      orderBy: { requestedAt: "asc" },
      select: { requestedAt: true },
    }),
    countStalledReceiptPurges(),
    prisma.cSVSourcePurgeJob.count({ where: { status: { in: ["PENDING", "PROCESSING", "RETRY"] } } }),
    prisma.cSVSourcePurgeJob.findFirst({
      where: { status: { in: ["PENDING", "PROCESSING", "RETRY"] } },
      orderBy: { requestedAt: "asc" },
      select: { requestedAt: true },
    }),
    countFailedCsvSourcePurges(),
    prisma.cSVImportBatch.count({ where: { processingStatus: { in: ["STAGING", "STAGED"] } } }),
    prisma.cSVImportBatch.findFirst({
      where: { processingStatus: { in: ["STAGING", "STAGED"] } },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    // Surfaced because a deletion that has exhausted its retries is a data
    // obligation nobody is working on. It is quiet by design — the owner was
    // already told their account was gone — so it needs somewhere to be loud.
    countStalledAccountDeletions(),
  ]);
  // Age of the oldest job still waiting on a worker, per queue — a coarse
  // backlog signal that doesn't need a dashboard: if this climbs, the
  // worker process is behind or down.
  const ageSeconds = (row: { createdAt: Date } | null): number | null =>
    row ? Math.max(0, Math.floor((Date.now() - row.createdAt.getTime()) / 1000)) : null;
  const requestedAgeSeconds = (row: { requestedAt: Date } | null): number | null =>
    row ? Math.max(0, Math.floor((Date.now() - row.requestedAt.getTime()) / 1000)) : null;
  return {
    queuedReceiptScans: queuedScans,
    oldestQueuedReceiptScanAgeSeconds: ageSeconds(oldestQueuedScan),
    queuedCsvImports,
    oldestQueuedCsvImportAgeSeconds: ageSeconds(oldestQueuedCsvImport),
    pendingCsvImports,
    oldestPendingCsvImportAgeSeconds: ageSeconds(oldestPendingCsvImport),
    processingCsvImports,
    oldestProcessingCsvImportAgeSeconds: ageSeconds(oldestProcessingCsvImport),
    queuedAnalysisJobs,
    oldestQueuedAnalysisJobAgeSeconds: ageSeconds(oldestQueuedAnalysisJob),
    failedAnalysisJobs,
    queuedReceiptPurges,
    oldestQueuedReceiptPurgeAgeSeconds: requestedAgeSeconds(oldestQueuedReceiptPurge),
    failedReceiptPurges,
    queuedCsvSourcePurges,
    oldestQueuedCsvSourcePurgeAgeSeconds: requestedAgeSeconds(oldestQueuedCsvSourcePurge),
    failedCsvSourcePurges,
    stagedCsvUploads,
    oldestStagedCsvUploadAgeSeconds: ageSeconds(oldestStagedCsvUpload),
    stalledAccountDeletions,
  };
}

export type ReadinessDetail = Awaited<ReturnType<typeof readinessDetail>>;

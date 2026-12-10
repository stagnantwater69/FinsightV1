import { prisma } from "../config/prisma";
import { RECORDED_SECURITY_EVENTS } from "../lib/securityLog";
import type { ReadinessDetail } from "./systemStatus.service";

export const WORKER_HEARTBEAT_INTERVAL_MS = 30_000;
/** Three missed beats. */
export const WORKER_HEARTBEAT_STALE_MS = 90_000;
const WORKER_HEARTBEAT_RETENTION_DAYS = 7;
export const SECURITY_EVENT_RETENTION_DAYS = 90;
const SECURITY_EVENT_WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;

/** How old the oldest waiting job in each queue may get before the System page warns. */
export const QUEUE_AGE_LIMITS = [
  { queue: "receiptScans", label: "Receipt scans", field: "oldestQueuedReceiptScanAgeSeconds", limitSeconds: 5 * 60 },
  { queue: "csvWaiting", label: "CSV imports waiting", field: "oldestPendingCsvImportAgeSeconds", limitSeconds: 10 * 60 },
  { queue: "csvRunning", label: "CSV imports running", field: "oldestProcessingCsvImportAgeSeconds", limitSeconds: 30 * 60 },
  { queue: "analysis", label: "Expense analysis", field: "oldestQueuedAnalysisJobAgeSeconds", limitSeconds: 10 * 60 },
  { queue: "receiptPurges", label: "Receipt image clean-up", field: "oldestQueuedReceiptPurgeAgeSeconds", limitSeconds: 60 * 60 },
  { queue: "csvSourcePurges", label: "CSV file clean-up", field: "oldestQueuedCsvSourcePurgeAgeSeconds", limitSeconds: 60 * 60 },
] as const satisfies readonly { queue: string; label: string; field: keyof ReadinessDetail; limitSeconds: number }[];

export function queueWarnings(queues: ReadinessDetail) {
  return QUEUE_AGE_LIMITS.flatMap(({ queue, label, field, limitSeconds }) => {
    const ageSeconds = queues[field];
    return ageSeconds !== null && ageSeconds > limitSeconds ? [{ queue, label, ageSeconds, limitSeconds }] : [];
  });
}

export async function beatWorker(name: string, startedAt: Date, now = new Date()): Promise<void> {
  await prisma.workerHeartbeat.upsert({
    where: { name },
    create: { name, startedAt, beatAt: now },
    update: { startedAt, beatAt: now },
  });
}

export async function workerHeartbeats(now = new Date()) {
  const rows = await prisma.workerHeartbeat.findMany({
    orderBy: { name: "asc" },
    select: { name: true, startedAt: true, beatAt: true },
  });
  return rows.map((row) => ({ ...row, stale: now.getTime() - row.beatAt.getTime() > WORKER_HEARTBEAT_STALE_MS }));
}

/** Last 7 days, one entry per recorded event type, zeros included. */
export async function securityEventCounts(now = new Date()) {
  const since = new Date(now.getTime() - SECURITY_EVENT_WINDOW_DAYS * DAY_MS);
  const groups = await prisma.securityEventRecord.groupBy({
    by: ["event"],
    where: { createdAt: { gte: since } },
    _count: { _all: true },
  });
  const counted = new Map(groups.map((group) => [group.event, group._count._all]));
  return {
    since: since.toISOString(),
    counts: RECORDED_SECURITY_EVENTS.map((event) => ({ event, count: counted.get(event) ?? 0 })),
  };
}

export async function sweepMonitoring(now = new Date()) {
  const [heartbeats, securityEvents] = await Promise.all([
    prisma.workerHeartbeat.deleteMany({
      where: { beatAt: { lt: new Date(now.getTime() - WORKER_HEARTBEAT_RETENTION_DAYS * DAY_MS) } },
    }),
    prisma.securityEventRecord.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - SECURITY_EVENT_RETENTION_DAYS * DAY_MS) } },
    }),
  ]);
  return { heartbeats: heartbeats.count, securityEvents: securityEvents.count };
}

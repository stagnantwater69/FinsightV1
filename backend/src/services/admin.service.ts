import { AccountStatus, Prisma, UserRole } from "@prisma/client";
import { prisma } from "../config/prisma";
import { supabaseAdmin } from "../config/supabase";
import { ApiError } from "../lib/apiError";
import { securityEvent } from "../lib/securityLog";
import { REFUSED_IN_TRANSACTION, transition } from "./accountLifecycle.service";
import { queueWarnings, workerHeartbeats } from "./monitoring.service";
import { readinessDetail } from "./systemStatus.service";

/*
 * THE PRIVACY BOUNDARY. Everything the admin portal can learn about an account
 * is in ACCOUNT_SELECT, plus a count of business profiles and the audit rows
 * about the account. Nothing in this file reads an owner's books (records,
 * receipts, chats, profile names), and every query names its columns: never
 * select a whole User row here, or the next column added to User leaks.
 * tests/contract/adminResponses.test.ts holds the allowlist this must match.
 */
const ACCOUNT_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  status: true,
  role: true,
  createdAt: true,
  _count: { select: { businessProfiles: true } },
} satisfies Prisma.UserSelect;

type AccountRow = Prisma.UserGetPayload<{ select: typeof ACCOUNT_SELECT }>;

function toAccount({ _count, ...row }: AccountRow) {
  return { ...row, businessProfileCount: _count.businessProfiles };
}

const ACTOR_SELECT = { id: true, firstName: true, lastName: true, email: true } satisfies Prisma.UserSelect;

/** One lock for every change to who is an active admin, so two can never both remove the last one. */
const ADMIN_ROSTER_LOCK = 724_310_001;

export const PAGE_SIZE = 25;

async function lockAdminRoster(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_ROSTER_LOCK})`;
}

function lastAdminRefusal() {
  return new ApiError(409, "This is the only active administrator. Make someone else an administrator first.", {
    code: REFUSED_IN_TRANSACTION,
  });
}

/** Active admins other than `exceptUserId`, read after taking the roster lock. */
async function otherActiveAdmins(client: Prisma.TransactionClient, exceptUserId: number) {
  return client.user.count({ where: { role: UserRole.ADMIN, status: AccountStatus.ACTIVE, id: { not: exceptUserId } } });
}

interface AuditEntry {
  actorId: number | null;
  action: string;
  targetType: string;
  targetId: string;
  reason: string;
  requestId?: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
}

/** Writes one ledger row. Pass the transaction of the action it records, never the bare client. */
export function writeAudit(tx: Prisma.TransactionClient, entry: AuditEntry) {
  return tx.adminAuditLog.create({ data: entry });
}

async function withActors<T extends { actorId: number | null }>(rows: T[]) {
  const ids = [...new Set(rows.map((row) => row.actorId).filter((id): id is number => id !== null))];
  const actors = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: ACTOR_SELECT }) : [];
  const byId = new Map(actors.map((actor) => [actor.id, actor]));
  return rows.map((row) => ({ ...row, actor: row.actorId === null ? null : (byId.get(row.actorId) ?? null) }));
}

const AUDIT_SELECT = {
  id: true,
  actorId: true,
  action: true,
  targetType: true,
  targetId: true,
  reason: true,
  requestId: true,
  before: true,
  after: true,
  createdAt: true,
} satisfies Prisma.AdminAuditLogSelect;

const WEEKS_SHOWN = 8;
const WEEK_MS = 7 * 24 * 60 * 60_000;

export async function overview() {
  const since = new Date(Date.now() - WEEKS_SHOWN * WEEK_MS);
  const [byStatus, admins, signUps, recent] = await Promise.all([
    prisma.user.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.user.count({ where: { role: UserRole.ADMIN } }),
    prisma.user.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true } }),
    prisma.adminAuditLog.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 5, select: AUDIT_SELECT }),
  ]);

  const statusCounts = Object.fromEntries(Object.values(AccountStatus).map((status) => [status, 0])) as Record<AccountStatus, number>;
  for (const row of byStatus) statusCounts[row.status] = row._count._all;

  // Rolling seven-day buckets ending now, oldest first, so "this week" is always the last seven days.
  const now = Date.now();
  const weeklySignUps = Array.from({ length: WEEKS_SHOWN }, (_, index) => ({
    weekStart: new Date(now - (WEEKS_SHOWN - index) * WEEK_MS).toISOString(),
    count: 0,
  }));
  for (const { createdAt } of signUps) {
    const bucket = WEEKS_SHOWN - 1 - Math.floor((now - createdAt.getTime()) / WEEK_MS);
    if (bucket >= 0 && bucket < WEEKS_SHOWN) weeklySignUps[bucket]!.count += 1;
  }

  return {
    totalAccounts: Object.values(statusCounts).reduce((sum, count) => sum + count, 0),
    statusCounts,
    admins,
    weeklySignUps,
    recentActions: await withActors(recent),
  };
}

export type UserSort = "newest" | "oldest" | "name";

const USER_ORDER: Record<UserSort, Prisma.UserOrderByWithRelationInput[]> = {
  newest: [{ createdAt: "desc" }, { id: "desc" }],
  oldest: [{ createdAt: "asc" }, { id: "asc" }],
  name: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
};

export async function listUsers(query: { q?: string; status?: AccountStatus; sort: UserSort; cursor?: number }) {
  const q = query.q?.trim();
  const where: Prisma.UserWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(q
      ? {
          OR: [
            { email: { contains: q, mode: "insensitive" } },
            { firstName: { contains: q, mode: "insensitive" } },
            { lastName: { contains: q, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const rows = await prisma.user.findMany({
    where,
    orderBy: USER_ORDER[query.sort],
    take: PAGE_SIZE + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    select: ACCOUNT_SELECT,
  });
  const page = rows.slice(0, PAGE_SIZE);
  return { users: page.map(toAccount), nextCursor: rows.length > PAGE_SIZE ? page.at(-1)!.id : null };
}

/** "google", "email", or both, from the identities Supabase holds. Never the identities themselves. */
async function signInMethods(authId: string): Promise<string[] | null> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(authId);
  if (error || !data.user) return null;
  const methods = new Set((data.user.identities ?? []).map((identity) => identity.provider));
  if (data.user.app_metadata?.finsight_has_password === true) methods.add("email");
  return [...methods].filter((method) => method === "email" || method === "google").sort();
}

export async function getUser(id: number) {
  const row = await prisma.user.findUnique({ where: { id }, select: { ...ACCOUNT_SELECT, authId: true } });
  if (!row) throw new ApiError(404, "No account with that id.");
  const { authId, ...account } = row;
  const [methods, history] = await Promise.all([
    signInMethods(authId),
    prisma.adminAuditLog.findMany({
      where: { targetType: "user", targetId: String(id) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      select: AUDIT_SELECT,
    }),
  ]);
  return { ...toAccount(account), signInMethods: methods, history: await withActors(history) };
}

export async function changeUserStatus(input: {
  actorId: number;
  userId: number;
  status: "ACTIVE" | "SUSPENDED";
  reason: string;
  requestId?: string;
}) {
  const target = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, authId: true, status: true, role: true },
  });
  if (!target) throw new ApiError(404, "No account with that id.");
  if (target.id === input.actorId) throw new ApiError(409, "You can't change the status of your own account.");
  if (target.status === input.status) throw new ApiError(409, `This account is already ${input.status.toLowerCase()}.`);
  const from = input.status === "SUSPENDED" ? AccountStatus.ACTIVE : AccountStatus.SUSPENDED;
  if (target.status !== from) {
    throw new ApiError(409, "Only active accounts can be suspended, and only suspended accounts can be reactivated.");
  }
  const removesAdmin = target.role === UserRole.ADMIN && input.status === "SUSPENDED";
  // Checked here too so the common case is refused before the identity is banned.
  if (removesAdmin && (await otherActiveAdmins(prisma, target.id)) === 0) throw lastAdminRefusal();

  await transition(target, input.status, {
    reason: `admin ${input.actorId}`,
    inTransaction: async (tx, updated) => {
      // Decided from the row as it is now, under the lock: the role may have changed since it was read above.
      if (input.status === "SUSPENDED") {
        await lockAdminRoster(tx);
        if (updated.role === UserRole.ADMIN && (await otherActiveAdmins(tx, target.id)) === 0) throw lastAdminRefusal();
      }
      await writeAudit(tx, {
        actorId: input.actorId,
        action: "user.status_changed",
        targetType: "user",
        targetId: String(target.id),
        reason: input.reason,
        requestId: input.requestId,
        before: { status: target.status },
        after: { status: input.status },
      });
    },
  });
  return getUser(target.id);
}

/** For scripts/grant-admin.ts: the only way a role changes. */
export async function setUserRole(email: string, role: UserRole, reason: string) {
  const result = await prisma.$transaction(async (tx) => {
    // Row lock first, roster lock second: the same order as a suspension, so the two cannot deadlock.
    const [locked] = await tx.$queryRaw<{ id: number }[]>`
      SELECT "User_ID" AS id FROM "User" WHERE "User_Email" = ${email.trim().toLowerCase()} FOR UPDATE`;
    if (!locked) throw new ApiError(404, `No FinSight account uses ${email}.`);
    await lockAdminRoster(tx);
    const user = await tx.user.findUniqueOrThrow({
      where: { id: locked.id },
      select: { id: true, role: true, status: true, _count: { select: { businessProfiles: true } } },
    });
    if (user.role === role) return { userId: user.id, changed: false };
    // Administrator accounts never hold business data; the owner app refuses them (requireOwner).
    if (role === UserRole.ADMIN && user._count.businessProfiles > 0) {
      throw new ApiError(409, "This account has businesses. Administrators use a separate account with no business data.");
    }
    if (role === UserRole.OWNER && user.status === AccountStatus.ACTIVE && (await otherActiveAdmins(tx, user.id)) === 0) {
      throw lastAdminRefusal();
    }
    await tx.user.update({ where: { id: user.id }, data: { role } });
    await writeAudit(tx, {
      actorId: null,
      action: "user.role_changed",
      targetType: "user",
      targetId: String(user.id),
      reason,
      before: { role: user.role },
      after: { role },
    });
    return { userId: user.id, changed: true };
  });
  if (result.changed) securityEvent("admin.role_changed", { userId: result.userId, role });
  return result;
}

export async function listAuditLog(query: { action?: string; q?: string; cursor?: number }) {
  const q = query.q?.trim();
  const rows = await prisma.adminAuditLog.findMany({
    where: {
      ...(query.action ? { action: query.action } : {}),
      ...(q
        ? { OR: [{ reason: { contains: q, mode: "insensitive" } }, { targetId: q }, { requestId: q }] }
        : {}),
      ...(query.cursor ? { id: { lt: query.cursor } } : {}),
    },
    orderBy: { id: "desc" },
    take: PAGE_SIZE + 1,
    select: AUDIT_SELECT,
  });
  const page = rows.slice(0, PAGE_SIZE);
  return { entries: await withActors(page), nextCursor: rows.length > PAGE_SIZE ? page.at(-1)!.id : null };
}

export async function systemStatus() {
  let database: "ok" | "unavailable" = "ok";
  let queues: Awaited<ReturnType<typeof readinessDetail>> | null = null;
  let workers: Awaited<ReturnType<typeof workerHeartbeats>> | null = null;
  try {
    [queues, workers] = await Promise.all([readinessDetail(), workerHeartbeats()]);
  } catch {
    database = "unavailable";
  }
  return {
    database,
    uptimeSeconds: Math.floor(process.uptime()),
    checkedAt: new Date().toISOString(),
    queues,
    queueWarnings: queues ? queueWarnings(queues) : [],
    workers,
  };
}

/** Number of verified TOTP factors, or null when Supabase could not be asked. */
async function totpFactorCount(authId: string): Promise<number | null> {
  const { data, error } = await supabaseAdmin.auth.admin.mfa.listFactors({ userId: authId });
  if (error || !data) return null;
  return data.factors.filter((factor) => factor.factor_type === "totp" && factor.status === "verified").length;
}

export async function listAdmins() {
  const admins = await prisma.user.findMany({
    where: { role: UserRole.ADMIN },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, firstName: true, lastName: true, email: true, status: true, createdAt: true, authId: true },
  });
  return Promise.all(
    admins.map(async ({ authId, ...admin }) => ({ ...admin, totpFactors: await totpFactorCount(authId) })),
  );
}

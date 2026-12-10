import { Prisma, SupportTicketCategory, SupportTicketStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { writeAudit } from "./admin.service";

const DAY_MS = 86_400_000;
export const SUPPORT_RETENTION_DAYS = 180;
const ADMIN_PAGE_SIZE = 25;
const OWNER_TICKETS_SHOWN = 50;
const MESSAGES_SHOWN = 200;

/*
 * Owner support threads. A ticket belongs to a user, not a business, and every owner
 * query names the user in its where clause, so another owner's ticket is a plain 404.
 * Admin responses use explicit selects; audit rows record ids and status, never the text.
 */

const MESSAGE_SELECT = { id: true, fromAdmin: true, body: true, readAt: true, createdAt: true } satisfies Prisma.SupportMessageSelect;

const TICKET_SELECT = {
  id: true,
  subject: true,
  category: true,
  status: true,
  lastMessageAt: true,
  resolvedAt: true,
  createdAt: true,
} satisfies Prisma.SupportTicketSelect;

const OWNER_SELECT = { id: true, firstName: true, lastName: true, email: true } satisfies Prisma.UserSelect;

const notFound = () => new ApiError(404, "No support request with that id.");

function unreadFrom(fromAdmin: boolean) {
  return { messages: { where: { fromAdmin, readAt: null } } };
}

function withUnread<T extends { _count: { messages: number } }>(row: T) {
  const { _count, ...rest } = row;
  return { ...rest, unread: _count.messages };
}

/* ------------------------------------------------------------------ owner */

export async function listOwnTickets(userId: number) {
  const rows = await prisma.supportTicket.findMany({
    where: { userId },
    orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
    take: OWNER_TICKETS_SHOWN,
    select: { ...TICKET_SELECT, _count: { select: unreadFrom(true) } },
  });
  return rows.map(withUnread);
}

export async function createTicket(userId: number, input: { subject: string; category: SupportTicketCategory; body: string }) {
  const ticket = await prisma.supportTicket.create({
    data: { userId, subject: input.subject, category: input.category, messages: { create: { fromAdmin: false, body: input.body } } },
    select: { id: true },
  });
  return getOwnTicket(userId, ticket.id);
}

export async function getOwnTicket(userId: number, ticketId: number) {
  const ticket = await prisma.supportTicket.findFirst({
    where: { id: ticketId, userId },
    select: { ...TICKET_SELECT, messages: { orderBy: { id: "asc" }, take: MESSAGES_SHOWN, select: MESSAGE_SELECT } },
  });
  if (!ticket) throw notFound();
  return ticket;
}

/** An owner's reply reopens a resolved ticket. */
export async function addOwnMessage(userId: number, ticketId: number, body: string) {
  await prisma.$transaction(async (tx) => {
    const updated = await tx.supportTicket.updateMany({
      where: { id: ticketId, userId },
      data: { lastMessageAt: new Date(), status: SupportTicketStatus.OPEN, resolvedAt: null },
    });
    if (updated.count === 0) throw notFound();
    await tx.supportMessage.create({ data: { ticketId, fromAdmin: false, body } });
  });
  return getOwnTicket(userId, ticketId);
}

/** Marks admin replies read up to the last one the owner saw, so a reply arriving meanwhile stays unread. */
export async function markOwnRead(userId: number, ticketId: number, upTo: number) {
  const { count } = await prisma.supportMessage.updateMany({
    where: { ticketId, ticket: { userId }, fromAdmin: true, readAt: null, id: { lte: upTo } },
    data: { readAt: new Date() },
  });
  return { marked: count };
}

export async function ownSummary(userId: number) {
  const unread = await prisma.supportMessage.count({ where: { fromAdmin: true, readAt: null, ticket: { userId } } });
  return { unread };
}

/* ------------------------------------------------------------------ admin */

export async function listTickets(query: { status?: SupportTicketStatus; cursor?: number }) {
  const rows = await prisma.supportTicket.findMany({
    where: { status: query.status, ...(query.cursor ? { id: { lt: query.cursor } } : {}) },
    orderBy: { id: "desc" },
    take: ADMIN_PAGE_SIZE + 1,
    select: { ...TICKET_SELECT, user: { select: OWNER_SELECT }, _count: { select: unreadFrom(false) } },
  });
  const page = rows.slice(0, ADMIN_PAGE_SIZE);
  return { tickets: page.map(withUnread), nextCursor: rows.length > ADMIN_PAGE_SIZE ? page.at(-1)!.id : null };
}

export async function getTicket(ticketId: number) {
  const ticket = await prisma.supportTicket.findUnique({
    where: { id: ticketId },
    select: {
      ...TICKET_SELECT,
      user: { select: OWNER_SELECT },
      messages: { orderBy: { id: "asc" }, take: MESSAGES_SHOWN, select: MESSAGE_SELECT },
    },
  });
  if (!ticket) throw notFound();
  return ticket;
}

export async function reply(input: { actorId: number; ticketId: number; body: string; requestId?: string }) {
  await prisma.$transaction(async (tx) => {
    const updated = await tx.supportTicket.updateMany({ where: { id: input.ticketId }, data: { lastMessageAt: new Date() } });
    if (updated.count === 0) throw notFound();
    const message = await tx.supportMessage.create({ data: { ticketId: input.ticketId, fromAdmin: true, body: input.body }, select: { id: true } });
    await writeAudit(tx, {
      actorId: input.actorId,
      action: "support.replied",
      targetType: "support_ticket",
      targetId: String(input.ticketId),
      reason: "Replied to a support request",
      requestId: input.requestId,
      after: { messageId: message.id },
    });
  });
  return getTicket(input.ticketId);
}

export async function setStatus(input: { actorId: number; ticketId: number; status: SupportTicketStatus; requestId?: string }) {
  await prisma.$transaction(async (tx) => {
    const resolving = input.status === SupportTicketStatus.RESOLVED;
    const updated = await tx.supportTicket.updateMany({
      where: { id: input.ticketId, status: resolving ? SupportTicketStatus.OPEN : SupportTicketStatus.RESOLVED },
      data: { status: input.status, resolvedAt: resolving ? new Date() : null },
    });
    if (updated.count === 0) {
      if (!(await tx.supportTicket.count({ where: { id: input.ticketId } }))) throw notFound();
      return; // already in that state: nothing to record
    }
    await writeAudit(tx, {
      actorId: input.actorId,
      action: resolving ? "support.resolved" : "support.reopened",
      targetType: "support_ticket",
      targetId: String(input.ticketId),
      reason: resolving ? "Marked resolved" : "Reopened",
      requestId: input.requestId,
      before: { status: resolving ? SupportTicketStatus.OPEN : SupportTicketStatus.RESOLVED },
      after: { status: input.status },
    });
  });
  return getTicket(input.ticketId);
}

export async function markRead(ticketId: number, upTo: number) {
  const { count } = await prisma.supportMessage.updateMany({
    where: { ticketId, fromAdmin: false, readAt: null, id: { lte: upTo } },
    data: { readAt: new Date() },
  });
  return { marked: count };
}

export async function supportSummary() {
  const [open, unread] = await Promise.all([
    prisma.supportTicket.count({ where: { status: SupportTicketStatus.OPEN } }),
    prisma.supportMessage.count({ where: { fromAdmin: false, readAt: null } }),
  ]);
  return { open, unread };
}

/** Resolved tickets go 180 days after resolution; open ones stay. Account deletion cascades on its own. */
export async function sweepResolvedTickets(now: Date = new Date(), batch = 200) {
  const cutoff = new Date(now.getTime() - SUPPORT_RETENTION_DAYS * DAY_MS);
  const due = await prisma.supportTicket.findMany({
    where: { status: SupportTicketStatus.RESOLVED, resolvedAt: { lt: cutoff } },
    orderBy: { id: "asc" },
    take: batch,
    select: { id: true },
  });
  if (due.length === 0) return { deleted: 0 };
  // Re-checked in the delete, so a ticket reopened since the read above is kept.
  const { count } = await prisma.supportTicket.deleteMany({
    where: { id: { in: due.map((row) => row.id) }, status: SupportTicketStatus.RESOLVED, resolvedAt: { lt: cutoff } },
  });
  return { deleted: count };
}

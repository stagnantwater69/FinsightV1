import { chatBoundary } from "./chatRouting.service";
import { checkCurrentSelection, currentChatScope } from "../middleware/chatScope.middleware";
import { ChatSendRequestStatus, Prisma, UsageFeature, type ChatMessage, type ChatSendRequest, type Conversation } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../middleware/error.middleware";
import { requireOwnedBusinessProfile } from "../lib/ownership";
import { dateCursorScope, datePageSize, decodeDateCursor, finishDatePage, invalidDateCursor, type DatePageInput } from "../lib/datePagination";
import { chatSendIdentity, chatSendKeyHash, checkChatSendReplay, claimChatSendRequest, completeChatSendRequest, deletedChatSend, findChatSendRequest, resolveChatSendFailure, storedChatSendError, type ChatSendError, type ChatSendIdentity } from "../lib/chatSendRequest";
import { buildModuleContext, type ChatFocus, type InteractionModule } from "./aiContext.service";
import { logger } from "../config/logger";
import { askFinSight, HISTORY_TURNS_FOR_CONTEXT, planLookups, truncateAnswer, type ConversationTurn } from "./ai.service";
import { groundAnswer, type AnswerMetadata } from "./aiAnswer.service";
import type { ReductionOpportunity } from "./reductionOpportunity.service";
import { MONTH_KEY_PATTERN, type PeriodSelection } from "../lib/reportingPeriod";
import { PLAN_LIMIT_REACHED, reserveUsageNow, settleUsage, settleUsageNow, type UsageOutcome } from "./usage.service";

/*
 * Named chat threads for the web AI Chat page.
 *
 * Deliberately a separate service from ai.service's askAndRecord rather than a
 * flag on it: that path is the per-module append-only log mobile still reads
 * byte-for-byte, and threading a "which conversation is this" parameter through
 * it would put the two lifetimes in one function. What IS shared is everything
 * that matters — the model call (askFinSight), the context builder
 * (buildModuleContext), the number of turns replayed and the truncation guard
 * are imported from ai.service, not re-implemented here.
 *
 * OWNERSHIP: every read and write below is scoped to the authenticated userId
 * AND validated against the business profile, exactly as ai.service.getHistory
 * does. Another owner's conversation id is a 404 — never a 403 with a body,
 * which would confirm the row exists.
 */

/** Matches Conversation_Title VARCHAR(120). */
export const TITLE_MAX_LENGTH = 120;

/**
 * Matches Message_Content VARCHAR(2000).
 *
 * Wider than AIInteraction's 1000 because one column now holds both halves of
 * an exchange. Questions are capped at 500 by the zod schema before they reach
 * here; answers come from a model that cannot be told "no", so they get the
 * same sentence-boundary truncation the module log applies.
 */
export const MESSAGE_MAX_LENGTH = 2000;

/** Default page size for the sidebar list. */
const DEFAULT_LIST_LIMIT = 50;

export interface ConversationSummaryDTO {
  id: number;
  title: string;
  originModule: string;
  createdAt: Date;
  lastMessageAt: Date;
}

export interface ChatMessageDTO {
  id: number;
  role: string;
  content: string;
  createdAt: Date;
  /** Assistant replies only; null on user messages and on replies stored before it existed. */
  metadata: AnswerMetadata | null;
  feedback: "up" | "down" | null;
  /** Assistant rows only: the user message this answers. Null on user messages and unpaired legacy answers. */
  replyToId: number | null;
  /** 1-based position among this question's answers, oldest first. 1 on user messages. */
  versionIndex: number;
  versionCount: number;
  /** Every answer to the same question, oldest first, including this one. Only when versionCount > 1. */
  versions?: ChatMessageVersionDTO[];
}

export interface ChatMessageVersionDTO {
  id: number;
  content: string;
  createdAt: Date;
  metadata: AnswerMetadata | null;
  feedback: "up" | "down" | null;
}

/** Answers per question, counting the first. */
export const VERSION_CAP = 5;

export interface ChatRegenerateResult {
  kind: "regenerate";
  conversation: ConversationSummaryDTO;
  replyToId: number;
  /** The new active version, with versionIndex = versionCount and versions inline. */
  assistantMessage: ChatMessageDTO;
  provider: "gemini" | "openrouter" | "unavailable" | "local";
  detectedAmount: number | null;
}

export interface ChatVersionSwitchResult {
  replyToId: number;
  activeMessageId: number;
  versionIndex: number;
  versionCount: number;
}

type StoredChatResult = ChatSendResult | ChatRegenerateResult;

export interface ChatSendResult {
  conversation: ConversationSummaryDTO;
  userMessage: ChatMessageDTO;
  assistantMessage: ChatMessageDTO;
  provider: "gemini" | "openrouter" | "unavailable" | "local";
  detectedAmount: number | null;
}

export interface ChatSendStatusDTO {
  status: "PROCESSING" | "COMPLETE" | "FAILED" | "DELETED";
  result: StoredChatResult | null;
  error: ChatSendError | null;
  createdAt: Date;
  completedAt: Date | null;
}

function restoredMessage(message: ChatMessageDTO): ChatMessageDTO {
  return {
    ...message,
    createdAt: new Date(String(message.createdAt)),
    ...(message.versions
      ? { versions: message.versions.map((version) => ({ ...version, createdAt: new Date(String(version.createdAt)) })) }
      : {}),
  };
}

function restoredChatSendResult(request: ChatSendRequest): StoredChatResult {
  const stored = request.response as unknown as StoredChatResult;
  const conversation = {
    ...stored.conversation,
    createdAt: new Date(String(stored.conversation.createdAt)),
    lastMessageAt: new Date(String(stored.conversation.lastMessageAt)),
  };
  const assistantMessage = restoredMessage(stored.assistantMessage);
  if ("kind" in stored) return { ...stored, conversation, assistantMessage };
  return { ...stored, conversation, userMessage: restoredMessage(stored.userMessage), assistantMessage };
}

// The kind is part of the input hash, so a key only ever replays the result type it was stored with.
function replayChatSend<T extends StoredChatResult>(request: ChatSendRequest, identity: ChatSendIdentity): T {
  checkChatSendReplay(request, identity);
  return restoredChatSendResult(request) as T;
}

// Claim the send before doing any work, but charge only if local routing
// cannot answer. The planner, answer and correction share one reservation.
type AnswerProvider = "gemini" | "openrouter" | "unavailable" | "local";

interface ChatCredit {
  reservationId?: number;
  answeredBy: AnswerProvider | null;
  reserve: () => Promise<void>;
}

async function beginChatSend(
  userId: number,
  action: "chat.create" | "chat.append" | "chat.regenerate",
  identity: ChatSendIdentity | undefined,
  conversationId?: number,
) {
  const concurrent = identity ? await claimChatSendRequest(identity, conversationId) : null;
  const credit: ChatCredit = {
    answeredBy: null,
    async reserve() {
      if (credit.reservationId !== undefined) return;
      const reservation = await reserveUsageNow({
        userId, feature: UsageFeature.AI_CREDIT, action,
        ...(identity && { key: identity.keyHash, input: identity.inputHash }),
      });
      credit.reservationId = reservation.id;
    },
  };
  return { credit, concurrent };
}

function answerOutcome(provider: AnswerProvider): [UsageOutcome, string] {
  return provider === "unavailable" || provider === "local" ? ["refund", "provider-unavailable"] : ["commit", "answered"];
}

/** Inside the transaction that saves the answer. */
function settleChatCredit(tx: Prisma.TransactionClient, credit: ChatCredit, provider: AnswerProvider) {
  if (credit.reservationId === undefined) return;
  const [outcome, reason] = answerOutcome(provider);
  return settleUsage(tx, credit.reservationId, outcome, reason);
}

async function settleFailedChatCredit(credit: ChatCredit, error: unknown): Promise<void> {
  if (credit.reservationId === undefined) return;
  const [outcome, reason]: [UsageOutcome, string] | [null, null] = credit.answeredBy
    ? answerOutcome(credit.answeredBy)
    : error instanceof ApiError && error.status < 500
      ? ["refund", "refused"]
      : [null, null];
  if (!outcome) return;
  await settleUsageNow(credit.reservationId, outcome, reason).catch((settleError: unknown) => {
    logger.error({ err: settleError, reservationId: credit.reservationId }, "Could not settle an AI credit after a failed send");
  });
}

async function runChatSendOutcome<T extends StoredChatResult>(
  identity: ChatSendIdentity | undefined,
  credit: ChatCredit,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    // A declined reservation made no provider call. Let the same key retry after reset.
    if (identity && !credit.reservationId && error instanceof ApiError && error.code === PLAN_LIMIT_REACHED) {
      await prisma.chatSendRequest.deleteMany({ where: { ...identity, status: ChatSendRequestStatus.PROCESSING } });
      throw error;
    }
    await settleFailedChatCredit(credit, error);
    if (!identity) throw error;
    return replayChatSend<T>(await resolveChatSendFailure(identity, error), identity);
  }
}

export async function getChatSendStatus(userId: number, businessProfileId: number, key: string): Promise<ChatSendStatusDTO> {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  const request = await prisma.chatSendRequest.findFirst({
    where: { keyHash: chatSendKeyHash(userId, businessProfileId, key), userId, businessProfileId },
  });
  if (!request) throw new ApiError(404, "Message request not found");
  const common = { createdAt: request.createdAt, completedAt: request.completedAt };
  if (request.status === ChatSendRequestStatus.COMPLETE) {
    if (request.conversationId === null) {
      return {
        ...common,
        status: "DELETED",
        result: null,
        error: { status: 409, code: "CHAT_SEND_CONVERSATION_DELETED", message: "The conversation from this send was deleted." },
      };
    }
    return { ...common, status: "COMPLETE", result: restoredChatSendResult(request), error: null };
  }
  if (request.status === ChatSendRequestStatus.FAILED) {
    return { ...common, status: "FAILED", result: null, error: storedChatSendError(request) };
  }
  return { ...common, status: "PROCESSING", result: null, error: null };
}

function moduleOf(stored: string): InteractionModule {
  return stored as InteractionModule;
}

function questionModule(metadata: Prisma.JsonValue | null, origin: string) {
  const page = (metadata as { pageModule?: InteractionModule } | null)?.pageModule;
  return page ?? moduleOf(origin);
}

function toConversationDTO(conversation: Conversation): ConversationSummaryDTO {
  return {
    id: conversation.id,
    title: conversation.title,
    originModule: moduleOf(conversation.originModule),
    createdAt: conversation.createdAt,
    lastMessageAt: conversation.lastMessageAt,
  };
}

function toVersionDTO(message: ChatMessage): ChatMessageVersionDTO {
  return {
    id: message.id,
    content: message.content,
    createdAt: message.createdAt,
    metadata: (message.metadata as AnswerMetadata | null) ?? null,
    feedback: message.feedback === "up" || message.feedback === "down" ? message.feedback : null,
  };
}

/** `versions`: every answer to this message's question, oldest first. Omitted means a single version. */
function toMessageDTO(message: ChatMessage, versions: ChatMessage[] = [message]): ChatMessageDTO {
  const position = versions.findIndex((version) => version.id === message.id);
  const versionCount = position === -1 ? 1 : versions.length;
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt,
    // A user message's metadata is server state (its page period), not an answer's.
    metadata: message.role === "assistant" ? (message.metadata as AnswerMetadata | null) ?? null : null,
    feedback: message.feedback === "up" || message.feedback === "down" ? message.feedback : null,
    replyToId: message.replyToId,
    versionIndex: position === -1 ? 1 : position + 1,
    versionCount,
    ...(versionCount > 1 ? { versions: versions.map(toVersionDTO) } : {}),
  };
}

const VERSION_ORDER = [{ createdAt: "asc" }, { id: "asc" }] satisfies Prisma.ChatMessageOrderByWithRelationInput[];

/** DTOs for a page of messages, with each answer's versions inlined in one extra query. */
async function toMessageDTOs(conversationId: number, messages: ChatMessage[]): Promise<ChatMessageDTO[]> {
  const replyToIds = messages.flatMap((message) => (message.role === "assistant" && message.replyToId !== null ? [message.replyToId] : []));
  const versions = replyToIds.length === 0 ? [] : await prisma.chatMessage.findMany({
    where: { conversationId, role: "assistant", replyToId: { in: replyToIds } },
    orderBy: VERSION_ORDER,
  });
  return messages.map((message) => message.replyToId === null
    ? toMessageDTO(message)
    : toMessageDTO(message, versions.filter((version) => version.replyToId === message.replyToId)));
}

type ChatDb = typeof prisma | Prisma.TransactionClient;

async function latestQuestionId(db: ChatDb, conversationId: number): Promise<number | null> {
  const latest = await db.chatMessage.findFirst({
    where: { conversationId, role: "user" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  return latest?.id ?? null;
}

/** Locks an owned conversation row for the rest of the transaction; false when it is gone. */
async function lockConversation(tx: Prisma.TransactionClient, conversation: Conversation, userId: number): Promise<boolean> {
  const existing = await tx.$queryRaw<Array<{ id: number }>>`
    SELECT "Conversation_ID" AS id FROM "Conversation"
    WHERE "Conversation_ID" = ${conversation.id}
      AND "User_ID" = ${userId}
      AND "BusinessProfile_ID" = ${conversation.businessProfileId}
    FOR UPDATE
  `;
  return existing.length === 1;
}

/** The versions of `target`'s question when another may be added; otherwise the 409s. */
async function regeneratableVersions(db: ChatDb, conversationId: number, target: ChatMessage): Promise<ChatMessage[]> {
  if (target.replyToId === null || (await latestQuestionId(db, conversationId)) !== target.replyToId) {
    throw new ApiError(409, "Only the latest answer can be regenerated.", { code: "CHAT_REGENERATE_NOT_LATEST" });
  }
  const versions = await db.chatMessage.findMany({
    where: { conversationId, role: "assistant", replyToId: target.replyToId },
    orderBy: VERSION_ORDER,
  });
  if (versions.length >= VERSION_CAP) {
    throw new ApiError(409, `Up to ${VERSION_CAP} answers per question.`, { code: "CHAT_VERSION_LIMIT" });
  }
  return versions;
}

/**
 * The page period a conversation started with, from its first question's
 * metadata. JSON, so the shape is re-checked; anything else reads as none and
 * the chat falls back to its default window.
 */
export async function storedPagePeriod(conversationId: number): Promise<PeriodSelection | null> {
  const first = await prisma.chatMessage.findFirst({
    where: { conversationId, role: "user" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { metadata: true },
  });
  const value = (first?.metadata as { pagePeriod?: unknown } | null)?.pagePeriod;
  if (!value || typeof value !== "object") return null;
  const period = value as Record<string, unknown>;
  if (period.kind === "week" || period.kind === "all") return { kind: period.kind };
  if (period.kind === "month" && typeof period.month === "string" && MONTH_KEY_PATTERN.test(period.month)) {
    return { kind: "month", month: period.month };
  }
  return null;
}

/** A stored focus, read back defensively — it is JSON, so its shape is re-checked. */
function storedFocus(value: Prisma.JsonValue | null): ChatFocus | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const focus = value as Record<string, unknown>;
  if (focus.kind === "finding" && Number.isInteger(focus.findingId)) {
    return { kind: "finding", findingId: focus.findingId as number };
  }
  if (
    focus.kind === "record" &&
    (focus.recordType === "expense" || focus.recordType === "sales") &&
    Number.isInteger(focus.recordId)
  ) {
    return { kind: "record", recordType: focus.recordType, recordId: focus.recordId as number };
  }
  return null;
}

/**
 * The thread's name, taken from its first question.
 *
 * No extra model call: a title is navigation, not analysis, and paying a model
 * to name a chat would double the cost of starting one. Cut at a WORD boundary
 * so a long first question reads as a shortened sentence rather than as a
 * string that ran out of room mid-word.
 *
 * Exported for the unit tests and used as the fallback whenever the client
 * omits a title, so the stored title can never be empty regardless of client.
 */
export function deriveTitle(question: string): string {
  const cleaned = question.trim().replace(/\s+/g, " ");
  if (!cleaned) return "New conversation";
  if (cleaned.length <= TITLE_MAX_LENGTH) return cleaned;

  const clipped = cleaned.slice(0, TITLE_MAX_LENGTH);
  const lastSpace = clipped.lastIndexOf(" ");
  // Only honour the word boundary when it leaves a usable title. A single
  // 200-character "word" would otherwise collapse to almost nothing.
  const trimmed = lastSpace > TITLE_MAX_LENGTH * 0.5 ? clipped.slice(0, lastSpace) : clipped;
  return trimmed.trimEnd();
}

/**
 * The last few turns of THIS conversation, oldest first.
 *
 * Pairs each user message with the assistant reply that followed it. Only
 * questions and answers are replayed — never the CONTEXT blocks they were
 * originally answered against, for the reason spelled out on callGemini: those
 * numbers are stale, and the newest message is the only one carrying data.
 */
function toPriorTurns(messages: ChatMessage[]): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  for (let i = 0; i < messages.length - 1; i += 1) {
    const question = messages[i];
    const answer = messages[i + 1];
    if (question?.role === "user" && answer?.role === "assistant") {
      const intents = (answer.metadata as AnswerMetadata | null)?.intents;
      if (!intents?.some((intent) => intent === "scope" || intent === "read-only") && !chatBoundary(question.content)) {
        turns.push({ question: question.content, answer: answer.content });
      }
      i += 1;
    }
  }
  return turns.slice(-HISTORY_TURNS_FOR_CONTEXT);
}

/** This owner's threads for one business profile, newest activity first. */
export async function listConversations(
  userId: number,
  businessProfileId: number,
  limit: number = DEFAULT_LIST_LIMIT,
): Promise<ConversationSummaryDTO[]> {
  return (await listConversationsPage(userId, businessProfileId, { pageSize: limit })).items;
}

export async function listConversationsPage(
  userId: number,
  businessProfileId: number,
  input: DatePageInput,
) {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  const pageSize = datePageSize(input);
  const scope = dateCursorScope(["conversations", userId, businessProfileId]);
  const cursor = decodeDateCursor(input.cursor, scope);
  if (cursor && !await prisma.conversation.findFirst({ where: { id: cursor.id, userId, businessProfileId }, select: { id: true } })) {
    invalidDateCursor();
  }
  const conversations = await prisma.conversation.findMany({
    where: {
      userId,
      businessProfileId,
      ...(cursor ? { OR: [{ lastMessageAt: { lt: cursor.at } }, { lastMessageAt: cursor.at, id: { lt: cursor.id } }] } : {}),
    },
    orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
    take: pageSize + 1,
  });
  const page = finishDatePage(conversations, pageSize, scope, (row) => row.lastMessageAt);
  return { ...page, items: page.items.map(toConversationDTO) };
}

/**
 * One conversation with a bounded message page, oldest first within the page.
 *
 * The `userId` in the WHERE clause is the isolation boundary: a conversation
 * belonging to someone else does not match, so it 404s indistinguishably from
 * one that never existed.
 */
export async function getConversation(userId: number, id: number, input: DatePageInput = { pageSize: 100 }) {
  const conversation = await requireOwnedConversation(userId, id);
  const pageSize = datePageSize(input);
  const scope = dateCursorScope(["conversation-messages", userId, conversation.businessProfileId, id]);
  const cursor = decodeDateCursor(input.cursor, scope);
  if (cursor && !await prisma.chatMessage.findFirst({ where: { id: cursor.id, conversationId: id }, select: { id: true } })) {
    invalidDateCursor();
  }
  const messages = await prisma.chatMessage.findMany({
    where: {
      conversationId: id,
      isActiveVersion: true,
      ...(cursor ? { OR: [{ createdAt: { lt: cursor.at } }, { createdAt: cursor.at, id: { lt: cursor.id } }] } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: pageSize + 1,
  });
  const page = finishDatePage(messages, pageSize, scope, (row) => row.createdAt);
  return {
    ...toConversationDTO(conversation),
    businessProfileId: conversation.businessProfileId,
    messages: await toMessageDTOs(id, page.items.reverse()),
    nextCursor: page.nextCursor,
  };
}

/** Loads an owned conversation, or 404s. Never distinguishes "not yours". */
async function requireOwnedConversation(userId: number, id: number) {
  const active = currentChatScope();
  const conversation = await prisma.conversation.findFirst({
    where: { id, userId, ...(active && { businessProfileId: active.businessProfileId }) },
  });
  if (!conversation) {
    throw new ApiError(404, "Conversation not found");
  }
  return conversation;
}

/**
 * Asks the model, with context rebuilt from data queried at this moment.
 *
 * Context is never cached and never replayed from an earlier turn — that is
 * the property that lets a follow-up see an expense the owner recorded twenty
 * seconds ago, and it is why the drawer's original comment block exists.
 */
async function askInConversation(
  credit: ChatCredit,
  userId: number,
  businessProfileId: number,
  originModule: InteractionModule,
  question: string,
  priorTurns: ConversationTurn[],
  reductionOpportunity?: ReductionOpportunity,
  focus?: { value: ChatFocus; strict: boolean } | null,
  regenerate?: { previousAnswers: string[] },
  pagePeriod?: PeriodSelection | null,
) {
  const profile = await requireOwnedBusinessProfile(userId, businessProfileId);

  // reductionOpportunity only ever renders on the Expense Insights module —
  // enforced here (not just by the controller schema) so this function
  // can't be made to attach a selected-opportunity block to a conversation
  // that didn't originate there. See plan §11.1/§5.4: no new
  // InteractionModule, the block is additive to that one module's context.
  const built = await buildModuleContext(
    userId,
    profile,
    originModule,
    question,
    originModule === "Expense Insights" ? reductionOpportunity : undefined,
    {
      focus: focus?.value ?? null,
      strictFocus: focus?.strict ?? false,
      liveChat: true,
      priorQuestions: priorTurns.map((turn) => turn.question),
      planLookups,
      beforeProvider: credit.reserve,
      pagePeriod,
    },
  );
  await checkCurrentSelection();
  const { answer, provider, metadata } = await groundAnswer(askFinSight, {
    localAnswer: built.localAnswer,
    context: built.context,
    question,
    priorTurns,
    references: built.references,
    actions: built.actions,
    period: built.period,
    periodSource: built.periodSource,
    table: built.table,
    basis: built.basis,
    intents: built.intents,
    ...(regenerate ? { regenerate } : {}),
  });
  return { answer, provider, metadata, detectedAmount: built.scenario?.amount ?? null };
}

function metadataJson(metadata: AnswerMetadata): Prisma.InputJsonValue {
  return metadata as unknown as Prisma.InputJsonValue;
}

/**
 * Lazy creation: nothing is persisted until the owner actually sends
 * something, so an abandoned empty chat leaves no trace.
 *
 * The conversation and both messages are written in ONE transaction — a
 * conversation with no messages, or a question with no answer beside it, are
 * both states the page has no sensible way to render.
 */
export async function createConversationWithFirstMessage(
  userId: number,
  businessProfileId: number,
  originModule: InteractionModule,
  question: string,
  title?: string,
  reductionOpportunity?: ReductionOpportunity,
  focus?: ChatFocus,
  idempotencyKey?: string,
  pagePeriod?: PeriodSelection,
  pageModule?: InteractionModule,
): Promise<ChatSendResult> {
  const identity = idempotencyKey === undefined ? undefined : chatSendIdentity(userId, businessProfileId, idempotencyKey, [
    // The null is where a client-supplied context used to sit. Kept so a send
    // key stored before it was removed still fingerprints the same.
    "create", businessProfileId, originModule, question, title ?? null, null, reductionOpportunity ?? null, focus ?? null,
    // Only when present, so a key stored before page periods existed fingerprints the same.
    ...(pagePeriod ? [pagePeriod] : []),
    ...(pageModule ? [pageModule] : []),
  ]);
  if (identity) {
    await requireOwnedBusinessProfile(userId, businessProfileId);
    const previous = await findChatSendRequest(identity);
    if (previous) return replayChatSend<ChatSendResult>(previous, identity);
  }
  const { credit, concurrent } = await beginChatSend(userId, "chat.create", identity);
  if (concurrent) return replayChatSend<ChatSendResult>(concurrent, identity!);
  return runChatSendOutcome(identity, credit, async () => {
    // Strict on creation: a focus that is not this owner's 404s before a
    // conversation row exists or a model is billed.
    const { answer, provider, metadata, detectedAmount } = await askInConversation(
      credit,
      userId,
      businessProfileId,
      pageModule ?? originModule,
      question,
      [],
      reductionOpportunity,
      focus ? { value: focus, strict: true } : null,
      undefined,
      pagePeriod,
    );
    credit.answeredBy = provider;

    const storedTitle = title?.trim() ? title.trim().slice(0, TITLE_MAX_LENGTH) : deriveTitle(question);
    const storedAnswer = truncateAnswer(answer, MESSAGE_MAX_LENGTH);

    const created = await prisma.$transaction(async (tx) => {
      await checkCurrentSelection(tx);
      const conversation = await tx.conversation.create({
        data: {
          userId,
          businessProfileId,
          title: storedTitle,
          originModule,
          ...(focus ? { focus: focus as unknown as Prisma.InputJsonValue } : {}),
        },
      });
      const userMessage = await tx.chatMessage.create({
        data: {
          conversationId: conversation.id,
          role: "user",
          content: question,
          // The thread's page period lives with its first question; follow-ups and regenerates read it back.
          ...(pagePeriod || pageModule ? { metadata: { pagePeriod, pageModule } as unknown as Prisma.InputJsonValue } : {}),
        },
      });
      const assistantMessage = await tx.chatMessage.create({
        data: { conversationId: conversation.id, role: "assistant", content: storedAnswer, metadata: metadataJson(metadata), replyToId: userMessage.id },
      });
      const result: ChatSendResult = {
        conversation: toConversationDTO(conversation),
        userMessage: toMessageDTO(userMessage),
        assistantMessage: toMessageDTO(assistantMessage),
        provider,
        detectedAmount,
      };
      await settleChatCredit(tx, credit, provider);
      if (identity) {
        await completeChatSendRequest(tx, identity, conversation.id, JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue);
      }
      return result;
    });
    return created;
  });
}

/**
 * Continues an existing thread. Same response shape as creation, so the page
 * has one code path for "a message was sent".
 */
export async function appendMessage(
  userId: number,
  conversationId: number,
  question: string,
  reductionOpportunity?: ReductionOpportunity,
  focus?: ChatFocus,
  idempotencyKey?: string,
  businessProfileId?: number,
  pageModule?: InteractionModule,
): Promise<ChatSendResult> {
  let identity: ChatSendIdentity | undefined;
  if (idempotencyKey !== undefined && businessProfileId !== undefined) {
    await requireOwnedBusinessProfile(userId, businessProfileId);
    identity = chatSendIdentity(userId, businessProfileId, idempotencyKey, [
      // null: the removed client context, as in createConversationWithFirstMessage.
      "append", businessProfileId, conversationId, question, null, reductionOpportunity ?? null, focus ?? null,
      ...(pageModule ? [pageModule] : []),
    ]);
    const previous = await findChatSendRequest(identity);
    if (previous) return replayChatSend<ChatSendResult>(previous, identity);
  }
  const conversation = await requireOwnedConversation(userId, conversationId);
  if (businessProfileId !== undefined && conversation.businessProfileId !== businessProfileId) {
    throw new ApiError(404, "Conversation not found");
  }
  if (idempotencyKey !== undefined) {
    identity ??= chatSendIdentity(userId, conversation.businessProfileId, idempotencyKey, [
      "append", conversation.businessProfileId, conversationId, question, null, reductionOpportunity ?? null, focus ?? null,
      ...(pageModule ? [pageModule] : []),
    ]);
  }
  const { credit, concurrent } = await beginChatSend(userId, "chat.append", identity, conversationId);
  if (concurrent) return replayChatSend<ChatSendResult>(concurrent, identity!);
  return runChatSendOutcome(identity, credit, async () => {
    // A new focus (the owner pressed "Explain this flag" on a different card
    // while this thread was open) replaces the stored one and is held to the
    // same strict check as creation; the stored one is re-validated leniently,
    // so a flag resolved mid-conversation just drops out of the context.
    const activeFocus = focus
      ? { value: focus, strict: true }
      : (() => {
          const stored = pageModule === "Recovery Target" ? null : storedFocus(conversation.focus);
          return stored ? { value: stored, strict: false } : null;
        })();

    // Newest first, then reversed: the tail of a long thread is what gets
    // replayed, not its opening. Active versions only, so a follow-up continues
    // from the answer the owner chose.
    const recent = await prisma.chatMessage.findMany({
      where: { conversationId: conversation.id, isActiveVersion: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: HISTORY_TURNS_FOR_CONTEXT * 2,
    });
    const priorTurns = toPriorTurns(recent.reverse());

    const { answer, provider, metadata, detectedAmount } = await askInConversation(
      credit,
      userId,
      conversation.businessProfileId,
      pageModule ?? moduleOf(conversation.originModule),
      question,
      priorTurns,
      reductionOpportunity,
      activeFocus,
      undefined,
      await storedPagePeriod(conversation.id),
    );
    credit.answeredBy = provider;

    const storedAnswer = truncateAnswer(answer, MESSAGE_MAX_LENGTH);

    const written = await prisma.$transaction(async (tx) => {
      await checkCurrentSelection(tx);
      if (!await lockConversation(tx, conversation, userId)) deletedChatSend();
      const userMessage = await tx.chatMessage.create({
        data: { conversationId: conversation.id, role: "user", content: question, ...(pageModule && { metadata: { pageModule } }) },
      });
      const assistantMessage = await tx.chatMessage.create({
        data: { conversationId: conversation.id, role: "assistant", content: storedAnswer, metadata: metadataJson(metadata), replyToId: userMessage.id },
      });
      // lastMessageAt is what orders the sidebar, so it advances with the write
      // rather than being derived at read time from a join.
      const updated = await tx.conversation.update({
        where: { id: conversation.id },
        data: {
          lastMessageAt: assistantMessage.createdAt,
          ...(focus ? { focus: focus as unknown as Prisma.InputJsonValue } : {}),
        },
      });
      const result: ChatSendResult = {
        conversation: toConversationDTO(updated),
        userMessage: toMessageDTO(userMessage),
        assistantMessage: toMessageDTO(assistantMessage),
        provider,
        detectedAmount,
      };
      await settleChatCredit(tx, credit, provider);
      if (identity) {
        await completeChatSendRequest(tx, identity, conversation.id, JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue);
      }
      return result;
    });
    return written;
  });
}

/**
 * Another answer to the latest question, stored as a new active version.
 *
 * Same pipeline, limits and replay ledger as appendMessage: the context is
 * rebuilt now, the history is the active turns before the question, and one
 * key yields at most one new version.
 */
export async function regenerateAnswer(
  userId: number,
  conversationId: number,
  messageId: number,
  businessProfileId: number,
  idempotencyKey: string,
): Promise<ChatRegenerateResult> {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  const identity = chatSendIdentity(userId, businessProfileId, idempotencyKey, ["regenerate", businessProfileId, conversationId, messageId]);
  const previous = await findChatSendRequest(identity);
  if (previous) return replayChatSend<ChatRegenerateResult>(previous, identity);
  const conversation = await requireOwnedConversation(userId, conversationId);
  if (conversation.businessProfileId !== businessProfileId) throw new ApiError(404, "Conversation not found");
  const target = await prisma.chatMessage.findFirst({ where: { id: messageId, conversationId, role: "assistant" } });
  if (!target) throw new ApiError(404, "Message not found");
  // Checked before the claim so a refused regenerate never bills the model; re-checked under the lock.
  await regeneratableVersions(prisma, conversationId, target);
  const replyToId = target.replyToId as number;
  const { credit, concurrent } = await beginChatSend(userId, "chat.regenerate", identity, conversationId);
  if (concurrent) return replayChatSend<ChatRegenerateResult>(concurrent, identity);

  return runChatSendOutcome(identity, credit, async () => {
    const question = await prisma.chatMessage.findFirstOrThrow({ where: { id: replyToId, conversationId } });
    const earlier = await prisma.chatMessage.findMany({
      where: {
        conversationId,
        isActiveVersion: true,
        OR: [{ createdAt: { lt: question.createdAt } }, { createdAt: question.createdAt, id: { lt: question.id } }],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: HISTORY_TURNS_FOR_CONTEXT * 2,
    });
    const shown = await prisma.chatMessage.findMany({
      where: { conversationId, role: "assistant", replyToId },
      orderBy: VERSION_ORDER,
      select: { content: true },
    });
    const stored = questionModule(question.metadata, conversation.originModule) === "Recovery Target" ? null : storedFocus(conversation.focus);
    const { answer, provider, metadata, detectedAmount } = await askInConversation(
      credit,
      userId,
      conversation.businessProfileId,
      questionModule(question.metadata, conversation.originModule),
      question.content,
      toPriorTurns(earlier.reverse()),
      undefined,
      stored ? { value: stored, strict: false } : null,
      { previousAnswers: shown.map((version) => version.content) },
      await storedPagePeriod(conversationId),
    );
    credit.answeredBy = provider;
    const storedAnswer = truncateAnswer(answer, MESSAGE_MAX_LENGTH);

    return prisma.$transaction(async (tx) => {
      await checkCurrentSelection(tx);
      if (!await lockConversation(tx, conversation, userId)) deletedChatSend();
      const versions = await regeneratableVersions(tx, conversationId, target);
      // The one-active-version index is not deferrable: deactivate before inserting the new active row.
      await tx.chatMessage.updateMany({ where: { conversationId, replyToId, isActiveVersion: true }, data: { isActiveVersion: false } });
      const created = await tx.chatMessage.create({
        data: { conversationId, role: "assistant", content: storedAnswer, metadata: metadataJson(metadata), replyToId },
      });
      const updated = await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: created.createdAt } });
      const result: ChatRegenerateResult = {
        kind: "regenerate",
        conversation: toConversationDTO(updated),
        replyToId,
        assistantMessage: toMessageDTO(created, [...versions, created]),
        provider,
        detectedAmount,
      };
      await settleChatCredit(tx, credit, provider);
      await completeChatSendRequest(tx, identity, conversationId, JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue);
      return result;
    });
  });
}

/** Makes one answer version the active one. Latest question only; picking the active version is a no-op. */
export async function setActiveVersion(
  userId: number,
  conversationId: number,
  messageId: number,
  businessProfileId: number,
): Promise<ChatVersionSwitchResult> {
  const conversation = await requireOwnedConversation(userId, conversationId);
  if (conversation.businessProfileId !== businessProfileId) throw new ApiError(404, "Conversation not found");
  return prisma.$transaction(async (tx) => {
    await checkCurrentSelection(tx);
    if (!await lockConversation(tx, conversation, userId)) throw new ApiError(404, "Conversation not found");
    const target = await tx.chatMessage.findFirst({ where: { id: messageId, conversationId, role: "assistant" } });
    if (!target) throw new ApiError(404, "Message not found");
    const replyToId = target.replyToId;
    if (replyToId === null || (await latestQuestionId(tx, conversationId)) !== replyToId) {
      throw new ApiError(409, "Only the latest answer can be switched.", { code: "CHAT_SWITCH_NOT_LATEST" });
    }
    const versions = await tx.chatMessage.findMany({
      where: { conversationId, role: "assistant", replyToId },
      orderBy: VERSION_ORDER,
      select: { id: true },
    });
    if (!target.isActiveVersion) {
      // Deactivate first: the one-active-version index is not deferrable.
      await tx.chatMessage.updateMany({ where: { conversationId, replyToId, isActiveVersion: true }, data: { isActiveVersion: false } });
      await tx.chatMessage.update({ where: { id: target.id }, data: { isActiveVersion: true } });
    }
    return {
      replyToId,
      activeMessageId: target.id,
      versionIndex: versions.findIndex((version) => version.id === target.id) + 1,
      versionCount: versions.length,
    };
  });
}

export async function renameConversation(
  userId: number,
  id: number,
  title: string,
): Promise<ConversationSummaryDTO> {
  const conversation = await requireOwnedConversation(userId, id);
  const cleaned = title.trim();
  if (!cleaned) {
    throw new ApiError(400, "Title is required");
  }

  const updated = await prisma.$transaction(async (tx) => {
    await checkCurrentSelection(tx);
    return tx.conversation.update({
      where: { id: conversation.id, userId, businessProfileId: conversation.businessProfileId },
      data: { title: cleaned.slice(0, TITLE_MAX_LENGTH) },
    });
  });
  return toConversationDTO(updated);
}

/** Keep replay identities after deletion, without retaining the deleted message content. */
export async function deleteConversation(userId: number, id: number): Promise<void> {
  const conversation = await requireOwnedConversation(userId, id);
  await prisma.$transaction(async (tx) => {
    await checkCurrentSelection(tx);
    const existing = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT "Conversation_ID" AS id FROM "Conversation"
      WHERE "Conversation_ID" = ${conversation.id}
        AND "User_ID" = ${userId}
        AND "BusinessProfile_ID" = ${conversation.businessProfileId}
      FOR UPDATE
    `;
    if (existing.length !== 1) throw new ApiError(404, "Conversation not found");
    await tx.chatSendRequest.updateMany({
      where: {
        userId,
        businessProfileId: conversation.businessProfileId,
        conversationId: conversation.id,
        status: ChatSendRequestStatus.COMPLETE,
      },
      data: { response: {} },
    });
    await tx.conversation.delete({ where: { id: conversation.id, userId, businessProfileId: conversation.businessProfileId } });
  });
}

/**
 * Thumbs up/down on one assistant reply, or null to take it back.
 *
 * Scoped through the conversation's owner: a message id from someone else's
 * thread 404s exactly like one that does not exist. User messages cannot be
 * rated — there is nothing of FinSight's in them to judge.
 */
export async function setMessageFeedback(
  userId: number,
  conversationId: number,
  messageId: number,
  feedback: "up" | "down" | null,
): Promise<ChatMessageDTO> {
  const conversation = await requireOwnedConversation(userId, conversationId);
  const message = await prisma.chatMessage.findFirst({
    where: { id: messageId, conversationId: conversation.id, role: "assistant" },
  });
  if (!message) {
    throw new ApiError(404, "Message not found");
  }
  const updated = await prisma.$transaction(async (tx) => {
    await checkCurrentSelection(tx);
    return tx.chatMessage.update({
      where: { id: message.id, conversationId: conversation.id },
      data: { feedback, feedbackAt: feedback ? new Date() : null },
    });
  });
  if (feedback) {
    // What kind of question earned the rating, never its words: enough to see
    // which question types Fin keeps getting wrong.
    const metadata = (message.metadata ?? {}) as { intents?: unknown; amountCheck?: unknown };
    logger.info(
      {
        feedback,
        intents: Array.isArray(metadata.intents) ? metadata.intents : [],
        amountCheck: typeof metadata.amountCheck === "string" ? metadata.amountCheck : null,
        module: conversation.originModule,
      },
      "Ask FinSight answer rated",
    );
  }
  const [dto] = await toMessageDTOs(conversation.id, [updated]);
  return dto!;
}

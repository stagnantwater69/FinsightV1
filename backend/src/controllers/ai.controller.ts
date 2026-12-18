import { sessionClientKey, selectionFields } from "../middleware/chatScope.middleware";
import { selectChatBusiness } from "../services/chatSelection.service";
import type { Request, Response } from "express";
import { z } from "zod";
import * as aiService from "../services/ai.service";
import * as conversationService from "../services/conversation.service";
import { buildStarterQuestions } from "../services/aiStarters.service";
import { periodQueryFields, selectionFromQuery } from "../lib/reportingPeriod";
import * as insightsService from "../services/insights.service";
import type { ReductionOpportunity } from "../services/reductionOpportunity.service";
import { datePageQuerySchema } from "../lib/datePagination";
import { chatSendIdempotencyKeySchema } from "../lib/chatSendRequest";

/*
 * Selected reduction opportunity (plan §11.1) — the client echoes back the
 * SAME structured object `GET /insights/reduction-opportunities` returned
 * earlier for this profile, so the Ask FinSight drawer can ground an
 * explanation in it. This is validated shape, not trusted free-form prose:
 * every field is typed and bounded here, and aiContext.service further
 * re-validates `suggestedChecks` against the real controlled catalogue
 * before it reaches a prompt (see reductionOpportunityLines).
 *
 * Trust boundary: same one `context` below already documents. It only
 * steers the wording of this owner's own conversation about their own
 * business — it is never re-derived from the database, never used to
 * calculate anything, and grants no access requireOwnedBusinessProfile
 * didn't already grant. It attaches only to the "Expense Insights" module;
 * ai.service/conversation.service enforce that server-side too, not just
 * via `.refine` here.
 */
const reductionOpportunityEvidenceSchema = z.object({
  currentAmount: z.number().finite(),
  previousAmount: z.number().finite().nullable(),
  changeAmount: z.number().finite().nullable(),
  changePercent: z.number().finite().nullable(),
  expenseSharePercent: z.number().finite(),
  recordCount: z.number().int().nonnegative(),
  unusualRecordCount: z.number().int().nonnegative(),
  possibleDuplicateCount: z.number().int().nonnegative(),
});

const reductionOpportunitySchema: z.ZodType<ReductionOpportunity> = z.object({
  id: z.string().min(1).max(200),
  type: z.enum(["CATEGORY_PRESSURE", "FREQUENT_PURCHASE_ACCUMULATION", "RECORD_REVIEW_FIRST"]),
  categoryId: z.number().int().positive().max(2147483647),
  categoryName: z.string().min(1).max(120),
  priority: z.enum(["high", "medium", "low"]),
  confidence: z.enum(["strong", "moderate", "limited"]),
  observation: z.string().min(1).max(400),
  rationale: z.string().min(1).max(400),
  evidence: reductionOpportunityEvidenceSchema,
  // [ADDED] Plan §5.2/§15 Phase 5 — see ReductionOpportunity.costBehavior.
  costBehavior: z.enum(["fixed", "variable", "mixed", "unclassified"]),
  suggestedChecks: z.array(z.string().min(1).max(200)).max(10),
  relatedRecordIds: z.array(z.number().int().positive().max(2147483647)).max(20),
  limitations: z.array(z.string().min(1).max(300)).max(10),
});

/*
 * EXPORTED for the contract tests, the same reason auth.controller.ts exports
 * its schemas: the clients' `maxLength` attributes are checked against the REAL
 * rule here rather than against a copy of it, so a widened column cannot leave
 * a form quietly truncating what the API would have accepted.
 */
export const askSchema = z.object({
  businessProfileId: z.number().int().positive().max(2147483647),
  module: z.enum(aiService.INTERACTION_MODULES),
  question: z.string().min(1).max(1000),
  // There is deliberately no `context` field. The server builds the context
  // from data queried at this moment, which keeps a follow-up answer current
  // and leaves no client-written text in the prompt that could pose as the
  // owner's records. A client that still sends one has it stripped by Zod.
  // The selected Reduction Opportunity card, when this ask originated there.
  // Ignored server-side unless module is "Expense Insights" — see the note
  // above reductionOpportunitySchema.
  reductionOpportunity: reductionOpportunitySchema.optional(),
});

export async function ask(req: Request, res: Response) {
  const input = askSchema.parse(req.body);
  const result = await aiService.askAndRecord(
    req.user!.id,
    input.businessProfileId,
    input.module,
    input.question,
    input.reductionOpportunity
  );
  res.status(201).json(result);
}

const suggestCategorySchema = z.object({
  businessProfileId: z.number().int().positive().max(2147483647),
  description: z.string().min(1).max(255),
  vendor: z.string().max(150).optional(),
  includeReviewChoices: z.boolean().default(false),
  mode: z.literal("automatic").optional(),
});

export async function suggestCategory(req: Request, res: Response) {
  const input = suggestCategorySchema.parse(req.body);
  const result = await aiService.resolveCategorySuggestion(
    req.user!.id,
    input.businessProfileId,
    input.description,
    input.vendor,
    { includeReviewChoices: input.includeReviewChoices, mode: input.mode },
  );
  res.status(200).json(result);
}

/*
 * Exported for the contract tests like `askSchema` above: Spending Impact's
 * description box carries the same 255-character limit as the record
 * descriptions this mirrors, and the client's `maxLength` is checked against
 * this rule rather than a copy of it.
 */
export const purchaseReviewSchema = z.object({
  businessProfileId: z.number().int().positive().max(2147483647),
  description: z.string().min(3).max(255),
  /*
   * Optional, and deliberately so: an owner may know what they want before
   * they know what it costs, and the review of the ITEM is useful either way.
   * When it is given it only colours the answer's language — every figure the
   * page shows about their funds is computed structurally elsewhere.
   */
  plannedAmount: z.number().positive().max(999_999_999).optional(),
  /*
   * The category the owner has picked or accepted on the page, used ONLY to
   * choose which of their own records the amount is compared against. It is
   * still not part of the impact calculation — see the note on Spending
   * Impact's category field.
   */
  categoryId: z.number().int().positive().max(2147483647).optional(),
});

/**
 * Two halves of one answer, deliberately kept apart.
 *
 * `review` is written by a model: what the item is, what it is for, what it
 * drags along in running costs, and what to check about the price of a thing
 * like this.
 *
 * `priceContext` is arithmetic over the owner's OWN expense records: what they
 * paid the last time they bought something described this way, and what a
 * purchase in this category usually costs them. No model sees these figures
 * and no model produces them — which is what lets the page label the two
 * halves honestly, and what lets the price half survive the AI being down.
 *
 * Run together rather than in sequence: they share nothing, and the button
 * that calls this is one an owner is waiting on.
 */
export async function purchaseReview(req: Request, res: Response) {
  const input = purchaseReviewSchema.parse(req.body);
  const [review, priceContext] = await Promise.all([
    aiService.reviewPurchaseForProfile(
      req.user!.id,
      input.businessProfileId,
      input.description,
      input.plannedAmount ?? null
    ),
    insightsService.buildPurchasePriceContext(
      req.user!.id,
      input.businessProfileId,
      input.description,
      input.plannedAmount ?? null,
      input.categoryId ?? null
    ),
  ]);
  res.status(200).json({ review, priceContext });
}

/*
 * AI Chat — named conversations.
 *
 * Exported for the contract tests alongside `askSchema`: the chat composer's
 * `maxLength` is checked against THIS rule, and the question limit is
 * deliberately the same 1000 as `/ai/ask` so the two entry points cannot
 * disagree about what a sendable question is.
 */
/*
 * The flag or record a chat was opened from ("Explain this flag"). Only ids
 * cross the wire: the server loads the row itself, scoped to the owner's
 * business profile, and 404s one that is not theirs (see focusLines).
 */
const chatFocusSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("finding"), findingId: z.number().int().positive().max(2147483647) }),
  z.object({
    kind: z.literal("record"),
    recordType: z.enum(["expense", "sales"]),
    recordId: z.number().int().positive().max(2147483647),
  }),
]);

const selectionSchema = z.object({
  ...selectionFields,
  businessProfileId: z.number().int().positive().max(2147483647).nullable(),
}).strict();

export async function selectBusiness(req: Request, res: Response) {
  const { clientKey, revision, businessProfileId } = selectionSchema.parse(req.body);
  await selectChatBusiness(req.user!.id, sessionClientKey(req, clientKey), revision, businessProfileId);
  res.status(204).end();
}

export const createConversationSchema = z.object({
  pageModule: z.enum(aiService.INTERACTION_MODULES).optional(),
  idempotencyKey: chatSendIdempotencyKeySchema.optional(),
  businessProfileId: z.number().int().positive().max(2147483647),
  originModule: z.enum(aiService.INTERACTION_MODULES),
  question: z.string().min(1).max(1000),
  // Optional: derived server-side from `question` when omitted, so the stored
  // title can never be empty regardless of client. 120 matches the column.
  title: z.string().min(1).max(conversationService.TITLE_MAX_LENGTH).optional(),
  // No `context` field, for the reason given on `askSchema`.
  // Same meaning as `askSchema.reductionOpportunity`.
  reductionOpportunity: reductionOpportunitySchema.optional(),
  focus: chatFocusSchema.optional(),
  // The opening page's period selector, for questions that name no period. New conversations only.
  pagePeriod: z.object(periodQueryFields).strict().refine((value) => value.period !== undefined, "period is required").optional(),
});

export const appendMessageSchema = z.object({
  pageModule: z.enum(aiService.INTERACTION_MODULES).optional(),
  idempotencyKey: chatSendIdempotencyKeySchema.optional(),
  businessProfileId: z.number().int().positive().max(2147483647).optional(),
  question: z.string().min(1).max(1000),
  reductionOpportunity: reductionOpportunitySchema.optional(),
  focus: chatFocusSchema.optional(),
}).refine((input) => input.idempotencyKey === undefined || input.businessProfileId !== undefined, {
  path: ["businessProfileId"],
  message: "Business profile is required for a message with a send key",
});

export const messageFeedbackSchema = z.object({
  feedback: z.enum(["up", "down"]).nullable(),
});

export const renameConversationSchema = z.object({
  title: z.string().trim().min(1).max(conversationService.TITLE_MAX_LENGTH),
});

const conversationListQuerySchema = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
  limit: z.coerce.number().int().positive().max(100).default(50),
}).extend(datePageQuerySchema.shape);

const conversationIdSchema = z.object({
  id: z.coerce.number().int().positive().max(2147483647),
});

export async function listConversations(req: Request, res: Response) {
  const query = conversationListQuerySchema.parse(req.query);
  const result = await conversationService.listConversationsPage(
    req.user!.id,
    query.businessProfileId,
    { pageSize: query.pageSize ?? query.limit, cursor: query.cursor },
  );
  if (result.nextCursor) res.setHeader("X-Next-Cursor", result.nextCursor);
  res.status(200).json(query.pageSize !== undefined || query.cursor !== undefined ? result : result.items);
}

export async function getConversation(req: Request, res: Response) {
  const { id } = conversationIdSchema.parse(req.params);
  const query = datePageQuerySchema.parse(req.query);
  const result = await conversationService.getConversation(req.user!.id, id, { ...query, pageSize: query.pageSize ?? 100 });
  if (result.nextCursor) res.setHeader("X-Next-Cursor", result.nextCursor);
  res.status(200).json(result);
}

export async function createConversation(req: Request, res: Response) {
  const input = createConversationSchema.parse(req.body);
  const result = await conversationService.createConversationWithFirstMessage(
    req.user!.id,
    input.businessProfileId,
    input.originModule,
    input.question,
    input.title,
    input.reductionOpportunity,
    input.focus,
    input.idempotencyKey,
    input.pagePeriod ? selectionFromQuery(input.pagePeriod) : undefined,
    input.pageModule,
  );
  res.status(201).json(result);
}

export async function sendConversationMessage(req: Request, res: Response) {
  const { id } = conversationIdSchema.parse(req.params);
  const input = appendMessageSchema.parse(req.body);
  const result = await conversationService.appendMessage(
    req.user!.id,
    id,
    input.question,
    input.reductionOpportunity,
    input.focus,
    input.idempotencyKey,
    input.businessProfileId,
    input.pageModule,
  );
  res.status(201).json(result);
}

const chatSendStatusQuerySchema = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
});

export async function chatSendStatus(req: Request, res: Response) {
  const key = chatSendIdempotencyKeySchema.parse(req.params.idempotencyKey);
  const query = chatSendStatusQuerySchema.parse(req.query);
  const result = await conversationService.getChatSendStatus(req.user!.id, query.businessProfileId, key);
  res.status(200).json(result);
}

const messageIdParamsSchema = z.object({
  id: z.coerce.number().int().positive().max(2147483647),
  messageId: z.coerce.number().int().positive().max(2147483647),
});

export async function setMessageFeedback(req: Request, res: Response) {
  const { id, messageId } = messageIdParamsSchema.parse(req.params);
  const input = messageFeedbackSchema.parse(req.body);
  const result = await conversationService.setMessageFeedback(req.user!.id, id, messageId, input.feedback);
  res.status(200).json(result);
}

export const regenerateAnswerSchema = z.object({
  idempotencyKey: chatSendIdempotencyKeySchema,
  businessProfileId: z.number().int().positive().max(2147483647),
});

export const activeVersionSchema = z.object({
  businessProfileId: z.number().int().positive().max(2147483647),
});

export async function regenerateAnswer(req: Request, res: Response) {
  const { id, messageId } = messageIdParamsSchema.parse(req.params);
  const input = regenerateAnswerSchema.parse(req.body);
  const result = await conversationService.regenerateAnswer(req.user!.id, id, messageId, input.businessProfileId, input.idempotencyKey);
  res.status(201).json(result);
}

export async function setActiveVersion(req: Request, res: Response) {
  const { id, messageId } = messageIdParamsSchema.parse(req.params);
  const input = activeVersionSchema.parse(req.body);
  const result = await conversationService.setActiveVersion(req.user!.id, id, messageId, input.businessProfileId);
  res.status(200).json(result);
}

export async function renameConversation(req: Request, res: Response) {
  const { id } = conversationIdSchema.parse(req.params);
  const input = renameConversationSchema.parse(req.body);
  const result = await conversationService.renameConversation(req.user!.id, id, input.title);
  res.status(200).json(result);
}

export async function deleteConversation(req: Request, res: Response) {
  const { id } = conversationIdSchema.parse(req.params);
  await conversationService.deleteConversation(req.user!.id, id);
  res.status(204).send();
}

const historyQuerySchema = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
  module: z.enum(aiService.INTERACTION_MODULES).optional(),
  limit: z.coerce.number().int().positive().max(100).default(30),
});

const startersQuerySchema = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
  module: z.enum(aiService.INTERACTION_MODULES),
  // The page's own period selector; absent = the chat's default rolling window.
  ...periodQueryFields,
  // The flag a Records Review chat was opened from. Looked up within the owned business only.
  findingId: z.coerce.number().int().positive().max(2147483647).optional(),
});

export async function starters(req: Request, res: Response) {
  const query = startersQuerySchema.parse(req.query);
  const starters = await buildStarterQuestions(req.user!.id, query.businessProfileId, query.module, {
    period: query.period ? selectionFromQuery(query) : undefined,
    findingId: query.findingId,
  });
  res.status(200).json({ starters });
}

export async function history(req: Request, res: Response) {
  const query = historyQuerySchema.parse(req.query);
  const result = await aiService.getHistory(req.user!.id, query.businessProfileId, query.module, query.limit);
  res.status(200).json(result);
}

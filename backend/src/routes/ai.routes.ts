import { requireChatScope } from "../middleware/chatScope.middleware";
import { Router } from "express";
import * as aiController from "../controllers/ai.controller";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { LIMITS, limitAuthenticatedWrites, rateLimits, SHARED_BUDGETS } from "../middleware/rateLimit.middleware";
import { asyncHandler } from "../lib/asyncHandler";
import { dashboardAnalysis, analysisInput } from "../services/dashboardAnalysis.service";

export const aiRouter = Router();

aiRouter.use(requireAuth, requireOwner);
aiRouter.use(limitAuthenticatedWrites);
aiRouter.post("/selection", asyncHandler(aiController.selectBusiness));
aiRouter.use(["/ask", "/history", "/starters", "/conversations", "/send-requests"], requireChatScope);
aiRouter.post(
  "/dashboard-analysis",
  requireChatScope,
  rateLimits(LIMITS.ASK_BURST, LIMITS.ASK_HOURLY, LIMITS.ASK_DAILY, SHARED_BUDGETS.AI_ANSWERS),
  asyncHandler(async (req, res) => {
    res.json(await dashboardAnalysis(req.user!.id, analysisInput.parse(req.body)));
  }),
);

/*
 * Rate limits on the routes that call a billed model. `history` is a plain
 * database read and is deliberately left alone — limiting it would only make
 * the app feel broken while saving nothing.
 */
aiRouter.post(
  "/ask",
  rateLimits(LIMITS.ASK_BURST, LIMITS.ASK_HOURLY, LIMITS.ASK_DAILY, SHARED_BUDGETS.AI_ANSWERS),
  asyncHandler(aiController.ask),
);
aiRouter.get("/history", asyncHandler(aiController.history));
// Rule-picked starter questions: database reads, no model call, so a read limit rather than a billed budget.
aiRouter.get("/starters", rateLimits(LIMITS.ASK_STARTERS_READ), asyncHandler(aiController.starters));
/*
 * Spending Impact's "what am I actually buying" card. Billed like the other
 * two, but pressed deliberately rather than fired from a typing debounce —
 * hence its own pair of limits rather than sharing SUGGEST_CATEGORY's.
 */
aiRouter.post(
  "/purchase-review",
  rateLimits(
    LIMITS.PURCHASE_REVIEW_BURST,
    LIMITS.PURCHASE_REVIEW_HOURLY,
    LIMITS.PURCHASE_REVIEW_DAILY,
    SHARED_BUDGETS.AI_ANSWERS,
  ),
  asyncHandler(aiController.purchaseReview),
);
aiRouter.post(
  "/suggest-category",
  rateLimits(
    LIMITS.SUGGEST_CATEGORY,
    LIMITS.SUGGEST_CATEGORY_HOURLY,
    LIMITS.SUGGEST_CATEGORY_DAILY,
    SHARED_BUDGETS.CATEGORY_SUGGESTIONS,
  ),
  asyncHandler(aiController.suggestCategory),
);

/*
 * AI Chat — named conversations.
 *
 * Declared after the fixed paths above so `/conversations/:id` cannot shadow
 * any of them, and the two send routes carry the SAME limit pair as `/ask`:
 * they call the same billed model through the same code path, so a second,
 * looser budget for the chat page would just be the way around the first.
 * Thread metadata writes use the shared authenticated-write guard; reads do not.
 */
aiRouter.get("/conversations", asyncHandler(aiController.listConversations));
aiRouter.get("/send-requests/:idempotencyKey", asyncHandler(aiController.chatSendStatus));
aiRouter.post(
  "/conversations",
  rateLimits(LIMITS.ASK_BURST, LIMITS.ASK_HOURLY, LIMITS.ASK_DAILY, SHARED_BUDGETS.AI_ANSWERS),
  asyncHandler(aiController.createConversation),
);
aiRouter.get("/conversations/:id", asyncHandler(aiController.getConversation));
aiRouter.patch("/conversations/:id", asyncHandler(aiController.renameConversation));
aiRouter.delete("/conversations/:id", asyncHandler(aiController.deleteConversation));
// Feedback shares the metadata write guard rather than spending a billed-model allowance.
aiRouter.put(
  "/conversations/:id/messages/:messageId/feedback",
  asyncHandler(aiController.setMessageFeedback),
);
aiRouter.post(
  "/conversations/:id/messages",
  rateLimits(LIMITS.ASK_BURST, LIMITS.ASK_HOURLY, LIMITS.ASK_DAILY, SHARED_BUDGETS.AI_ANSWERS),
  asyncHandler(aiController.sendConversationMessage),
);
// A regenerate is a full model call, so it spends the same budget as a send.
aiRouter.post(
  "/conversations/:id/messages/:messageId/regenerate",
  rateLimits(LIMITS.ASK_BURST, LIMITS.ASK_HOURLY, LIMITS.ASK_DAILY, SHARED_BUDGETS.AI_ANSWERS),
  asyncHandler(aiController.regenerateAnswer),
);
// Switching versions makes no model call: the write guard only, like feedback.
aiRouter.patch(
  "/conversations/:id/messages/:messageId/active",
  asyncHandler(aiController.setActiveVersion),
);

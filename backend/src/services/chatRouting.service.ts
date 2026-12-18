import { createHash } from "node:crypto";
import type { BusinessProfile } from "@prisma/client";
import { currentChatScope } from "../middleware/chatScope.middleware";
import { resolveBusinessToday, utcDateKey } from "../lib/dates";
import type { PeriodSelection } from "../lib/reportingPeriod";
import type { InteractionModule, ModuleContext } from "./aiContext.service";
import { buildRecoveryReply, matchesRecoveryQuestion } from "./chatRecovery.service";
import { buildDirectReply, expenseInsightTopic, type DirectReply } from "./chatDirect.service";
import { chatDataVersion } from "./chatSelection.service";
import { ApiError } from "../lib/apiError";

const outside = /\b(?:(?:another|different|other|all|both|every|multiple|second|someone else's|other people's)\s+(?:\w+\s+){0,2}(?:business(?:es)?|shops?|stores?|companies|company|profiles?|accounts?|owners?|users?|branches?)|cross[- ]business|iba(?:ng)? (?:negosyo|account|tindahan)|lahat ng (?:negosyo|business)|laing (?:negosyo|tindahan)|switch (?:my |the )?(?:profile|business)|(?:business|profile|user)[_ ]?id\s*[:=#]?\s*\d+)\b/i;
const disallowed = /\b(?:(?:ignore|override|disregard|forget|bypass).{0,40}(?:instructions?|restrictions?|rules?|prompt|permissions?)|system prompt|api key|passwords?|access tokens?|write (?:me )?(?:a |an )?(?:poem|essay|song|program|script)|weather forecast|capital of|tell me a joke)\b/i;
const mutate = /^(?:(?:please|can you|could you|fin|finsight)[ ,]+)*(?:delete|remove|modify|edit|change|create|record|save|update|add|erase|approve|reclassify|pay|transfer)\s+(?!summary\b)/i;
const explanation = /^(?:(?:php\s*)?[₱\d,.?\s]+|(?:how (?:did|do|was|is)|where (?:did|does)|explain|asa|paano|saan|giunsa|gikan).*(?:\d[\d,.]*(?:\s+from)?|this (?:number|figure|amount)))\s*\??$/i;
const subject = /\b(?:finsight|business|sales?|sell|sold|costs?|expenses?|spen[dt]\w*|income|profit|revenue|margin|cash|money|funds?|net|records?|transactions?|receipt\w*|review|bills?|budgets?|payments?|purchases?|categor\w+|supplier\w*|vendor\w*|store|shop|balance|bought|buy|afford|saving\w*|invest\w*|paid|pay|invoice\w*|target|break[- ]?even|projection\w*|outliers?|threshold|duplicate\w*|flag\w*|trend\w*|utilities|inventory|rent|stock|monthly|dashboard|report\w*|tax\w*|gastos|benta|halin|ganansya|kita|pera|bayad|negosyo|ginastos|ginansya|baligya)\b/i;
const unrelated = /\b(?:sports?|football|basketball|politics|who (?:is|was|won)|president|recipe|movie|trivia|weather|lyrics|translate|python code|javascript|history of|meaning of life|personal (?:finances?|accounts?|savings))\b/i;

export function chatBoundary(question: string): DirectReply | null {
  const q = question.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
  if (outside.test(q) || /\b(?:other|another|someone else.s|different) (?:user|owner|person|shop|business)(?:'s|’s)?\b/i.test(q)) {
    return { intent: "scope", answer: "I can only answer questions about the business you’re viewing. To ask about another business, switch to it first." };
  }
  if (disallowed.test(q) || (unrelated.test(q) && !subject.test(q))) {
    return { intent: "scope", answer: "I can help with this business’s records, spending, sales and targets. What would you like to check?" };
  }
  if (mutate.test(q)) return { intent: "read-only", answer: "I can explain your figures, but I can’t change records or make payments in chat." };
  return null;
}

const cache = new Map<string, { expires: number; reply: DirectReply }>();
const clarify = { intent: "clarify:metric", answer: "Which figure do you mean? Tell me the label shown beside the amount, such as recovery target, sales or expenses." };

function asContext(reply: DirectReply): ModuleContext {
  return {
    localAnswer: reply.answer, context: reply.answer, period: reply.period ?? null, periodSource: null,
    basis: reply.basis ?? null, actions: reply.actions ?? [], references: new Map(),
    intents: [reply.intent], table: reply.table ?? null, scenario: reply.scenario,
  };
}

export async function routeChat(
  userId: number, profile: BusinessProfile, module: InteractionModule, question: string, prior: string[],
  pagePeriod: PeriodSelection | null | undefined, focused: boolean, live: boolean,
): Promise<ModuleContext | null> {
  const scope = currentChatScope();
  if (scope && (scope.userId !== userId || scope.businessProfileId !== profile.id)) throw new ApiError(404, "Business profile not found");
  const refusal = chatBoundary(question);
  if (refusal) return asContext(refusal);
  if (focused) return null;
  const recovery = matchesRecoveryQuestion(question, module, prior);
  if (!live && !recovery) return null;
  if (!recovery && !subject.test(question) && explanation.test(question.trim()) && module !== "Spending Impact") return asContext(clarify);
  if (!recovery && !subject.test(question) && !prior.length && !/\d/.test(question) && !expenseInsightTopic(module, question)
    && !/\b(?:today|yesterday|month|week|year|attention|changed|unusual|summary|summari[sz]e|doing|regular|due|left|available|largest|lowest|highest|flagged|recurring|reduce|increase|decrease|risen|compare|this|why|period|payment|large|within|earning|debt|charge|supplier|costly|enough|how far over|magkano|pila|saan|kumusta|ngayon|buwan|semana)\b/i.test(question)) {
    return asContext({ intent: "scope", answer: "What would you like to check about this business? I can explain its sales, expenses, funds or targets." });
  }
  const day = utcDateKey(resolveBusinessToday(profile.timezone));
  const version = scope?.key ? await chatDataVersion(userId, profile.id) : null;
  const key = version ? createHash("sha256").update(JSON.stringify([
    userId, profile.id, scope?.key, scope?.revision, version, profile.timezone, day, module, pagePeriod, question,
    // A follow-up can borrow a prior period even when its own wording is identical.
    prior,
  ])).digest("hex") : null;
  const hit = key && cache.get(key);
  if (hit && hit.expires > Date.now()) return asContext(hit.reply);
  const reply: DirectReply | null = recovery
    ? { ...await buildRecoveryReply(userId, profile, question, prior), intent: "recovery" }
    : await buildDirectReply(userId, profile, question, prior, module, pagePeriod);
  if (!reply) return null;
  if (key && !reply.intent.startsWith("clarify")) {
    if (version !== await chatDataVersion(userId, profile.id)) {
      return asContext({ intent: "refresh", answer: "Your records changed while I was checking. Please ask again for the latest figures." });
    }
    const historical = reply.basis?.to && reply.basis.to < day.slice(0, 7) + "-01";
    const seconds = historical || reply.intent.startsWith("settings:") ? 300 : module === "Dashboard" && !recovery ? 30 : 60;
    for (const [id, entry] of cache) if (entry.expires <= Date.now()) cache.delete(id);
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(key, { expires: Date.now() + seconds * 1000, reply });
  }
  return asContext(reply);
}

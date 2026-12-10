import type { AiTokenUsageFeature } from "@prisma/client";
import { prisma } from "../config/prisma";

export type GeminiUsageContext = {
  feature: AiTokenUsageFeature;
  requestedModel: string;
  usedFallbackKey: boolean;
};

type GeminiUsageMetadata = {
  promptTokenCount?: unknown;
  candidatesTokenCount?: unknown;
  thoughtsTokenCount?: unknown;
};

const GEMINI_MODEL_NAME = /^(?:models\/)?(gemini-[a-z0-9][a-z0-9._-]{0,120})$/i;

function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647
    ? value
    : undefined;
}

export function recordGeminiUsage(data: unknown, context: GeminiUsageContext): void {
  const response = data as { usageMetadata?: GeminiUsageMetadata; modelVersion?: unknown } | null;
  const usage = response?.usageMetadata;
  const inputTokens = tokenCount(usage?.promptTokenCount);
  const outputTokens = tokenCount(usage?.candidatesTokenCount);
  const thinkingTokens = tokenCount(usage?.thoughtsTokenCount);
  if (inputTokens === undefined && outputTokens === undefined && thinkingTokens === undefined) return;

  const reportedModel = typeof response?.modelVersion === "string"
    ? GEMINI_MODEL_NAME.exec(response.modelVersion)?.[1]
    : undefined;
  const row = {
    createdAt: new Date(),
    feature: context.feature,
    model: reportedModel ?? context.requestedModel,
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    thinkingTokens: thinkingTokens ?? 0,
    usedFallbackKey: context.usedFallbackKey,
  };

  void Promise.resolve()
    .then(() => prisma.aiTokenUsage.create({ data: row }))
    .catch(() => undefined);
}

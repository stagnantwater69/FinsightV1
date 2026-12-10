import type { AiTokenUsageFeature } from "@prisma/client";
import { ESTIMATED_GEMINI_USD_PER_MILLION, ESTIMATED_PHP_PER_USD } from "../config/geminiPricing";
import { USAGE_CYCLE_TIMEZONE } from "../config/plans";
import { prisma } from "../config/prisma";
import { resolveBusinessToday, utcAddDays, utcDateKey } from "../lib/dates";
import { usageCycle, usageCycleDateToInstant } from "./usage.service";

const REPORT_DAYS = 30;
const RETENTION_DAYS = 400;
const RETENTION_BATCH_SIZE = 1_000;

type TokenTotals = {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
};
type EstimatedCost = { low: number; high: number };
type DailySqlRow = {
  date: string;
  feature: AiTokenUsageFeature;
  inputTokens: bigint;
  outputTokens: bigint;
  thinkingTokens: bigint;
  calls: bigint;
};

function estimateCost(model: string, tokens: TokenTotals): EstimatedCost | null {
  const rates = ESTIMATED_GEMINI_USD_PER_MILLION[model];
  if (!rates?.input || !rates.output || !rates.thinking || ESTIMATED_PHP_PER_USD === null) return null;

  const usdToCentavosPerToken = ESTIMATED_PHP_PER_USD * 100 / 1_000_000;
  return {
    low: usdToCentavosPerToken * (
      tokens.inputTokens * rates.input.low + tokens.outputTokens * rates.output.low + tokens.thinkingTokens * rates.thinking.low
    ),
    high: usdToCentavosPerToken * (
      tokens.inputTokens * rates.input.high + tokens.outputTokens * rates.output.high + tokens.thinkingTokens * rates.thinking.high
    ),
  };
}

function roundCost(cost: EstimatedCost | null): EstimatedCost | null {
  return cost && { low: Math.floor(cost.low), high: Math.ceil(cost.high) };
}

export async function aiUsageReport(now = new Date()) {
  const firstDay = utcAddDays(resolveBusinessToday(USAGE_CYCLE_TIMEZONE, now), 1 - REPORT_DAYS);
  const firstDayInstant = usageCycleDateToInstant(firstDay);
  const { cycleStart } = usageCycle(now);

  const [dailyRows, monthlyRows] = await Promise.all([
    prisma.$queryRaw<DailySqlRow[]>`
      SELECT to_char("AiTokenUsage_CreatedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${USAGE_CYCLE_TIMEZONE}, 'YYYY-MM-DD') AS date,
        "AiTokenUsage_Feature"::text AS feature,
        SUM("AiTokenUsage_InputTokens") AS "inputTokens",
        SUM("AiTokenUsage_OutputTokens") AS "outputTokens",
        SUM("AiTokenUsage_ThinkingTokens") AS "thinkingTokens",
        COUNT(*) AS calls
      FROM "AiTokenUsage"
      WHERE "AiTokenUsage_CreatedAt" >= (${firstDayInstant}::timestamptz AT TIME ZONE 'UTC')
        AND "AiTokenUsage_CreatedAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
      GROUP BY 1, 2
      ORDER BY 1, 2
    `,
    prisma.aiTokenUsage.groupBy({
      by: ["model"],
      where: { createdAt: { gte: usageCycleDateToInstant(cycleStart), lte: now } },
      _sum: { inputTokens: true, outputTokens: true, thinkingTokens: true },
      _count: { _all: true },
      orderBy: { model: "asc" },
    }),
  ]);

  const days = new Map<string, (TokenTotals & { feature: AiTokenUsageFeature; calls: number })[]>();
  for (const row of dailyRows) {
    const features = days.get(row.date) ?? [];
    features.push({
      feature: row.feature,
      inputTokens: Number(row.inputTokens),
      outputTokens: Number(row.outputTokens),
      thinkingTokens: Number(row.thinkingTokens),
      calls: Number(row.calls),
    });
    days.set(row.date, features);
  }
  const daily = Array.from({ length: REPORT_DAYS }, (_, i) => {
    const date = utcDateKey(utcAddDays(firstDay, i));
    return { date, features: days.get(date) ?? [] };
  });

  let totalEstimate: EstimatedCost | null = monthlyRows.length ? { low: 0, high: 0 } : null;
  const monthlyByModel = monthlyRows.map(({ model, _sum, _count }) => {
    const tokens = {
      inputTokens: _sum.inputTokens ?? 0,
      outputTokens: _sum.outputTokens ?? 0,
      thinkingTokens: _sum.thinkingTokens ?? 0,
    };
    const estimate = estimateCost(model, tokens);
    totalEstimate = totalEstimate && estimate && {
      low: totalEstimate.low + estimate.low,
      high: totalEstimate.high + estimate.high,
    };
    return { model, ...tokens, calls: _count._all, estimatedCostCentavos: roundCost(estimate) };
  });
  return { daily, monthlyByModel, estimatedCostCentavos: roundCost(totalEstimate) };
}

export async function sweepAiTokenUsage(now = new Date()): Promise<number> {
  const cutoff = utcAddDays(now, -RETENTION_DAYS);
  return prisma.$executeRaw`
    DELETE FROM "AiTokenUsage"
    WHERE "AiTokenUsage_ID" IN (
      SELECT "AiTokenUsage_ID"
      FROM "AiTokenUsage"
      WHERE "AiTokenUsage_CreatedAt" < (${cutoff}::timestamptz AT TIME ZONE 'UTC')
      ORDER BY "AiTokenUsage_CreatedAt", "AiTokenUsage_ID"
      LIMIT ${RETENTION_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
  `;
}

// Keep the model names as named constants — Google and OpenRouter rename
// or deprecate models often. If a call starts failing with a 404/"model
// not found", check https://ai.google.dev/gemini-api/docs/models (Gemini)
// or https://openrouter.ai/models (OpenRouter) before assuming the
// integration itself broke.
// Receipts stay on the model the provider gate (receiptProvider.ts
// supportedVersion) and its calibration were measured against; changing it
// needs a fresh receipt benchmark, not just a rename.
export const RECEIPT_GEMINI_MODEL = "gemini-3.5-flash-lite";

// 2026-12-09, measured live: chat, categories and purchase review use
// gemini-3.5-flash (full Flash, a step up from flash-lite) with minimal
// thinking. 3.8-flash and the gemini-4-* models cannot switch thinking off,
// so hidden thinking ate the small output caps below and returned empty
// answers; 3.1-pro is thinking-only.
export const CHAT_GEMINI_MODEL = "gemini-3.5-flash";

type EstimatedRate = { low: number; high: number };
type EstimatedModelRates = {
  input: EstimatedRate | null;
  output: EstimatedRate | null;
  thinking: EstimatedRate | null;
};

// TODO: Fill in USD per million tokens from https://ai.google.dev/gemini-api/docs/pricing.
// Use the same low and high when only one rate applies. Key additional model
// versions by the exact name Gemini returns. The rates are estimates only.
export const ESTIMATED_GEMINI_USD_PER_MILLION: Readonly<Partial<Record<string, EstimatedModelRates>>> = {
  [RECEIPT_GEMINI_MODEL]: { input: null, output: null, thinking: null },
  [CHAT_GEMINI_MODEL]: { input: null, output: null, thinking: null },
};

// TODO: Supply an estimated peso conversion rate (PHP per USD).
export const ESTIMATED_PHP_PER_USD: number | null = null;

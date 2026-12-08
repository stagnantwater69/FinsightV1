import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opt-in provider modes (RECEIPT_PROVIDER_ROUTING=always and
 * RECEIPT_PROVIDER_CONSENT_MODE=automatic). Every test here also pins the
 * default: with neither setting present the gate behaves exactly as Phase 2
 * shipped it — Tesseract first, provider only as rescue, explicit owner tap.
 */

vi.mock("../../src/services/storage.service", async () => {
  const { tinyReceiptJpeg } = await import("../helpers/receiptImageFixtures");
  const storedBytes = tinyReceiptJpeg();
  return {
    inspectReceiptImage: vi.fn(async () => ({ sizeBytes: storedBytes.length, mimetype: "image/jpeg" })),
    downloadReceiptImageBounded: vi.fn(async () => storedBytes),
  };
});

const { ocrText } = vi.hoisted(() => ({
  ocrText: { value: "LOCAL STORE\n2026-09-01\nRice 100.00\nTOTAL PHP 100.00" },
}));

vi.mock("../../src/services/ocr.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/ocr.service")>();
  return {
    ...actual,
    extractReceipt: vi.fn(async () => ({ text: ocrText.value, confidence: 95, lines: [] })),
  };
});

const { adapterExtract, adapterMode, adapterExtraction } = vi.hoisted(() => ({
  adapterExtract: { current: vi.fn() },
  adapterMode: { value: "succeed" as "succeed" | "throw" | "rate-limited" | "no-evidence" },
  /** Field overrides applied to the provider's normalized extraction. */
  adapterExtraction: { value: {} as Record<string, unknown> },
}));

vi.mock("../../src/services/receiptScan/providerAdapters", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/receiptScan/providerAdapters")>();
  const { successfulOutcome } = await import("../helpers/receiptProviderFixtures");
  return {
    ...actual,
    createGeminiReceiptAdapter: () => ({
      provider: "gemini" as const,
      providerVersion: "gemini-3.5-flash-lite",
      extract: adapterExtract.current.mockImplementation(async (request) => {
        if (adapterMode.value === "throw") throw new Error("mocked provider outage");
        if (adapterMode.value === "no-evidence") {
          return successfulOutcome(request, {
            status: "FAILED",
            outcomeCode: "NO_RECEIPT_EVIDENCE",
            finalBillableUnits: 1,
            retryAfterMs: null,
            extraction: null,
          });
        }
        if (adapterMode.value === "rate-limited") {
          return successfulOutcome(request, {
            status: "FAILED",
            outcomeCode: "RATE_LIMITED",
            finalBillableUnits: 0,
            retryAfterMs: null,
            extraction: null,
          });
        }
        const outcome = successfulOutcome(request);
        return { ...outcome, extraction: { ...outcome.extraction, ...adapterExtraction.value } };
      }),
    }),
  };
});

import { logger } from "../../src/config/logger";
import { prisma } from "../../src/config/prisma";
import { getReceiptProviderConfiguration } from "../../src/config/receiptProvider";
import {
  getReceiptProviderConsentState,
  grantReceiptProviderConsent,
  revokeReceiptProviderConsent,
} from "../../src/services/receiptProviderConsent.service";
import {
  dispatchReceiptProviderRescue,
  type ReceiptProviderDispatchInput,
} from "../../src/services/receiptProviderDispatch.service";
import { runReceiptWorkerOnce } from "../../src/services/receiptScan/worker";
import { downloadReceiptImageBounded } from "../../src/services/storage.service";
import {
  MOCK_PROVIDER_BYTES,
  MOCK_PROVIDER_SHA256,
  localExtraction,
  rescueDecision,
  successfulOutcome,
} from "../helpers/receiptProviderFixtures";
import { disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

const TEST_WORKER_ID = "receipt-provider-modes-worker";

function enableMockedGeminiProvider(overrides: NodeJS.ProcessEnv = {}) {
  const values: NodeJS.ProcessEnv = {
    RECEIPT_PROVIDER_DISPATCH_ENABLED: "true",
    RECEIPT_PROVIDER_KILL_SWITCH: "false",
    RECEIPT_PROVIDER_DATA_TERMS_APPROVED: "true",
    RECEIPT_PROVIDER: "gemini",
    RECEIPT_PROVIDER_VERSION: "gemini-3.5-flash-lite",
    RECEIPT_PROVIDER_REGION: "global",
    RECEIPT_PROVIDER_RETENTION_HOURS: "0",
    RECEIPT_PROVIDER_ROUTING_CALIBRATED: "true",
    RECEIPT_PROVIDER_CALIBRATION_VERSION: "routing-v1",
    RECEIPT_PROVIDER_MONTHLY_UNIT_LIMIT: "10",
    RECEIPT_PROVIDER_BUSINESS_MONTHLY_UNIT_LIMIT: "10",
    GOOGLE_GEMINI_API_KEY: "mocked-provider-key",
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}

function consentTerms() {
  return {
    provider: "gemini" as const,
    policyVersion: "receipt-provider-policy-v1",
    purpose: "RECEIPT_EXTRACTION" as const,
    dataClasses: ["RECEIPT_IMAGE", "DERIVED_RECEIPT_IMAGE"] as ["RECEIPT_IMAGE", "DERIVED_RECEIPT_IMAGE"],
    region: "global",
    retentionHours: 0,
    trainingAllowed: false as const,
  };
}

async function queuedScan(businessProfileId: number, suffix: string) {
  return prisma.receiptScan.create({
    data: {
      businessProfileId,
      imageFile: `${businessProfileId}/${suffix}.jpg`,
      processingStatus: "Processing",
      confirmationStatus: "Pending",
      pages: { create: [{ pageNumber: 1, imageFile: `${businessProfileId}/${suffix}.jpg` }] },
    },
  });
}

async function leasedScan(businessProfileId: number, suffix: string) {
  const now = new Date();
  return prisma.receiptScan.create({
    data: {
      businessProfileId,
      imageFile: `${businessProfileId}/${suffix}.jpg`,
      confirmationStatus: "Pending",
      processingStatus: "Processing",
      processingWorkerId: TEST_WORKER_ID,
      processingAttemptCount: 1,
      processingStartedAt: now,
      processingHeartbeatAt: now,
    },
  });
}

function dispatchInput(
  businessProfileId: number,
  receiptScanId: number,
  overrides: Partial<ReceiptProviderDispatchInput> = {},
): ReceiptProviderDispatchInput {
  return {
    businessProfileId,
    receiptScanId,
    processingLease: { workerId: TEST_WORKER_ID, attempt: 1 },
    rescueDecision: rescueDecision(),
    localExtraction: localExtraction(),
    pages: [{
      pageNumber: 1,
      dataClass: "RECEIPT_IMAGE",
      mediaType: "image/jpeg",
      inputSha256: MOCK_PROVIDER_SHA256,
      loadBytes: vi.fn(async () => MOCK_PROVIDER_BYTES),
    }],
    preprocessingVersion: "preprocess-v1",
    normalizedSchemaVersion: "normalized-v1",
    ...overrides,
  };
}

function directAdapter() {
  return {
    provider: "gemini" as const,
    providerVersion: "gemini-3.5-flash-lite",
    extract: vi.fn(async (request) => successfulOutcome(request)),
  };
}

/** Moves every dispatch past the one-minute cooldown, keeping its timestamps in order. */
async function ageDispatchesPastCooldown() {
  await prisma.$executeRaw`
    UPDATE "ExternalProviderDispatch" SET
      "ExternalProviderDispatch_CreatedAt" = "ExternalProviderDispatch_CreatedAt" - interval '61 seconds',
      "ExternalProviderDispatch_SubmittedAt" = "ExternalProviderDispatch_SubmittedAt" - interval '61 seconds',
      "ExternalProviderDispatch_CompletedAt" = "ExternalProviderDispatch_CompletedAt" - interval '61 seconds',
      "ExternalProviderDispatch_ProviderRetryAt" = "ExternalProviderDispatch_ProviderRetryAt" - interval '61 seconds'
  `;
}

async function extractorVersions(scanId: number) {
  const scan = await prisma.receiptScan.findUniqueOrThrow({ where: { id: scanId } });
  return {
    processingStatus: scan.processingStatus,
    processingErrorCode: scan.processingErrorCode,
    vendor: scan.extractedVendor,
    versions: scan.extractorVersions as Record<string, unknown>,
  };
}

async function storedFields(scanId: number) {
  const scan = await prisma.receiptScan.findUniqueOrThrow({ where: { id: scanId }, include: { items: true } });
  const evidence = (scan.fieldEvidence ?? {}) as Record<string, { source: string }>;
  return {
    items: scan.items.map((item) => item.name),
    vendor: scan.extractedVendor,
    date: scan.extractedDate?.toISOString().slice(0, 10) ?? null,
    amount: scan.extractedAmount === null ? null : Number(scan.extractedAmount),
    sources: Object.fromEntries(Object.entries(evidence).map(([field, entry]) => [field, entry.source])),
    warnings: ((scan.warnings ?? []) as { code: string; field?: string }[]).map((w) => `${w.code}:${w.field ?? ""}`),
  };
}

beforeEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  adapterExtract.current = vi.fn();
  adapterMode.value = "succeed";
  adapterExtraction.value = {};
  ocrText.value = "LOCAL STORE\n2026-09-01\nRice 100.00\nTOTAL PHP 100.00";
  enableMockedGeminiProvider();
  await resetDb();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await disconnectDb();
});

describe("RECEIPT_PROVIDER_ROUTING", () => {
  it("keeps a clean local read off the provider by default", async () => {
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "default-clean");

    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(adapterExtract.current).not.toHaveBeenCalled();
    expect(await prisma.externalProviderDispatch.count()).toBe(0);
    const stored = await extractorVersions(scan.id);
    expect(stored).toMatchObject({ processingStatus: "Complete", processingErrorCode: null, vendor: "LOCAL STORE" });
    expect(stored.versions.providerGateCode).toBe("PROVIDER_NOT_REQUESTED");
    expect(stored.versions.rescueReasonCodes).not.toContain("PROVIDER_ROUTING_ALWAYS");
  });

  it("sends a clean local read to the provider under always routing and records the policy reason", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "always-clean");

    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(adapterExtract.current).toHaveBeenCalledTimes(1);
    const dispatch = await prisma.externalProviderDispatch.findFirstOrThrow();
    expect(dispatch).toMatchObject({
      businessProfileId: owner.profile.id,
      receiptScanId: scan.id,
      status: "SUCCEEDED",
      rescueReasonCode: "PROVIDER_ROUTING_ALWAYS",
    });
    const stored = await extractorVersions(scan.id);
    expect(stored).toMatchObject({ processingStatus: "Complete", processingErrorCode: null });
    expect(stored.versions.providerGateCode).toBe("PROVIDER_OK");
    expect(stored.versions.rescueReasonCodes).toContain("PROVIDER_ROUTING_ALWAYS");
  });

  it("keeps the local result when the provider fails under always routing", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    adapterMode.value = "throw";
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "always-outage");

    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(adapterExtract.current).toHaveBeenCalledTimes(1);
    expect(await prisma.externalProviderDispatch.count()).toBe(1);
    const stored = await extractorVersions(scan.id);
    expect(stored).toMatchObject({ processingStatus: "Complete", vendor: "LOCAL STORE" });
    expect(stored.versions.providerGateCode).not.toBe("PROVIDER_OK");
  });

  it("asks the provider while OCR is still reading, and still fills empty fields from the local read", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    // The provider reads no store name; the local read has one.
    adapterExtraction.value = { vendor: { value: null, evidence: null } };
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "always-overlap");
    const { extractReceipt } = await import("../../src/services/ocr.service");
    let providerCalledDuringOcr = false;
    vi.mocked(extractReceipt).mockImplementationOnce(async () => {
      // A sequential worker would only call the provider after this returns.
      const deadline = Date.now() + 5_000;
      while (adapterExtract.current.mock.calls.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      providerCalledDuringOcr = adapterExtract.current.mock.calls.length > 0;
      return { text: ocrText.value, confidence: 95, lines: [] };
    });

    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(providerCalledDuringOcr).toBe(true);
    const stored = await storedFields(scan.id);
    expect(stored.vendor).toBe("LOCAL STORE");
    expect(stored.sources.vendor).toBe("ocr");
    expect((await extractorVersions(scan.id)).versions.providerGateCode).toBe("PROVIDER_OK");
  });

  it("waits out a rate limit and then reads with the provider, without a second charge", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    adapterMode.value = "rate-limited";
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "always-rate-limited");

    const before = Date.now();
    expect(await runReceiptWorkerOnce()).toBe(true);

    // Not finished on the local read, not failed: back in the queue for the quota.
    const waiting = await prisma.receiptScan.findUniqueOrThrow({ where: { id: scan.id } });
    expect(waiting).toMatchObject({
      processingStatus: "Processing",
      processingErrorCode: null,
      processingWorkerId: null,
      processingAttemptCount: 1,
      extractedVendor: null,
    });
    expect(waiting.nextProcessingAttemptAt.getTime()).toBeGreaterThanOrEqual(before + 59_000);
    expect(await prisma.externalProviderDispatch.findFirstOrThrow()).toMatchObject({
      status: "FAILED",
      outcomeCode: "RATE_LIMITED",
      finalBillableUnits: 0,
    });

    // A minute later the quota has room again.
    await ageDispatchesPastCooldown();
    await prisma.receiptScan.update({ where: { id: scan.id }, data: { nextProcessingAttemptAt: new Date() } });
    adapterMode.value = "succeed";
    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(adapterExtract.current).toHaveBeenCalledTimes(2);
    const stored = await extractorVersions(scan.id);
    expect(stored).toMatchObject({ processingStatus: "Complete", processingErrorCode: null });
    expect(stored.versions.providerGateCode).toBe("PROVIDER_OK");
    // The same row was re-armed, not duplicated, and only the answer is billed.
    expect(await prisma.externalProviderDispatch.count()).toBe(1);
    expect(await prisma.externalProviderDispatch.findFirstOrThrow()).toMatchObject({
      status: "SUCCEEDED",
      finalBillableUnits: 2,
    });
    const budgets = await prisma.externalProviderBudget.findMany();
    expect(budgets.every((budget) => budget.reservedUnits === 0 && budget.usedUnits === 2)).toBe(true);
  });

  it("keeps the local read on the last attempt rather than waiting again", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    adapterMode.value = "rate-limited";
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "always-rate-limited-last");
    await prisma.receiptScan.update({ where: { id: scan.id }, data: { processingAttemptCount: 2 } });

    expect(await runReceiptWorkerOnce()).toBe(true);

    const stored = await extractorVersions(scan.id);
    expect(stored).toMatchObject({ processingStatus: "Complete", vendor: "LOCAL STORE" });
    expect(stored.versions.providerGateCode).not.toBe("PROVIDER_OK");
  });

  it("finishes a photo that is plainly not a receipt now instead of waiting for the provider", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    adapterMode.value = "rate-limited";
    ocrText.value = "hello\nworld";
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "not-a-receipt");

    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(adapterExtract.current).toHaveBeenCalledTimes(1);
    const stored = await prisma.receiptScan.findUniqueOrThrow({ where: { id: scan.id } });
    expect(stored).toMatchObject({ processingStatus: "Complete", processingAttemptCount: 1 });
    expect((stored.receiptLikelihood as { outcome: string }).outcome).toBe("obvious-non-receipt");
  });

  it("marks a doubtful photo as not a receipt when the provider found nothing, billed once", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    adapterMode.value = "no-evidence";
    ocrText.value = "amount 250.00\nsome words here\nmore words here";
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "provider-no-evidence");

    expect(await runReceiptWorkerOnce()).toBe(true);

    const stored = await prisma.receiptScan.findUniqueOrThrow({ where: { id: scan.id } });
    expect(stored).toMatchObject({ processingStatus: "Complete", processingAttemptCount: 1 });
    expect((stored.receiptLikelihood as { outcome: string }).outcome).toBe("obvious-non-receipt");
    expect(await prisma.externalProviderDispatch.findFirstOrThrow()).toMatchObject({
      status: "FAILED",
      outcomeCode: "NO_RECEIPT_EVIDENCE",
      finalBillableUnits: 1,
    });
  });

  it("never re-sends a refusal that was billed", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await leasedScan(owner.profile.id, "always-billed-refusal");
    // The extraction answered and was billed; the verifier was then rate limited.
    const adapter = {
      provider: "gemini" as const,
      providerVersion: "gemini-3.5-flash-lite",
      extract: vi.fn(async (request) => successfulOutcome(request, {
        status: "FAILED",
        outcomeCode: "RATE_LIMITED",
        finalBillableUnits: 1,
        retryAfterMs: null,
        extraction: null,
      })),
    };
    const input = dispatchInput(owner.profile.id, scan.id, {
      rescueDecision: rescueDecision({ reasons: ["PROVIDER_ROUTING_ALWAYS"] }),
    });

    const first = await dispatchReceiptProviderRescue(input, { adapter, configuration: getReceiptProviderConfiguration() });
    await ageDispatchesPastCooldown();
    const second = await dispatchReceiptProviderRescue(input, { adapter, configuration: getReceiptProviderConfiguration() });

    expect(first.retryAt).toBeNull();
    expect(second.code).toBe("PROVIDER_DISPATCH_ALREADY_ATTEMPTED");
    expect(adapter.extract).toHaveBeenCalledTimes(1);
  });

  /*
   * The apps watch a scan for three minutes and the worker waits at most
   * twice, so only a short wait is worth holding the scan for.
   */
  function refusingAdapter(outcomeCode: "RATE_LIMITED" | "AUTH_ERROR", retryAfterMs: number | null) {
    return {
      provider: "gemini" as const,
      providerVersion: "gemini-3.5-flash-lite",
      extract: vi.fn(async (request) => successfulOutcome(request, {
        status: "FAILED",
        outcomeCode,
        finalBillableUnits: 0,
        retryAfterMs,
        extraction: null,
      })),
    };
  }

  it("waits a rate limit's minute, but not an hour-long Retry-After", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const decision = rescueDecision({ reasons: ["PROVIDER_ROUTING_ALWAYS"] });
    const config = getReceiptProviderConfiguration();

    const shortScan = await leasedScan(owner.profile.id, "rate-limit-minute");
    const minute = await dispatchReceiptProviderRescue(
      dispatchInput(owner.profile.id, shortScan.id, { rescueDecision: decision }),
      { adapter: refusingAdapter("RATE_LIMITED", null), configuration: config },
    );
    expect(minute.retryAt).not.toBeNull();

    await ageDispatchesPastCooldown();
    const longScan = await leasedScan(owner.profile.id, "rate-limit-hour");
    const hour = await dispatchReceiptProviderRescue(
      dispatchInput(owner.profile.id, longScan.id, { rescueDecision: decision }),
      { adapter: refusingAdapter("RATE_LIMITED", 60 * 60 * 1000), configuration: config },
    );
    expect(hour.dispatchStatus).toBe("FAILED");
    expect(hour.retryAt).toBeNull();
  });

  it("does not hold scans for an authentication refusal, which waiting cannot fix", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const decision = rescueDecision({ reasons: ["PROVIDER_ROUTING_ALWAYS"] });
    const config = getReceiptProviderConfiguration();
    const refused = await leasedScan(owner.profile.id, "auth-refused");
    await dispatchReceiptProviderRescue(
      dispatchInput(owner.profile.id, refused.id, { rescueDecision: decision }),
      { adapter: refusingAdapter("AUTH_ERROR", null), configuration: config },
    );

    // The next scan meets the five-minute authentication cooldown.
    const next = await leasedScan(owner.profile.id, "auth-cooldown");
    const gate = await dispatchReceiptProviderRescue(
      dispatchInput(owner.profile.id, next.id, { rescueDecision: decision }),
      { adapter: refusingAdapter("AUTH_ERROR", null), configuration: config },
    );
    expect(gate.code).toBe("PROVIDER_COOLDOWN_ACTIVE");
    expect(gate.retryAt).toBeNull();
  });

  it("does not request the provider under always routing while the configuration is not operational", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always", RECEIPT_PROVIDER_KILL_SWITCH: "true" });
    const owner = await makeOwnerWithProfile();
    const scan = await queuedScan(owner.profile.id, "always-killed");

    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(adapterExtract.current).not.toHaveBeenCalled();
    expect(await prisma.externalProviderDispatch.count()).toBe(0);
    const stored = await extractorVersions(scan.id);
    expect(stored).toMatchObject({ processingStatus: "Complete", vendor: "LOCAL STORE" });
    expect(stored.versions.rescueReasonCodes).not.toContain("PROVIDER_ROUTING_ALWAYS");
  });

  it("dispatches an always-routing decision through the gate once and replays it, never calling twice", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await leasedScan(owner.profile.id, "always-direct");
    const adapter = directAdapter();
    const input = dispatchInput(owner.profile.id, scan.id, {
      rescueDecision: rescueDecision({ reasons: ["PROVIDER_ROUTING_ALWAYS"] }),
    });

    const first = await dispatchReceiptProviderRescue(input, { adapter, configuration: getReceiptProviderConfiguration() });
    const budgetsAfterFirst = await prisma.externalProviderBudget.findMany({ orderBy: { id: "asc" } });
    const second = await dispatchReceiptProviderRescue(input, { adapter, configuration: getReceiptProviderConfiguration() });

    expect(first).toMatchObject({ code: "PROVIDER_OK", dispatched: true, dispatchStatus: "SUCCEEDED" });
    expect(second).toMatchObject({ code: "PROVIDER_OK", dispatched: true, dispatchStatus: "SUCCEEDED" });
    expect(second.merge).toEqual(first.merge);
    expect(adapter.extract).toHaveBeenCalledTimes(1);
    expect(await prisma.externalProviderDispatch.count()).toBe(1);
    expect(await prisma.externalProviderDispatch.findFirstOrThrow()).toMatchObject({
      rescueReasonCode: "PROVIDER_ROUTING_ALWAYS",
      finalBillableUnits: 2,
    });
    expect(await prisma.externalProviderBudget.findMany({ orderBy: { id: "asc" } })).toEqual(budgetsAfterFirst);
  });
});

/*
 * Which reading wins under always routing: the provider's, wherever it
 * answered; the local read fills what it left null. The one exception is a
 * locale-ambiguous date the provider merely read the other way round.
 */
describe("page bytes are not held for the whole scan", () => {
  /*
   * The gate's page evidence used to close over the buffer the OCR read had
   * already decoded. That kept every page's bytes resident from the read all
   * the way through parsing and persistence — including on the majority of
   * scans where no provider is called at all. At the 10 MiB object ceiling and
   * 8 pages that is 80 MiB per concurrent scan held for nothing.
   *
   * The observable consequence of the fix is that the page the gate actually
   * sends is re-downloaded at dispatch, instead of arriving free from a
   * closure. Counting the downloads is what distinguishes the two.
   */
  it("re-downloads the page it dispatches rather than carrying it from the read", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    await queuedScan(owner.profile.id, "lazy-bytes-dispatched");
    vi.mocked(downloadReceiptImageBounded).mockClear();

    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(adapterExtract.current).toHaveBeenCalledTimes(1);
    // One download for the OCR read of the single page, one for the dispatch.
    expect(downloadReceiptImageBounded).toHaveBeenCalledTimes(2);
  });

  it("downloads nothing extra when the gate decides not to call a provider", async () => {
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    await queuedScan(owner.profile.id, "lazy-bytes-skipped");
    vi.mocked(downloadReceiptImageBounded).mockClear();

    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(adapterExtract.current).not.toHaveBeenCalled();
    expect(downloadReceiptImageBounded).toHaveBeenCalledTimes(1);
  });
});

describe("provider merge against the local read", () => {
  const providerField = (value: string | number) => ({
    value,
    evidence: {
      source: "gemini",
      sourceVersion: "gemini-3.5-flash-lite",
      pageNumber: null,
      regionStatus: "UNAVAILABLE",
      region: null,
      confidenceBand: "MEDIUM",
      calibrationState: "UNCALIBRATED",
      validationState: "VALIDATED",
      validationCodes: ["FORMAT_VALID", "REGION_UNAVAILABLE", "OWNER_REVIEW_REQUIRED"],
    },
  });

  async function readWithProvider(suffix: string) {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, suffix);
    expect(await runReceiptWorkerOnce()).toBe(true);
    expect(adapterExtract.current).toHaveBeenCalledTimes(1);
    expect((await extractorVersions(scan.id)).versions.providerGateCode).toBe("PROVIDER_OK");
    return storedFields(scan.id);
  }

  it("replaces a misread vendor, an ambiguous date and an unreconciled total with the provider's reading", async () => {
    // A garbage header, "03/09/2026" (both parts <= 12), and an item that does not reach the total.
    ocrText.value = "bn eee ippines, Inc. i\n03/09/2026\nRice 60.00\nTOTAL PHP 100.00";
    adapterExtraction.value = { date: providerField("2026-09-14"), total: providerField(125) };

    const stored = await readWithProvider("merge-corrects");

    expect(stored).toMatchObject({ vendor: "Provider Store", date: "2026-09-14", amount: 125 });
    expect(stored.sources).toEqual({ vendor: "vision", date: "vision", amount: "vision" });
    expect(stored.warnings).not.toContain("AMBIGUOUS_DATE:date");
  });

  it("reads the provider first even over a clean local read, and keeps the local items it did not replace", async () => {
    // A loyalty-card expiry the parser mistakes for the date, plus items that reconcile locally.
    ocrText.value = "LOCAL STORE\nCard Expiry : 12/30/2056\nRice 100.00\nTOTAL PHP 100.00";
    adapterExtraction.value = { date: providerField("2026-09-01"), total: providerField(100) };

    const stored = await readWithProvider("merge-provider-first");

    expect(stored).toMatchObject({ vendor: "Provider Store", date: "2026-09-01", amount: 100 });
    expect(stored.sources).toMatchObject({ vendor: "vision", date: "vision", amount: "ocr" });
    expect(stored.items).toEqual(["Rice"]);
  });

  it("lets validated provider evidence replace a local total with no corroborating items", async () => {
    enableMockedGeminiProvider();
    ocrText.value = "2026-09-01\nTOTAL 100.00";
    adapterExtraction.value = { total: providerField(125) };
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "rescue-total-holds");

    expect(await runReceiptWorkerOnce()).toBe(true);
    expect(adapterExtract.current).toHaveBeenCalledTimes(1);

    const stored = await storedFields(scan.id);
    expect(stored.amount).toBe(125);
    expect(stored.sources.amount).toBe("vision");
  });

  it("keeps the parser's DD/MM reading of an ambiguous date when the provider only swaps day and month", async () => {
    ocrText.value = "LOCAL STORE\n03/09/2026\nRice 100.00\nTOTAL PHP 100.00";
    adapterExtraction.value = { date: providerField("2026-03-09") };

    const stored = await readWithProvider("merge-date-swap");

    expect(stored.date).toBe("2026-09-03");
    expect(stored.sources.date).toBe("ocr");
    expect(stored.warnings).toContain("AMBIGUOUS_DATE:date");
  });
});

// A validated provider vendor replaces even a clean header parse; the exception is a
// vendor the owner already confirmed, which snapVendorToHistory restores from the OCR text.
describe("rescue routing: vendor precedence", () => {
  const providerVendor = (value: string | null) => ({
    value,
    evidence: value === null ? null : {
      source: "gemini",
      sourceVersion: "gemini-3.5-flash-lite",
      pageNumber: null,
      regionStatus: "UNAVAILABLE",
      region: null,
      confidenceBand: "MEDIUM",
      calibrationState: "UNCALIBRATED",
      validationState: "VALIDATED",
      validationCodes: ["FORMAT_VALID", "REGION_UNAVAILABLE", "OWNER_REVIEW_REQUIRED"],
    },
  });

  async function rescueRead(suffix: string, before?: (owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>) => Promise<unknown>) {
    // A clean vendor line; the rescue opens only because the item does not reach the total.
    ocrText.value = "LOCAL STORE\n2026-09-01\nRice 60.00\nTOTAL PHP 100.00";
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    await before?.(owner);
    const scan = await queuedScan(owner.profile.id, suffix);
    expect(await runReceiptWorkerOnce()).toBe(true);
    expect(adapterExtract.current).toHaveBeenCalledTimes(1);
    const versions = (await extractorVersions(scan.id)).versions;
    expect(versions.providerGateCode).toBe("PROVIDER_OK");
    expect(versions.rescueReasonCodes).not.toContain("PROVIDER_ROUTING_ALWAYS");
    return storedFields(scan.id);
  }

  it("replaces a cleanly parsed local vendor with a differing validated provider vendor", async () => {
    adapterExtraction.value = { vendor: providerVendor("SM Savemore") };

    const stored = await rescueRead("rescue-vendor-differs");

    expect(stored.vendor).toBe("SM Savemore");
    expect(stored.sources.vendor).toBe("vision");
  });

  it("replaces a weak local vendor, here a total line misread as the header", async () => {
    adapterExtraction.value = { vendor: providerVendor("SM Savemore") };
    // No header line: the parser falls back to "TOTAL PHP 100.00" as the vendor.
    ocrText.value = "2026-09-01\nRice 60.00\nTOTAL PHP 100.00";
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    const scan = await queuedScan(owner.profile.id, "rescue-vendor-weak");

    expect(await runReceiptWorkerOnce()).toBe(true);
    expect(adapterExtract.current).toHaveBeenCalledTimes(1);

    const stored = await storedFields(scan.id);
    expect(stored.vendor).toBe("SM Savemore");
    expect(stored.sources.vendor).toBe("vision");
  });

  it("keeps the local spelling when both readings agree", async () => {
    adapterExtraction.value = { vendor: providerVendor("local store") };

    const stored = await rescueRead("rescue-vendor-agrees");

    expect(stored.vendor).toBe("LOCAL STORE");
    expect(stored.sources.vendor).toBe("ocr");
  });

  it("keeps the local vendor when the provider read none", async () => {
    adapterExtraction.value = { vendor: providerVendor(null) };

    const stored = await rescueRead("rescue-vendor-null");

    expect(stored.vendor).toBe("LOCAL STORE");
    expect(stored.sources.vendor).toBe("ocr");
  });

  it("restores a vendor the owner already confirmed when it is printed on the receipt", async () => {
    adapterExtraction.value = { vendor: providerVendor("SM Savemore") };

    const stored = await rescueRead("rescue-vendor-history", (owner) => prisma.expenseRecord.create({
      data: {
        businessProfileId: owner.profile.id,
        categoryId: owner.categories.Inventory!,
        date: new Date("2026-08-01T00:00:00.000Z"),
        description: "Purchase from LOCAL STORE",
        vendor: "LOCAL STORE",
        amount: 80,
        source: "MANUAL_ENTRY",
      },
    }));

    expect(stored.vendor).toBe("LOCAL STORE");
    expect(stored.sources.vendor).toBe("ocr");
  });
});

describe("RECEIPT_PROVIDER_CONSENT_MODE", () => {
  it("still requires an owner grant in explicit mode", async () => {
    const owner = await makeOwnerWithProfile();
    const scan = await leasedScan(owner.profile.id, "explicit-missing");
    const adapter = directAdapter();

    const result = await dispatchReceiptProviderRescue(dispatchInput(owner.profile.id, scan.id), {
      adapter,
      configuration: getReceiptProviderConfiguration(),
    });

    expect(result).toMatchObject({ code: "PROVIDER_CONSENT_REQUIRED", dispatched: false });
    expect(adapter.extract).not.toHaveBeenCalled();
    expect(await prisma.externalProcessingConsent.count()).toBe(0);
    expect(await prisma.externalProviderDispatch.count()).toBe(0);
  });

  it("grants by policy on first dispatch in automatic mode and reuses that grant afterwards", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_CONSENT_MODE: "automatic" });
    const owner = await makeOwnerWithProfile();
    const bystander = await makeOwnerWithProfile();
    const first = await leasedScan(owner.profile.id, "automatic-first");
    const second = await leasedScan(owner.profile.id, "automatic-second");
    const adapter = directAdapter();

    const firstResult = await dispatchReceiptProviderRescue(dispatchInput(owner.profile.id, first.id), {
      adapter,
      configuration: getReceiptProviderConfiguration(),
    });
    const secondResult = await dispatchReceiptProviderRescue(dispatchInput(owner.profile.id, second.id), {
      adapter,
      configuration: getReceiptProviderConfiguration(),
    });

    expect(firstResult).toMatchObject({ code: "PROVIDER_OK", dispatched: true });
    expect(secondResult).toMatchObject({ code: "PROVIDER_OK", dispatched: true });
    expect(adapter.extract).toHaveBeenCalledTimes(2);
    const consents = await prisma.externalProcessingConsent.findMany();
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({
      businessProfileId: owner.profile.id,
      actorUserId: owner.user.id,
      provider: "gemini",
      policyVersion: "receipt-provider-policy-v1",
      purpose: "RECEIPT_EXTRACTION",
      allowedDataClasses: ["RECEIPT_IMAGE", "DERIVED_RECEIPT_IMAGE"],
      processingRegion: "global",
      providerRetentionHours: 0,
      providerTrainingAllowed: false,
      revokedAt: null,
      source: "OPERATOR_POLICY",
    });
    expect(await prisma.externalProcessingConsent.count({ where: { businessProfileId: bystander.profile.id } })).toBe(0);
    for (const dispatch of await prisma.externalProviderDispatch.findMany()) {
      expect(dispatch.consentId).toBe(consents[0]!.id);
    }
  });

  it("supersedes an open grant on stale terms in automatic mode, as an owner re-grant would", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_CONSENT_MODE: "automatic" });
    const owner = await makeOwnerWithProfile();
    const stale = await prisma.externalProcessingConsent.create({
      data: {
        businessProfileId: owner.profile.id,
        actorUserId: owner.user.id,
        provider: "gemini",
        policyVersion: "superseded-policy-v0",
        purpose: "RECEIPT_EXTRACTION",
        allowedDataClasses: ["RECEIPT_IMAGE", "DERIVED_RECEIPT_IMAGE"],
        processingRegion: "global",
        providerRetentionHours: 0,
        providerTrainingAllowed: false,
      },
    });
    const scan = await leasedScan(owner.profile.id, "automatic-stale");
    const adapter = directAdapter();

    const result = await dispatchReceiptProviderRescue(dispatchInput(owner.profile.id, scan.id), {
      adapter,
      configuration: getReceiptProviderConfiguration(),
    });

    expect(result).toMatchObject({ code: "PROVIDER_OK", dispatched: true });
    const rows = await prisma.externalProcessingConsent.findMany({ orderBy: { id: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: stale.id, policyVersion: "superseded-policy-v0" });
    expect(rows[0]!.revokedAt).toBeInstanceOf(Date);
    expect(rows[1]).toMatchObject({
      policyVersion: "receipt-provider-policy-v1",
      revokedAt: null,
      actorUserId: owner.user.id,
      source: "OPERATOR_POLICY",
    });
    expect(await prisma.externalProviderDispatch.findFirstOrThrow()).toMatchObject({ consentId: rows[1]!.id });
  });

  it("lets an explicit revoke win over automatic mode", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_CONSENT_MODE: "automatic" });
    const owner = await makeOwnerWithProfile();
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    await revokeReceiptProviderConsent(owner.user.id, owner.profile.id);
    const scan = await leasedScan(owner.profile.id, "automatic-revoked");
    const adapter = directAdapter();

    const result = await dispatchReceiptProviderRescue(dispatchInput(owner.profile.id, scan.id), {
      adapter,
      configuration: getReceiptProviderConfiguration(),
    });

    expect(result).toMatchObject({ code: "PROVIDER_CONSENT_REQUIRED", dispatched: false });
    expect(adapter.extract).not.toHaveBeenCalled();
    expect(await prisma.externalProcessingConsent.count()).toBe(1);
    expect(await prisma.externalProcessingConsent.count({ where: { revokedAt: null } })).toBe(0);
    expect(await prisma.externalProcessingConsent.findFirstOrThrow()).toMatchObject({ source: "OWNER" });
    expect(await prisma.externalProviderDispatch.count()).toBe(0);
    expect(await getReceiptProviderConsentState(owner.user.id, owner.profile.id)).toMatchObject({
      mode: "automatic",
      consent: null,
      policyBlocked: true,
    });

    // An owner grant after the revoke lifts the block and dispatch resumes.
    await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
    expect(await getReceiptProviderConsentState(owner.user.id, owner.profile.id)).toMatchObject({
      mode: "automatic",
      policyBlocked: false,
    });
    const resumed = await dispatchReceiptProviderRescue(dispatchInput(owner.profile.id, scan.id), {
      adapter,
      configuration: getReceiptProviderConfiguration(),
    });
    expect(resumed).toMatchObject({ code: "PROVIDER_OK", dispatched: true });
    expect(adapter.extract).toHaveBeenCalledTimes(1);
  });

  it("reads every receipt with no owner tap when both opt-ins are set together", async () => {
    enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always", RECEIPT_PROVIDER_CONSENT_MODE: "automatic" });
    const owner = await makeOwnerWithProfile();
    const scan = await queuedScan(owner.profile.id, "both-modes");

    expect(await runReceiptWorkerOnce()).toBe(true);

    expect(adapterExtract.current).toHaveBeenCalledTimes(1);
    expect(await prisma.externalProcessingConsent.count({ where: { businessProfileId: owner.profile.id, revokedAt: null } })).toBe(1);
    const stored = await extractorVersions(scan.id);
    expect(stored).toMatchObject({ processingStatus: "Complete", processingErrorCode: null });
    expect(stored.versions.providerGateCode).toBe("PROVIDER_OK");
  });
});

describe("per-attempt scan timings", () => {
  it("stores the pre-persist stages with the scan and logs every stage once on completion", async () => {
    const info = vi.spyOn(logger, "info");
    try {
      enableMockedGeminiProvider({ RECEIPT_PROVIDER_ROUTING: "always" });
      const owner = await makeOwnerWithProfile();
      await grantReceiptProviderConsent(owner.user.id, owner.profile.id, consentTerms());
      const scan = await queuedScan(owner.profile.id, "timed-complete");

      expect(await runReceiptWorkerOnce()).toBe(true);
      expect(adapterExtract.current).toHaveBeenCalledTimes(1);

      const versions = (await extractorVersions(scan.id)).versions;
      expect(versions.scanTimings).toEqual({
        attempt: 1,
        queueWaitMs: expect.any(Number),
        restoreMs: expect.any(Number),
        ocrMs: expect.any(Number),
        providerMs: expect.any(Number),
        finalizeMs: expect.any(Number),
      });

      const lines = info.mock.calls
        .filter(([, message]) => message === "receipt scan timings")
        .map(([fields]) => fields as Record<string, unknown>);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        scanId: scan.id,
        outcome: "complete",
        ...(versions.scanTimings as Record<string, unknown>),
        persistMs: expect.any(Number),
        totalMs: expect.any(Number),
      });
      const ms = (stage: string) => lines[0]![stage] as number;
      // In "always" routing the provider runs alongside OCR, so only the longer of the two adds to the total.
      const sequential = [ms("restoreMs"), Math.max(ms("ocrMs"), ms("providerMs")), ms("finalizeMs"), ms("persistMs")];
      const stageSum = sequential.reduce((sum, value) => sum + value, 0);
      // Rounded per stage, so allow one millisecond each.
      expect(ms("totalMs")).toBeGreaterThanOrEqual(stageSum - sequential.length);
    } finally {
      info.mockRestore();
    }
  });
});

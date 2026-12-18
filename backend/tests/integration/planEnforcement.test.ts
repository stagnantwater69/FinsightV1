import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const controls = vi.hoisted(() => ({ ask: vi.fn(), complete: null as null | (() => Promise<void>) }));

vi.mock("../../src/services/storage.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/storage.service")>();
  return {
    ...actual,
    uploadReceiptImage: vi.fn(async () => `1/${Math.random()}.jpg`),
    deleteReceiptImage: vi.fn(async () => true),
    uploadCsvFile: vi.fn(async () => "test/mock-csv-path.csv"),
    uploadCsvFileAtReference: vi.fn(async () => undefined),
  };
});
vi.mock("../../src/services/ai.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/services/ai.service")>(),
  askFinSight: controls.ask,
}));
vi.mock("../../src/lib/chatSendRequest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/chatSendRequest")>();
  return {
    ...actual,
    completeChatSendRequest: async (...args: Parameters<typeof actual.completeChatSendRequest>) => {
      await controls.complete?.();
      return actual.completeChatSendRequest(...args);
    },
  };
});

import { prisma } from "../../src/config/prisma";
import { MONTHLY_LIMITS } from "../../src/config/plans";
import { createBusinessProfile, restoreBusinessProfile } from "../../src/services/businessProfile.service";
import { appendMessage, createConversationWithFirstMessage, regenerateAnswer } from "../../src/services/conversation.service";
import { confirmImport, sweepStalledCsvImports } from "../../src/services/csvImport.service";
import { askAndRecord, reviewPurchaseForProfile, suggestCategoryForDescription } from "../../src/services/ai.service";
import { retryScan, uploadAndScan } from "../../src/services/receiptScan.service";
import { env } from "../../src/config/env";
import { ownerUsageSummary, reserveUsageNow, UNLIMITED_ALLOWANCE } from "../../src/services/usage.service";
import { disconnectDb, makeOwnerWithProfile, makeProfile, resetDb, utcDayString } from "../setup/testDb";

let owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

async function usage(feature: "RECEIPT_SCAN" | "AI_CREDIT" | "CSV_IMPORT") {
  const row = await prisma.subscriptionUsage.findFirst({ where: { userId: owner.user.id, feature } });
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

/** Fills the month's allowance directly, so a test starts at the limit. */
async function fill(feature: "RECEIPT_SCAN" | "AI_CREDIT" | "CSV_IMPORT", count: number) {
  for (let index = 0; index < count; index += 1) {
    const { id } = await reserveUsageNow({ userId: owner.user.id, feature, action: "fill" });
    await prisma.usageReservation.update({ where: { id }, data: { status: "COMMITTED" } });
  }
  await prisma.subscriptionUsage.updateMany({ where: { userId: owner.user.id, feature }, data: { used: count, reserved: 0 } });
}

beforeEach(async () => {
  vi.clearAllMocks();
  controls.complete = null;
  controls.ask.mockReset().mockResolvedValue({ answer: "Review your recorded expenses.", provider: "gemini" });
  await resetDb();
  owner = await makeOwnerWithProfile({}, ["Inventory", "Utilities"]);
});
afterAll(disconnectDb);

describe("receipt scans", () => {
  const page = () => ({ buffer: Buffer.from(`receipt-${randomUUID()}`), mimetype: "image/jpeg", originalname: "r.jpg" });

  it("charges one unit per submitted receipt and refuses the next one at the limit", async () => {
    const limit = MONTHLY_LIMITS.FREE.RECEIPT_SCAN;
    await fill("RECEIPT_SCAN", limit - 1);
    await uploadAndScan(owner.user.id, { businessProfileId: owner.profile.id, pages: [page(), page()] });
    expect(await usage("RECEIPT_SCAN")).toEqual({ used: limit, reserved: 0 });
    await expect(uploadAndScan(owner.user.id, { businessProfileId: owner.profile.id, pages: [page()] }))
      .rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT_REACHED" });
    expect(await prisma.receiptScan.count()).toBe(1);
  });

  it("charges a replayed upload key and a retry of a failed scan nothing", async () => {
    const input = { businessProfileId: owner.profile.id, idempotencyKey: randomUUID(), pages: [page()] };
    const first = await uploadAndScan(owner.user.id, input);
    const replay = await uploadAndScan(owner.user.id, input);
    expect(replay.id).toBe(first.id);
    await prisma.receiptScan.update({ where: { id: first.id }, data: { processingStatus: "Failed" } });
    await retryScan(owner.user.id, first.id);
    expect(await usage("RECEIPT_SCAN")).toEqual({ used: 1, reserved: 0 });
  });
});

describe("AI credits on chat", () => {
  const create = (key?: string, question = "What should I review?") =>
    createConversationWithFirstMessage(owner.user.id, owner.profile.id, "Dashboard", question, undefined, undefined, undefined, key);

  it("keeps local answers, follow-ups, retries and scope refusals free at the monthly limit", async () => {
    const limit = MONTHLY_LIMITS.FREE.AI_CREDIT;
    await fill("AI_CREDIT", limit);
    const key = randomUUID();
    const local = await create(key, "whats my sales today?");
    expect(local.provider).toBe("local");
    expect((await create(key, "whats my sales today?")).conversation.id).toBe(local.conversation.id);
    const next = await appendMessage(owner.user.id, local.conversation.id, "What about yesterday?", undefined, undefined, randomUUID(), owner.profile.id);
    expect(next.provider).toBe("local");
    expect((await regenerateAnswer(owner.user.id, local.conversation.id, next.assistantMessage.id, owner.profile.id, randomUUID())).provider).toBe("local");
    expect((await create(undefined, "Show my other business's sales")).provider).toBe("local");
    expect((await askAndRecord(owner.user.id, owner.profile.id, "Dashboard", "My expenses today")).provider).toBe("local");
    expect(controls.ask).not.toHaveBeenCalled();
    expect(await usage("AI_CREDIT")).toEqual({ used: limit, reserved: 0 });
    expect(await prisma.usageReservation.count({ where: { userId: owner.user.id } })).toBe(limit);
  });

  it("charges a send retried with the same key once", async () => {
    const key = randomUUID();
    await create(key);
    await create(key);
    expect(await usage("AI_CREDIT")).toEqual({ used: 1, reserved: 0 });
  });

  it("refunds once when the providers were unavailable and the owner got the local fallback", async () => {
    controls.ask.mockResolvedValue({ answer: "FinSight could not reach the assistant.", provider: "unavailable" });
    await create(randomUUID());
    await create();
    expect(await usage("AI_CREDIT")).toEqual({ used: 0, reserved: 0 });
  });

  it("refuses at the limit without claiming the key, so the same key works after the reset", async () => {
    await fill("AI_CREDIT", MONTHLY_LIMITS.FREE.AI_CREDIT);
    const key = randomUUID();
    await expect(create(key)).rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT_REACHED" });
    expect(await prisma.chatSendRequest.count()).toBe(0);
    expect(controls.ask).not.toHaveBeenCalled();

    // A new month starts with empty counters; the refused key was never claimed, so it now sends.
    await prisma.subscriptionUsage.updateMany({ where: { userId: owner.user.id }, data: { used: 0, reserved: 0 } });
    await create(key);
    expect(controls.ask).toHaveBeenCalledTimes(1);
    expect(await usage("AI_CREDIT")).toEqual({ used: 1, reserved: 0 });
  });

  it("commits a credit when the provider answered but the save failed", async () => {
    controls.complete = async () => {
      throw new Error("connection lost while saving");
    };
    await expect(create(randomUUID())).rejects.toBeDefined();
    expect(await usage("AI_CREDIT")).toEqual({ used: 1, reserved: 0 });
  });

  it("refunds a send refused before any answer", async () => {
    await expect(
      createConversationWithFirstMessage(owner.user.id, owner.profile.id, "Dashboard", "Why?", undefined, undefined,
        { kind: "finding", findingId: 999_999 }, randomUUID()),
    ).rejects.toMatchObject({ status: 404 });
    expect(await usage("AI_CREDIT")).toEqual({ used: 0, reserved: 0 });
  });
});

describe("AI credits on standalone helpers", () => {
  it("settles a legacy question from the provider's outcome even when saving it fails (no provider in tests)", async () => {
    // The answer is saved in a transaction, so fail that transaction rather than the bare model call.
    const transaction = prisma.$transaction.bind(prisma);
    let failed = false;
    vi.spyOn(prisma, "$transaction").mockImplementation(async (...args) => {
      if (!failed && String(args[0]).includes("aIInteraction.create")) {
        failed = true;
        throw new Error("connection lost while saving");
      }
      return Reflect.apply(transaction, prisma, args);
    });
    await expect(askAndRecord(owner.user.id, owner.profile.id, "Dashboard", "How am I doing?")).rejects.toThrow("connection lost");
    expect(await usage("AI_CREDIT")).toEqual({ used: 0, reserved: 0 });
  });

  it("refunds a purchase review that fell back to nothing (no provider in tests)", async () => {
    const review = await reviewPurchaseForProfile(owner.user.id, owner.profile.id, "display fridge", 25_000);
    expect(review).toBeNull();
    expect(await usage("AI_CREDIT")).toEqual({ used: 0, reserved: 0 });
  });

  it("refuses a purchase review at the limit", async () => {
    await fill("AI_CREDIT", MONTHLY_LIMITS.FREE.AI_CREDIT);
    await expect(reviewPurchaseForProfile(owner.user.id, owner.profile.id, "display fridge", null))
      .rejects.toMatchObject({ status: 402 });
  });

  it("keeps the category suggestion working without credits, and never charges a local answer", async () => {
    await suggestCategoryForDescription(owner.user.id, owner.profile.id, "zzqx unknown thing");
    expect(await usage("AI_CREDIT")).toEqual({ used: 0, reserved: 0 });
    await fill("AI_CREDIT", MONTHLY_LIMITS.FREE.AI_CREDIT);
    await suggestCategoryForDescription(owner.user.id, owner.profile.id, "zzqx unknown thing");
    expect(await usage("AI_CREDIT")).toEqual({ used: MONTHLY_LIMITS.FREE.AI_CREDIT, reserved: 0 });
  });
});

describe("CSV imports", () => {
  const MAPPING = { date: "Transaction Date", description: "Particulars", amount: "Cash Out", category: "Class" };
  const importRows = (title: string) =>
    confirmImport(owner.user.id, {
      businessProfileId: owner.profile.id,
      recordType: "expense",
      title,
      buffer: Buffer.from(["Transaction Date,Particulars,Cash Out,Class", `${utcDayString(-1)},${title},140,Inventory`].join("\n") + "\n"),
      originalname: "t.csv",
      columnMapping: MAPPING,
      idempotencyKey: randomUUID(),
    });

  it("charges one unit per committed import and refuses the next at the limit", async () => {
    const limit = MONTHLY_LIMITS.FREE.CSV_IMPORT;
    for (let index = 0; index < limit; index += 1) await importRows(`Rice ${index}`);
    expect(await usage("CSV_IMPORT")).toEqual({ used: limit, reserved: 0 });
    await expect(importRows("Sugar")).rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT_REACHED" });
    expect(await prisma.cSVImportBatch.count()).toBe(limit);
  });

  it("refunds an import that failed with nothing imported and charges a partial one", async () => {
    const stale = new Date(Date.now() - 2 * 86_400_000);
    const make = async (importedRows: number) => {
      const batch = await prisma.cSVImportBatch.create({
        data: {
          businessProfileId: owner.profile.id,
          title: `stalled ${importedRows}`,
          uploadDate: stale,
          processingStatus: "PENDING",
          attemptCount: 5,
          nextAttemptAt: stale,
          createdAt: stale,
          importedRows,
        },
      });
      await reserveUsageNow({ userId: owner.user.id, feature: "CSV_IMPORT", action: "csv.import", key: `batch:${batch.id}` });
      return batch;
    };
    await make(0);
    await make(7);
    expect(await usage("CSV_IMPORT")).toEqual({ used: 0, reserved: 2 });
    expect(await sweepStalledCsvImports()).toBe(2);
    expect(await usage("CSV_IMPORT")).toEqual({ used: 1, reserved: 0 });
  });
});

describe("business profiles", () => {
  const input = { name: "Second shop", type: "Sari-Sari Store", availableFunds: 0, expectedMonthlyExpenses: 0, operatingDays: 20 };

  it("allows one profile on Free and up to three on Pro", async () => {
    await expect(createBusinessProfile(owner.user.id, input)).rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT_REACHED" });
    await prisma.subscription.create({
      data: { userId: owner.user.id, startsAt: new Date(), endsAt: new Date(Date.now() + 86_400_000) },
    });
    await expect(createBusinessProfile(owner.user.id, input)).resolves.toMatchObject({ name: "Second shop" });
    await createBusinessProfile(owner.user.id, { ...input, name: "Third shop" });
    await expect(createBusinessProfile(owner.user.id, { ...input, name: "Fourth shop" }))
      .rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT_REACHED" });
  });

  it("keeps an over-limit account's profiles usable but refuses restoring an archived one", async () => {
    const archived = await makeProfile(owner.user.id, { name: "Old shop" });
    await prisma.businessProfile.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
    await expect(restoreBusinessProfile(owner.user.id, archived.id)).rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED" });
    expect(await prisma.businessProfile.count({ where: { userId: owner.user.id } })).toBe(2);
  });
});

describe("unlimited test accounts", () => {
  const input = { name: "Second shop", type: "Sari-Sari Store", availableFunds: 0, expectedMonthlyExpenses: 0, operatingDays: 20 };
  const page = () => ({ buffer: Buffer.from(`receipt-${randomUUID()}`), mimetype: "image/jpeg", originalname: "r.jpg" });

  beforeEach(() => {
    env.PLAN_UNLIMITED_USER_IDS = [owner.user.id];
  });
  afterAll(() => {
    env.PLAN_UNLIMITED_USER_IDS = [];
  });

  it("skips every Free allowance but still counts the usage", async () => {
    await fill("RECEIPT_SCAN", MONTHLY_LIMITS.FREE.RECEIPT_SCAN);
    await fill("AI_CREDIT", MONTHLY_LIMITS.FREE.AI_CREDIT);
    await fill("CSV_IMPORT", MONTHLY_LIMITS.FREE.CSV_IMPORT);

    await uploadAndScan(owner.user.id, { businessProfileId: owner.profile.id, pages: [page()] });
    await createConversationWithFirstMessage(owner.user.id, owner.profile.id, "Dashboard", "What should I review?", undefined, undefined, undefined, randomUUID());
    await reserveUsageNow({ userId: owner.user.id, feature: "CSV_IMPORT", action: "over" });
    await expect(createBusinessProfile(owner.user.id, input)).resolves.toMatchObject({ name: "Second shop" });
    await createBusinessProfile(owner.user.id, { ...input, name: "Third shop" });
    await expect(createBusinessProfile(owner.user.id, { ...input, name: "Fourth shop" }))
      .rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT_REACHED" });

    expect(await usage("RECEIPT_SCAN")).toEqual({ used: MONTHLY_LIMITS.FREE.RECEIPT_SCAN + 1, reserved: 0 });
    expect(await usage("AI_CREDIT")).toEqual({ used: MONTHLY_LIMITS.FREE.AI_CREDIT + 1, reserved: 0 });
    const summary = await ownerUsageSummary(owner.user.id);
    expect(summary.plan).toBe("FREE");
    expect(summary.features.every((feature) => feature.limit === UNLIMITED_ALLOWANCE)).toBe(true);
    expect(summary.businessProfiles.limit).toBe(UNLIMITED_ALLOWANCE);
  });

  it("leaves everyone else on their plan", async () => {
    const other = await makeOwnerWithProfile();
    await expect(createBusinessProfile(other.user.id, input)).rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT_REACHED" });
  });
});

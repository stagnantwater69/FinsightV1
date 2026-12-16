import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Storage is mocked per-test here rather than once at module scope, because
 * several of these cases are ABOUT storage failing — the whole point of the
 * orphan-proof ordering is what happens when the upload throws.
 */
const uploadCsvFile = vi.fn(async () => "test/mock-csv-path.csv");
const downloadCsvFile = vi.fn(async (_ref: string) => uploadedBuffer);
const deleteCsvFile = vi.fn(async () => true);

vi.mock("../../src/services/storage.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/storage.service")>();
  return {
    ...actual,
    uploadCsvFile: (...args: unknown[]) => uploadCsvFile(...(args as [])),
    uploadCsvFileAtReference: (...args: unknown[]) => uploadCsvFile(...(args as [])),
    downloadCsvFile: (ref: string) => downloadCsvFile(ref),
    deleteCsvFile: (...args: unknown[]) => deleteCsvFile(...(args as [])),
    uploadReceiptImage: vi.fn(async () => "test/mock-receipt-path.jpg"),
  };
});

import { CsvImportProcessingStatus } from "@prisma/client";
import { prisma } from "../../src/config/prisma";
import {
  confirmImport,
  getImportBatchStatus,
  runCsvImportWorkerOnce,
  SYNC_ROW_LIMIT,
} from "../../src/services/csvImport.service";
import { runCsvSourcePurgeWorkerOnce } from "../../src/services/csvSourcePurge.service";
import * as expenseService from "../../src/services/expenseRecord.service";
import { disconnectDb, makeOwnerWithProfile, resetDb, utcDayString } from "../setup/testDb";

let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
/** What downloadCsvFile hands back to the worker — set by each test's builder. */
let uploadedBuffer: Buffer = Buffer.from("");

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  uploadCsvFile.mockImplementation(async () => "test/mock-csv-path.csv");
  ctx = await makeOwnerWithProfile({ expectedMonthlyExpenses: 60000, largeExpenseThresholdPercent: 25 }, [
    "Inventory",
  ]);
});

afterAll(disconnectDb);

const MAPPING = { date: "Date", description: "Description", amount: "Amount", category: "Category" };

function csvOf(rows: number, startDay = 0): Buffer {
  const lines = ["Date,Description,Amount,Category"];
  for (let index = 0; index < rows; index += 1) {
    lines.push(`${utcDayString(startDay - index)},Item ${index},${100 + index},Inventory`);
  }
  const buffer = Buffer.from(lines.join("\n"));
  uploadedBuffer = buffer;
  return buffer;
}

function confirmArgs(buffer: Buffer, overrides: Record<string, unknown> = {}) {
  return {
    businessProfileId: ctx.profile.id,
    recordType: "expense" as const,
    title: "Durability import",
    buffer,
    originalname: "books.csv",
    columnMapping: MAPPING,
    ...overrides,
  };
}

/** Drives the worker to completion the way the server tick would. */
async function drainWorker(maxPasses = 60) {
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (!(await runCsvImportWorkerOnce())) return pass;
  }
  return maxPasses;
}

describe("idempotent confirmation", () => {
  it.each([601, SYNC_ROW_LIMIT + 1])("preserves the total skip count on replay when %s invalid rows exceed the stored detail limit", async (invalidRows) => {
    const buffer = Buffer.from([
      "Date,Description,Amount,Category",
      `${utcDayString(0)},Valid row,100,Inventory`,
      ...Array.from({ length: invalidRows }, (_, index) => `${utcDayString(0)},Invalid row ${index},bad,Inventory`),
    ].join("\n"));
    uploadedBuffer = buffer;
    const args = confirmArgs(buffer, { idempotencyKey: "skip-count-replay" });
    const first = await confirmImport(ctx.user.id, args);
    if (invalidRows > SYNC_ROW_LIMIT) {
      expect(first).toMatchObject({ processingStatus: "PENDING", skippedCount: 0, skippedTruncated: false });
      await drainWorker();
    } else {
      expect(first).toMatchObject({ processingStatus: "COMPLETE", skippedCount: invalidRows, skippedTruncated: false });
      expect(first.skipped).toHaveLength(invalidRows);
    }
    const replay = await confirmImport(ctx.user.id, args);
    expect(replay).toMatchObject({ batchId: first.batchId, processingStatus: "COMPLETE", imported: 1,
      skippedCount: invalidRows, skippedTruncated: true });
    expect(replay.skipped).toHaveLength(500);
    expect(await prisma.expenseRecord.count()).toBe(1);
    expect(await prisma.cSVImportBatch.count()).toBe(1);
  });

  it("returns the same import for a replayed key instead of importing twice", async () => {
    const buffer = csvOf(5);
    const first = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "key-replay-1" }));
    const second = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "key-replay-1" }));

    expect(second.batchId).toBe(first.batchId);
    expect(second.imported).toBe(first.imported);
    expect(await prisma.expenseRecord.count({ where: { businessProfileId: ctx.profile.id } })).toBe(5);
    expect(await prisma.cSVImportBatch.count()).toBe(1);
  });

  it("rejects a reused key with different bytes before parsing or Storage", async () => {
    const original = csvOf(2);
    const first = await confirmImport(ctx.user.id, confirmArgs(original, {
      idempotencyKey: "legacy-byte-conflict",
    }));
    const storageCalls = uploadCsvFile.mock.calls.length;
    const malformedDifferentBytes = Buffer.from(`Date,Description\n${utcDayString(0)},"unterminated`);

    await expect(confirmImport(ctx.user.id, confirmArgs(malformedDifferentBytes, {
      idempotencyKey: "legacy-byte-conflict",
    }))).rejects.toMatchObject({ status: 409, code: "CSV_IMPORT_KEY_CONFLICT" });
    expect(uploadCsvFile).toHaveBeenCalledTimes(storageCalls);
    expect(await prisma.cSVImportBatch.count()).toBe(1);
    expect(await prisma.expenseRecord.count()).toBe(2);
    expect(await prisma.cSVImportBatch.findUniqueOrThrow({ where: { id: first.batchId } }))
      .toMatchObject({ confirmInputHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it.each([
    ["title", { title: "Changed title" }],
    ["mapping", { columnMapping: { ...MAPPING, description: "Category" } }],
    ["corrections", { corrections: { "2": { amount: "101" } } }],
    ["date strategy", { dateFormat: "iso" }],
    ["mixed strategy", { mixedStrategy: "sign" }],
  ] as const)("rejects a reused key when the %s changes", async (_field, override) => {
    const buffer = csvOf(2);
    await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "legacy-details-conflict" }));
    const storageCalls = uploadCsvFile.mock.calls.length;

    await expect(confirmImport(ctx.user.id, confirmArgs(buffer, {
      idempotencyKey: "legacy-details-conflict",
      ...override,
    }))).rejects.toMatchObject({ status: 409, code: "CSV_IMPORT_KEY_CONFLICT" });
    expect(uploadCsvFile).toHaveBeenCalledTimes(storageCalls);
    expect(await prisma.cSVImportBatch.count()).toBe(1);
    expect(await prisma.expenseRecord.count()).toBe(2);
  });

  it("applies legacy replay checks when concurrent callers race on one key", async () => {
    let releaseUpload!: () => void;
    let signalUploadStarted!: () => void;
    const uploadReleased = new Promise<void>((resolve) => { releaseUpload = resolve; });
    const uploadStarted = new Promise<void>((resolve) => { signalUploadStarted = resolve; });
    uploadCsvFile.mockImplementationOnce(async () => {
      signalUploadStarted();
      await uploadReleased;
      return "test/mock-csv-path.csv";
    });
    const firstBuffer = csvOf(2);
    const secondBuffer = Buffer.from(
      `Date,Description,Amount,Category\n${utcDayString(0)},Different,999,Inventory`,
    );

    const first = confirmImport(ctx.user.id, confirmArgs(firstBuffer, {
      idempotencyKey: "legacy-concurrent-conflict",
    }));
    await uploadStarted;
    const second = confirmImport(ctx.user.id, confirmArgs(secondBuffer, {
      idempotencyKey: "legacy-concurrent-conflict",
    }));
    releaseUpload();
    const outcomes = await Promise.allSettled([first, second]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    if (!rejected || rejected.status !== "rejected") throw new Error("expected an idempotency conflict");
    expect(rejected.reason).toMatchObject({ status: 409, code: "CSV_IMPORT_KEY_CONFLICT" });
    expect(uploadCsvFile).toHaveBeenCalledTimes(1);
    expect(await prisma.cSVImportBatch.count()).toBe(1);
    expect(await prisma.expenseRecord.count()).toBe(2);
  });

  it("keeps null-hash legacy rows compatible only when their file bytes match", async () => {
    const buffer = csvOf(2);
    const first = await confirmImport(ctx.user.id, confirmArgs(buffer, {
      idempotencyKey: "legacy-null-confirm-hash",
    }));
    await prisma.cSVImportBatch.update({
      where: { id: first.batchId },
      data: { confirmInputHash: null },
    });

    const compatible = await confirmImport(ctx.user.id, confirmArgs(buffer, {
      idempotencyKey: "legacy-null-confirm-hash",
      title: "Old client changed details",
    }));
    expect(compatible.batchId).toBe(first.batchId);
    await expect(confirmImport(ctx.user.id, confirmArgs(Buffer.from(`${buffer.toString("utf8")}\n`), {
      idempotencyKey: "legacy-null-confirm-hash",
    }))).rejects.toMatchObject({ status: 409, code: "CSV_IMPORT_KEY_CONFLICT" });
    expect(uploadCsvFile).toHaveBeenCalledTimes(1);
    expect(await prisma.cSVImportBatch.count()).toBe(1);
    expect(await prisma.expenseRecord.count()).toBe(2);
  });

  it("imports separately when the keys differ, and says the file was seen before", async () => {
    const buffer = csvOf(3);
    await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "key-a" }));
    const second = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "key-b" }));

    expect(second.duplicateOfBatchId).toBeDefined();
    expect(await prisma.cSVImportBatch.count()).toBe(2);
    expect(await prisma.expenseRecord.count()).toBe(6);
  });

  it("does not let one tenant's idempotency key block another's", async () => {
    /*
     * The key used to be stored raw in a globally unique column, so the first
     * business to send a guessable string — "import-1", today's date, the
     * filename — owned it for the whole installation. Every other business
     * sending the same string got a 409 for an import that was not theirs and
     * that they could never replay, permanently. Nothing leaked; the key was
     * simply taken. It is now hashed with the profile id, the way
     * receiptScan/queue.ts already scopes its upload key.
     */
    const other = await makeOwnerWithProfile({ name: "Other Store" }, ["Inventory"]);
    const mine = await confirmImport(ctx.user.id, confirmArgs(csvOf(3), { idempotencyKey: "import-1" }));

    const theirs = await confirmImport(
      other.user.id,
      confirmArgs(csvOf(3), { idempotencyKey: "import-1", businessProfileId: other.profile.id }),
    );

    expect(theirs.batchId).not.toBe(mine.batchId);
    expect(theirs.imported).toBe(3);
    expect(await prisma.cSVImportBatch.count({ where: { businessProfileId: other.profile.id } })).toBe(1);
    // Each side still replays its own key to its own import.
    const replay = await confirmImport(
      other.user.id,
      confirmArgs(csvOf(3), { idempotencyKey: "import-1", businessProfileId: other.profile.id }),
    );
    expect(replay.batchId).toBe(theirs.batchId);
    expect(await prisma.cSVImportBatch.count({ where: { businessProfileId: other.profile.id } })).toBe(1);
  });

  it("stores the key hashed with the profile, never the owner's own string", async () => {
    await confirmImport(ctx.user.id, confirmArgs(csvOf(2), { idempotencyKey: "import-1" }));

    const batch = await prisma.cSVImportBatch.findFirstOrThrow({ where: { businessProfileId: ctx.profile.id } });
    expect(batch.idempotencyKey).not.toBe("import-1");
    expect(batch.idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it("still replays a key stored before scoping, for its own profile only", async () => {
    // Rows written by the previous build hold the raw key. A retry of one of
    // those must still find its import rather than starting a second one.
    const first = await confirmImport(ctx.user.id, confirmArgs(csvOf(3), { idempotencyKey: "legacy-key" }));
    await prisma.cSVImportBatch.update({ where: { id: first.batchId }, data: { idempotencyKey: "legacy-key" } });

    const replay = await confirmImport(ctx.user.id, confirmArgs(csvOf(3), { idempotencyKey: "legacy-key" }));

    expect(replay.batchId).toBe(first.batchId);
    expect(await prisma.cSVImportBatch.count()).toBe(1);

    // And a different tenant sending that same string is not blocked by it.
    const other = await makeOwnerWithProfile({ name: "Third Store" }, ["Inventory"]);
    const theirs = await confirmImport(
      other.user.id,
      confirmArgs(csvOf(3), { idempotencyKey: "legacy-key", businessProfileId: other.profile.id }),
    );
    expect(theirs.batchId).not.toBe(first.batchId);
  });

  it("does not let an attempt that lost the lease write the terminal transition", async () => {
    /*
     * a2fff99 stopped a reclaimed lease from replaying chunks from row 0, but
     * completeBatch and failBatch/deferBatch still wrote by id alone. An
     * attempt only learns it has lost the row on its next guarded write, so it
     * can still reach the terminal one — and that one flips status, clears
     * workerId and, on the happy path, sends the owner a summary notification
     * built from counts the new owner has already moved past.
     *
     * The steal is staged on completeBatch's own first read, which is the last
     * thing that happens before the terminal update.
     */
    const buffer = csvOf(3);
    const read = prisma.cSVImportBatch.findUniqueOrThrow.bind(prisma.cSVImportBatch);
    const spy = vi
      .spyOn(prisma.cSVImportBatch, "findUniqueOrThrow")
      .mockImplementationOnce((async (args: Parameters<typeof read>[0]) => {
        const batch = await read(args);
        // Another worker reclaims the row between the last checkpoint and the
        // completion write.
        await prisma.cSVImportBatch.update({
          where: { id: batch.id },
          data: { workerId: "another-worker", attemptCount: batch.attemptCount + 1 },
        });
        return batch;
      }) as unknown as typeof prisma.cSVImportBatch.findUniqueOrThrow);

    try {
      const result = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "lease-lost" }));
      // Reported as it actually stands, not as this attempt wished it were.
      expect(result.processingStatus).toBe(CsvImportProcessingStatus.PROCESSING);
    } finally {
      spy.mockRestore();
    }

    const batch = await prisma.cSVImportBatch.findFirstOrThrow({ where: { businessProfileId: ctx.profile.id } });
    expect(batch.processingStatus).toBe(CsvImportProcessingStatus.PROCESSING);
    // The new owner still holds it — status, worker and completion untouched.
    expect(batch.workerId).toBe("another-worker");
    expect(batch.completedAt).toBeNull();
    // And no owner-facing summary was sent about an import still running.
    expect(await prisma.notification.count({ where: { businessProfileId: ctx.profile.id } })).toBe(0);
  });

  it("survives two concurrent confirms of the same key without duplicating records", async () => {
    const buffer = csvOf(4);
    const [a, b] = await Promise.all([
      confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "race-key" })),
      confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "race-key" })),
    ]);

    expect(a.batchId).toBe(b.batchId);
    expect(await prisma.expenseRecord.count()).toBe(4);
  });
});

describe("timezone-independent dates", () => {
  it("stores a day-first date on the day the file says, not one day earlier", async () => {
    // The old `new Date("05/01/2026")` path resolved this to 2026-01-04 on a
    // UTC+8 host (and to May 1st on any host, by guessing month-first).
    const buffer = Buffer.from(["Date,Description,Amount,Category", "05/01/2026,Rice sack,1200,Inventory"].join("\n"));
    uploadedBuffer = buffer;
    await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "dmy-1", dateFormat: "dmy" }));

    const record = await prisma.expenseRecord.findFirstOrThrow();
    expect(record.date.toISOString().slice(0, 10)).toBe("2026-01-05");
  });

  it("reads the same cell as May when told the file is month-first", async () => {
    const buffer = Buffer.from(["Date,Description,Amount,Category", "05/01/2026,Rice sack,1200,Inventory"].join("\n"));
    uploadedBuffer = buffer;
    await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "mdy-1", dateFormat: "mdy" }));

    const record = await prisma.expenseRecord.findFirstOrThrow();
    expect(record.date.toISOString().slice(0, 10)).toBe("2026-05-01");
  });

  it("refuses an ambiguous file rather than guessing, naming both readings", async () => {
    const buffer = Buffer.from(
      ["Date,Description,Amount,Category", "05/01/2026,Rice,1200,Inventory", "03/02/2026,Oil,300,Inventory"].join("\n"),
    );
    uploadedBuffer = buffer;
    await expect(
      confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "ambiguous-1" })),
    ).rejects.toThrow(/2026-01-05|2026-05-01/);
    // Nothing was created for a refused file.
    expect(await prisma.cSVImportBatch.count()).toBe(0);
    expect(await prisma.expenseRecord.count()).toBe(0);
  });
});

describe("file and cell validation", () => {
  it("rejects a header-only file before creating anything", async () => {
    const buffer = Buffer.from("Date,Description,Amount,Category");
    uploadedBuffer = buffer;
    await expect(confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "empty-1" }))).rejects.toMatchObject({
      status: 400,
    });
    expect(await prisma.cSVImportBatch.count()).toBe(0);
  });

  it.each([
    ["PDF signature", Buffer.from("%PDF-1.7\n")],
    ["ZIP signature", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x08, 0x00])],
    ["PNG signature", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ["forbidden control byte", Buffer.from("Date,Description,Amount\n2026-09-29,Rice\u0000,100")],
  ])("rejects a %s payload wearing a .csv name before Storage or database writes", async (label, buffer) => {
    await expect(confirmImport(ctx.user.id, confirmArgs(buffer, {
      idempotencyKey: `binary-${label}`,
    }))).rejects.toMatchObject({
      status: 400,
      code: "CSV_FILE_TYPE_MISMATCH",
    });
    expect(uploadCsvFile).not.toHaveBeenCalled();
    expect(await prisma.cSVImportBatch.count()).toBe(0);
    expect(await prisma.expenseRecord.count()).toBe(0);
  });

  it("imports an Excel Windows-1252 export with its accented letters intact", async () => {
    // "Niño" and "Peñafrancia" as Excel's default "CSV (Comma delimited)" writes them:
    // ñ is the single byte 0xF1, which is not valid UTF-8.
    const buffer = Buffer.from(
      ["Date,Description,Amount,Category", `${utcDayString(0)},Sto. Ni\xf1o candles,150,Inventory`, `${utcDayString(-1)},Pe\xf1afrancia rice,1200,Inventory`].join("\n"),
      "latin1",
    );
    uploadedBuffer = buffer;
    const result = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "cp1252-1" }));
    expect(result.imported).toBe(2);
    const descriptions = (await prisma.expenseRecord.findMany({ select: { description: true } })).map((row) => row.description).sort();
    expect(descriptions).toEqual(["Peñafrancia rice", "Sto. Niño candles"]);
  });

  it("imports a semicolon-delimited export instead of reading it as one column", async () => {
    const buffer = Buffer.from(
      ["Date;Description;Amount;Category", `${utcDayString(0)};Rice sack;1200;Inventory`].join("\n"),
    );
    uploadedBuffer = buffer;
    const result = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "semi-1" }));
    expect(result.imported).toBe(1);
  });

  it("stores formula-like description cells as inert text without interpreting them", async () => {
    const descriptions = ["=2+3", "+SUM(2,3)", "-2+3", "@SUM(2,3)"];
    const csvCell = (value: string) => `"${value.replaceAll('"', '""')}"`;
    const buffer = Buffer.from([
      "Date,Description,Amount,Category",
      ...descriptions.map((description, index) =>
        `${utcDayString(-index)},${csvCell(description)},${101 + index},Inventory`,
      ),
    ].join("\n"));
    uploadedBuffer = buffer;

    const result = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "formula-text-1" }));
    const stored = await prisma.expenseRecord.findMany({
      where: { businessProfileId: ctx.profile.id },
      orderBy: { amount: "asc" },
      select: { description: true },
    });

    expect(result).toMatchObject({ imported: descriptions.length, skippedCount: 0 });
    expect(stored.map((record) => record.description)).toEqual(descriptions);
  });

  it("skips an over-long cell with a reason rather than dying mid-insert", async () => {
    const buffer = Buffer.from(
      [
        "Date,Description,Amount,Category",
        `${utcDayString(0)},${"x".repeat(300)},1200,Inventory`,
        `${utcDayString(-1)},Fine row,300,Inventory`,
      ].join("\n"),
    );
    uploadedBuffer = buffer;
    const result = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "long-cell-1" }));

    expect(result.imported).toBe(1);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]!.reason).toMatch(/too long|255/i);
  });

  it("skips amounts outside the stored column's range or precision", async () => {
    const buffer = Buffer.from(
      [
        "Date,Description,Amount,Category",
        `${utcDayString(0)},Too precise,12.345,Inventory`,
        `${utcDayString(-1)},Too large,99999999999999,Inventory`,
        `${utcDayString(-2)},Fine,500,Inventory`,
      ].join("\n"),
    );
    uploadedBuffer = buffer;
    const result = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "amount-range-1" }));

    expect(result.imported).toBe(1);
    expect(result.skipped).toHaveLength(2);
  });
});

describe("storage failure", () => {
  it("marks the batch failed at the upload stage and writes no records", async () => {
    uploadCsvFile.mockImplementationOnce(async () => {
      throw new Error("storage unavailable");
    });
    const buffer = csvOf(4);

    await expect(confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "upload-fail-1" }))).rejects.toThrow(
      /storage unavailable/,
    );

    const batch = await prisma.cSVImportBatch.findFirstOrThrow();
    expect(batch.processingStatus).toBe(CsvImportProcessingStatus.FAILED);
    expect(batch.failureStage).toBe("upload");
    expect(await prisma.expenseRecord.count()).toBe(0);
  });
});

describe("asynchronous import", () => {
  it("reports committed rows after a terminal chunk failure and replays FAILED without restarting the import", async () => {
    const buffer = csvOf(SYNC_ROW_LIMIT + 1);
    const args = confirmArgs(buffer, { idempotencyKey: "terminal-partial-import" });
    const accepted = await confirmImport(ctx.user.id, args);
    await prisma.cSVImportBatch.update({ where: { id: accepted.batchId }, data: { attemptCount: 4 } });
    const real = expenseService.bulkCreateExpenseRecords;
    const spy = vi.spyOn(expenseService, "bulkCreateExpenseRecords");
    let chunks = 0;
    spy.mockImplementation(async (...parameters: Parameters<typeof real>) => {
      chunks += 1;
      if (chunks === 2) throw new Error("database unavailable after the first committed chunk");
      return real(...parameters);
    });
    try { await runCsvImportWorkerOnce(); } finally { spy.mockRestore(); }
    const status = await getImportBatchStatus(ctx.user.id, accepted.batchId);
    expect(status).toMatchObject({ processingStatus: "FAILED", processedRows: 1000, importedRows: 1000, skippedRows: 0 });
    expect(await prisma.expenseRecord.count()).toBe(1000);
    expect(deleteCsvFile).not.toHaveBeenCalled();
    expect((await prisma.cSVImportBatch.findUniqueOrThrow({ where: { id: accepted.batchId } })).fileReference).toBeNull();
    const purge = await prisma.cSVSourcePurgeJob.findFirstOrThrow({
      where: { sourceBatchId: accepted.batchId },
    });
    expect(purge).toMatchObject({
      status: "PENDING",
      fileReference: expect.stringMatching(new RegExp(`^${ctx.profile.id}/`)),
    });
    expect(await runCsvSourcePurgeWorkerOnce()).toBe(true);
    expect(deleteCsvFile).toHaveBeenCalledWith(purge.fileReference);
    const replay = await confirmImport(ctx.user.id, args);
    expect(replay).toMatchObject({ batchId: accepted.batchId, processingStatus: "FAILED", imported: 1000, skippedCount: 0 });
    expect(await runCsvImportWorkerOnce()).toBe(false);
    expect(uploadCsvFile).toHaveBeenCalledTimes(1);
    expect(await prisma.expenseRecord.count()).toBe(1000);
  });

  it("accepts a large file, then completes it through the worker with correct counts", async () => {
    const rows = SYNC_ROW_LIMIT + 10;
    const buffer = csvOf(rows);

    const accepted = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "async-1" }));
    expect(accepted.processingStatus).toBe(CsvImportProcessingStatus.PENDING);
    expect(accepted.imported).toBe(0);
    expect(await prisma.expenseRecord.count()).toBe(0);

    await drainWorker();

    const status = await getImportBatchStatus(ctx.user.id, accepted.batchId);
    expect(status.processingStatus).toBe(CsvImportProcessingStatus.COMPLETE);
    expect(status.importedRows).toBe(rows);
    // Legacy batches have no chunks, so the worker must still download and parse Storage bytes.
    expect(downloadCsvFile).toHaveBeenCalledTimes(1);
    expect(await prisma.cSVImportStageChunk.count({ where: { importBatchId: accepted.batchId } })).toBe(0);
    expect(await prisma.expenseRecord.count({ where: { businessProfileId: ctx.profile.id } })).toBe(rows);
  }, 120_000);

  it("reuses one category map across chunks and updates it after creating a category", async () => {
    const rows = SYNC_ROW_LIMIT + 10;
    const lines = ["Date,Description,Amount,Category"];
    for (let index = 0; index < rows; index += 1) {
      const category = index < 1_000 ? "Inventory" : "Transport";
      lines.push(`${utcDayString(-index)},Item ${index},${100 + index},${category}`);
    }
    const buffer = Buffer.from(lines.join("\n"));
    uploadedBuffer = buffer;
    const accepted = await confirmImport(
      ctx.user.id,
      confirmArgs(buffer, { idempotencyKey: "category-cache-across-chunks" }),
    );
    const categoryReads = vi.spyOn(prisma.expenseCategory, "findMany");
    let categoryReadCount = 0;

    try {
      await drainWorker();
      categoryReadCount = categoryReads.mock.calls.length;
    } finally {
      categoryReads.mockRestore();
    }

    // Initial load, then one refresh after Transport is created. The final
    // chunk reuses the updated map instead of reading every category again.
    expect(categoryReadCount).toBe(2);
    expect(await prisma.expenseCategory.count({
      where: { businessProfileId: ctx.profile.id, name: "Transportation and Delivery" },
    })).toBe(1);
    expect((await getImportBatchStatus(ctx.user.id, accepted.batchId)).processingStatus).toBe(
      CsvImportProcessingStatus.COMPLETE,
    );
  }, 120_000);

  it("resumes after a mid-import failure without duplicating committed rows", async () => {
    const rows = SYNC_ROW_LIMIT + 10;
    const buffer = csvOf(rows);
    await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "async-resume-1" }));

    // Fail one chunk exactly once; the worker must retry from its checkpoint
    // rather than re-inserting the chunks that already committed.
    const real = expenseService.bulkCreateExpenseRecords;
    const spy = vi.spyOn(expenseService, "bulkCreateExpenseRecords");
    let failed = false;
    spy.mockImplementation(async (...args: Parameters<typeof real>) => {
      if (!failed) {
        failed = true;
        throw new Error("transient database blip");
      }
      return real(...args);
    });

    await drainWorker();
    spy.mockRestore();

    /*
     * The failed attempt backs off, so the batch sits PENDING with a future
     * nextAttemptAt — correct production behaviour, and the reason a second
     * drain alone does nothing. Winding the clock back is how the test
     * reaches the retry without sleeping through the real delay.
     */
    await prisma.cSVImportBatch.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1_000) } });
    await drainWorker();

    const batch = await prisma.cSVImportBatch.findFirstOrThrow();
    expect(failed).toBe(true);
    expect(batch.processingStatus).toBe(CsvImportProcessingStatus.COMPLETE);
    expect(await prisma.expenseRecord.count({ where: { businessProfileId: ctx.profile.id } })).toBe(rows);
  }, 180_000);

  it("keeps one owner's status out of another owner's reach", async () => {
    const other = await makeOwnerWithProfile({ name: "Other Store" }, ["Inventory"]);
    const accepted = await confirmImport(ctx.user.id, confirmArgs(csvOf(3), { idempotencyKey: "status-scope-1" }));

    await expect(getImportBatchStatus(other.user.id, accepted.batchId)).rejects.toMatchObject({ status: 404 });
  });
});

describe("post-import analysis", () => {
  it("enqueues one coalesced profile refresh alongside the per-row jobs", async () => {
    await confirmImport(ctx.user.id, confirmArgs(csvOf(4), { idempotencyKey: "analysis-1" }));

    const profileJobs = await prisma.analysisJob.count({
      where: { businessProfileId: ctx.profile.id, kind: "PROFILE_REFRESH" },
    });
    const rowJobs = await prisma.analysisJob.count({
      where: { businessProfileId: ctx.profile.id, kind: "TRANSACTION" },
    });
    expect(profileJobs).toBe(1);
    expect(rowJobs).toBe(4);
  });
});

describe("category creation under concurrency", () => {
  it("creates exactly one category when two imports name the same new one", async () => {
    const build = (key: string) => {
      const buffer = Buffer.from(
        ["Date,Description,Amount,Category", `${utcDayString(0)},Bagged ice,150,Packaging`].join("\n"),
      );
      return confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: key }));
    };
    uploadedBuffer = Buffer.from("");

    await Promise.all([build("cat-race-a"), build("cat-race-b")]);

    const categories = await prisma.expenseCategory.findMany({
      where: { businessProfileId: ctx.profile.id, name: "Packaging Materials" },
    });
    expect(categories).toHaveLength(1);
  });
});

/*
 * A worker only holds a batch for CSV_LEASE_MS, and download + parse + validate
 * all run before the first chunk writes anything. On a large file over slow
 * storage that stretch can outlast the lease, at which point a second worker
 * legitimately claims the batch. Both attempts then resume from the same
 * checkpoint, and every expense and sale lands twice.
 */
describe("lease loss mid-attempt", () => {
  /** What a second worker's claim does to the row, done directly. */
  async function stealLease(batchId: number) {
    await prisma.cSVImportBatch.update({
      where: { id: batchId },
      data: {
        processingStatus: CsvImportProcessingStatus.PROCESSING,
        workerId: "csv:other-worker",
        attemptCount: { increment: 1 },
        heartbeatAt: new Date(),
      },
    });
  }

  it("inserts nothing when the lease is lost during the download", async () => {
    const buffer = csvOf(SYNC_ROW_LIMIT + 10);
    const accepted = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "lease-download" }));

    downloadCsvFile.mockImplementationOnce(async (_ref: string) => {
      await stealLease(accepted.batchId);
      return uploadedBuffer;
    });

    expect(await runCsvImportWorkerOnce()).toBe(true);

    expect(await prisma.expenseRecord.count({ where: { businessProfileId: ctx.profile.id } })).toBe(0);
    const batch = await prisma.cSVImportBatch.findUniqueOrThrow({ where: { id: accepted.batchId } });
    // The reclaiming worker's row state survives untouched: no deferral, no
    // failure stage written over it.
    expect(batch.workerId).toBe("csv:other-worker");
    expect(batch.processingStatus).toBe(CsvImportProcessingStatus.PROCESSING);
    expect(batch.processedRows).toBe(0);
  });

  it("stops after the chunk whose checkpoint finds the lease gone", async () => {
    const buffer = csvOf(SYNC_ROW_LIMIT + 500);
    const accepted = await confirmImport(ctx.user.id, confirmArgs(buffer, { idempotencyKey: "lease-chunk" }));

    const real = expenseService.bulkCreateExpenseRecords;
    const spy = vi.spyOn(expenseService, "bulkCreateExpenseRecords");
    let chunks = 0;
    spy.mockImplementation(async (...parameters: Parameters<typeof real>) => {
      chunks += 1;
      // Between the first chunk's commit and the second chunk's checkpoint —
      // the window a slow chunk leaves open.
      if (chunks === 2) await stealLease(accepted.batchId);
      return real(...parameters);
    });
    try {
      expect(await runCsvImportWorkerOnce()).toBe(true);
    } finally {
      spy.mockRestore();
    }

    // The second chunk's inserts roll back with its rejected checkpoint, and
    // the third never runs.
    expect(await prisma.expenseRecord.count({ where: { businessProfileId: ctx.profile.id } })).toBe(1000);
    const batch = await prisma.cSVImportBatch.findUniqueOrThrow({ where: { id: accepted.batchId } });
    expect(batch.processedRows).toBe(1000);
    expect(batch.importedRows).toBe(1000);
    expect(batch.workerId).toBe("csv:other-worker");
    expect(batch.processingStatus).toBe(CsvImportProcessingStatus.PROCESSING);
  });
});

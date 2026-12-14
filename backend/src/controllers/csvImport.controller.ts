import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import * as csvImportService from "../services/csvImport.service";
import { previewImportUndo, undoImport } from "../services/csvImport/undoImport";
import { csvReviewSummaries, getCsvImportReview } from "../services/importReview.service";
import { ApiError } from "../middleware/error.middleware";
import { datePageQuerySchema, pageOffsetSchema } from "../lib/datePagination";
import { columnsNeedConfirmation } from "../lib/csvColumnDetection";

const columnMappingSchema = z.object({
  date: z.string().min(1).max(255),
  description: z.string().min(1).max(255),
  amount: z.string().min(1).max(255),
  // Capped like every other string in a request body. These are COLUMN NAMES
  // matched against the uploaded file's header row, not content — an over-long
  // one would simply fail to match rather than reach a column — but an
  // unbounded string in a body is an unbounded string, and the neighbouring
  // corrections schema already caps every one of its fields.
  category: z.string().min(1).max(255).optional(),
  vendor: z.string().min(1).max(255).optional(),
  /** The sale/expense column, for a mixed import using the column strategy. */
  recordType: z.string().min(1).max(255).optional(),
});

/**
 * Fixes the owner typed into the "rows that need fixing" panel, keyed by the
 * spreadsheet row number the skip report uses.
 *
 * Deliberately a patch over the uploaded file rather than a replacement for
 * it: the file itself is still what gets stored as the batch's
 * fileReference, the server still parses and validates it, and a correction
 * can only supply the same kind of raw cell text the CSV would have held. So
 * this cannot be used to smuggle past a validation rule — a corrected row is
 * checked exactly as an original one is, and stays skipped if it is still
 * wrong.
 */
const correctionsSchema = z.record(
  z.string().regex(/^\d+$/, "Correction keys are row numbers"),
  z.object({
    date: z.string().max(100).optional(),
    description: z.string().max(255).optional(),
    amount: z.string().max(50).optional(),
    category: z.string().max(100).optional(),
    vendor: z.string().max(150).optional(),
    includedInAvailableFundsBaseline: z.boolean().optional(),
    /** The owner removed the row on the review screen. Only `true` means anything. */
    exclude: z.boolean().optional(),
    /** The owner said this possible duplicate is a separate record. Only `true` means anything. */
    notDuplicate: z.boolean().optional(),
  }),
);

function jsonField<T extends z.ZodTypeAny>(name: string, shape: T) {
  return z
    .string()
    .transform((raw, ctx) => {
      try {
        return JSON.parse(raw);
      } catch {
        ctx.addIssue({ code: "custom", message: `${name} must be valid JSON` });
        return z.NEVER;
      }
    })
    .pipe(shape);
}

const formBoolean = z.preprocess(
  (value) => value === "true" ? true : value === "false" ? false : value,
  z.boolean(),
);

/*
 * EXPORTED for the contract tests, the same reason auth.controller.ts exports
 * its schemas: the clients' `maxLength` attributes are checked against the REAL
 * rule here rather than against a copy of it.
 */
export const confirmSchema = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
  recordType: z.enum(["expense", "sales", "mixed"]),
  /** How a "mixed" file says which row is which. See lib/recordTypeDetection.ts. */
  mixedStrategy: z.enum(["column", "sign"]).optional(),
  title: z.string().trim().min(1).max(150),
  columnMapping: jsonField("columnMapping", columnMappingSchema),
  corrections: jsonField("corrections", correctionsSchema).optional(),
  /**
   * The client's replay token for this confirm. Optional in the SCHEMA but
   * effectively required in practice — see the shim in `confirm` below.
   */
  idempotencyKey: z.string().min(8).max(100).optional(),
  /**
   * The owner's answer to "are these dates day-first or month-first?", sent
   * only when the preview reported the file ambiguous. Absent means "the file
   * speaks for itself", and confirm refuses a file that does not.
   */
  dateFormat: z.enum(["iso", "dmy", "mdy"]).optional(),
  includedInAvailableFundsBaseline: formBoolean.optional(),
  availableFundsBaselineAt: z.string().datetime().optional(),
  /** The owner ticked "these columns are right"; see `assertColumnsConfirmed`. */
  columnsConfirmed: formBoolean.optional(),
});

const previewSchema = confirmSchema.pick({
  businessProfileId: true,
  recordType: true,
  mixedStrategy: true,
  columnMapping: true,
  corrections: true,
  dateFormat: true,
}).partial().refine((input) => Boolean(input.recordType) === Boolean(input.columnMapping), {
  message: "Provide both recordType and columnMapping to validate the CSV.",
});

const stageUploadSchema = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
  idempotencyKey: z.string().min(8).max(100),
});

const stagedReviewSchema = z.object({
  stagedUploadId: z.string().uuid(),
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
  recordType: z.enum(["expense", "sales", "mixed"]),
  mixedStrategy: z.enum(["column", "sign"]).optional(),
  columnMapping: columnMappingSchema,
  corrections: correctionsSchema.optional(),
  dateFormat: z.enum(["iso", "dmy", "mdy"]).optional(),
  includedInAvailableFundsBaseline: z.boolean().optional(),
  availableFundsBaselineAt: z.string().datetime().optional(),
});

export const stagedConfirmSchema = stagedReviewSchema.extend({
  title: z.string().trim().min(1).max(150),
  idempotencyKey: z.string().min(8).max(100).optional(),
  columnsConfirmed: z.boolean().optional(),
});

/**
 * A file whose date and amount columns are not named like them ("Birthday",
 * "Grade") was mapped from its contents alone; a class list reads as expenses
 * that way. Refused until the owner has looked at the columns and said so.
 */
function assertColumnsConfirmed(input: {
  columnMapping: z.infer<typeof columnMappingSchema>;
  columnsConfirmed?: boolean;
}): void {
  if (input.columnsConfirmed !== true && columnsNeedConfirmation(input.columnMapping)) {
    throw new ApiError(
      422,
      "FinSight guessed the date and amount columns from their contents. Check the columns and confirm they are right before importing.",
      { code: "CSV_COLUMNS_UNCONFIRMED" },
    );
  }
}

function validateMixedInput(input: {
  recordType: "expense" | "sales" | "mixed";
  mixedStrategy?: "column" | "sign";
  columnMapping: z.infer<typeof columnMappingSchema>;
}): void {
  if (input.recordType !== "mixed") return;
  if (!input.mixedStrategy) {
    throw new ApiError(400, "mixedStrategy is required when recordType is mixed");
  }
  if (input.mixedStrategy === "column" && !input.columnMapping.recordType) {
    throw new ApiError(400, "columnMapping.recordType is required for the column strategy");
  }
}

function setServerTiming(res: Response, timings: csvImportService.CsvOperationTimings): void {
  const phases: [string, number | undefined][] = [
    ["total", timings.totalMs],
    ["parse", timings.parseMs],
    ["storage", timings.storageMs],
    ["validation", timings.validationMs],
    ["chunk-encode", timings.chunkEncodeMs],
    ["chunk-persist", timings.chunkPersistMs],
    ["chunk-load", timings.chunkLoadMs],
    ["decompress", timings.decompressMs],
    ["insert", timings.insertMs],
  ];
  res.setHeader(
    "Server-Timing",
    phases
      .filter((phase): phase is [string, number] => typeof phase[1] === "number" && Number.isFinite(phase[1]))
      .map(([name, duration]) => `${name};dur=${Math.max(0, duration).toFixed(1)}`)
      .join(", "),
  );
}

export async function preview(req: Request, res: Response) {
  const startedAt = performance.now();
  if (
    req.file &&
    req.body !== null &&
    typeof req.body === "object" &&
    Object.prototype.hasOwnProperty.call(req.body, "idempotencyKey")
  ) {
    const input = stageUploadSchema.parse(req.body);
    const staged = await csvImportService.stageCsvUpload(req.user!.id, {
      businessProfileId: input.businessProfileId,
      buffer: req.file.buffer,
      originalname: req.file.originalname,
      idempotencyKey: input.idempotencyKey,
    });
    setServerTiming(res, staged.timings);
    res.status(200).json(staged.result);
    return;
  }

  if (!req.file) {
    const input = stagedReviewSchema.parse(req.body);
    validateMixedInput(input);
    const staged = await csvImportService.previewStagedCsv(
      req.user!.id,
      input.businessProfileId,
      input.stagedUploadId,
      {
        recordType: input.recordType,
        columnMapping: input.columnMapping,
        corrections: input.corrections,
        mixedStrategy: input.mixedStrategy,
        dateFormat: input.dateFormat,
      },
    );
    setServerTiming(res, staged.timings);
    res.status(200).json(staged.result);
    return;
  }

  const input = previewSchema.parse(req.body);
  const options = input.recordType && input.columnMapping ? {
    recordType: input.recordType,
    columnMapping: input.columnMapping,
    corrections: input.corrections,
    mixedStrategy: input.mixedStrategy,
    dateFormat: input.dateFormat,
  } : undefined;
  const result = input.businessProfileId
    ? await csvImportService.previewCsvForProfile(req.user!.id, input.businessProfileId, req.file.buffer, options)
    : csvImportService.previewCsv(req.file.buffer, options);
  setServerTiming(res, { totalMs: performance.now() - startedAt });
  res.status(200).json(result);
}

const listBatchesQuerySchema = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
  search: z.string().trim().max(150).optional(),
  offset: pageOffsetSchema.optional(),
}).extend(datePageQuerySchema.shape).refine(({ offset, cursor }) => offset === undefined || cursor === undefined, {
  path: ["cursor"], message: "Choose an offset or a cursor",
});

export async function listBatches(req: Request, res: Response) {
  const query = listBatchesQuerySchema.parse(req.query);
  const paginated = query.offset !== undefined || query.pageSize !== undefined || query.cursor !== undefined || query.search !== undefined;
  const page = await csvImportService.listImportBatchesPage(req.user!.id, query.businessProfileId, {
    ...query,
    pageSize: query.pageSize ?? (paginated ? 50 : 100),
  });
  if (page.nextCursor) res.setHeader("X-Next-Cursor", page.nextCursor);
  if (query.offset !== undefined) {
    // History pages only: the reason line beside each import that needs review.
    const reviews = await csvReviewSummaries(req.user!.id, query.businessProfileId, page.items.map((item) => item.id));
    res.status(200).json({ ...page, items: page.items.map((item) => ({ ...item, review: reviews.get(item.id) ?? null })) });
    return;
  }
  res.status(200).json(paginated ? page : page.items);
}

const reviewQuerySchema = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
});

export async function review(req: Request, res: Response) {
  const { batchId } = batchParamsSchema.parse(req.params);
  const { businessProfileId } = reviewQuerySchema.parse(req.query);
  res.status(200).json(await getCsvImportReview(req.user!.id, businessProfileId, batchId));
}

const skippedRowParamsSchema = z.object({
  batchId: z.coerce.number().int().positive().max(2147483647),
  row: z.coerce.number().int().min(2).max(2147483647),
});

const retryBodySchema = z.object({
  businessProfileId: z.number().int().positive().max(2147483647),
  date: z.string().trim().min(1).max(40),
  description: z.string().trim().min(1).max(255),
  amount: z.string().trim().min(1).max(40),
  vendor: z.string().trim().max(150).optional(),
  category: z.string().trim().max(100).optional(),
}).strict();

export async function retrySkippedRow(req: Request, res: Response) {
  const { batchId, row } = skippedRowParamsSchema.parse(req.params);
  const { businessProfileId, ...fix } = retryBodySchema.parse(req.body);
  res.status(201).json(await csvImportService.retrySkippedCsvRow(req.user!.id, businessProfileId, batchId, row, fix));
}

export async function dismissSkippedRow(req: Request, res: Response) {
  const { batchId, row } = skippedRowParamsSchema.parse(req.params);
  const { businessProfileId } = reviewQuerySchema.parse(req.query);
  await csvImportService.dismissSkippedCsvRow(req.user!.id, businessProfileId, batchId, row);
  res.status(204).end();
}

const batchParamsSchema = z.object({
  batchId: z.coerce.number().int().positive().max(2147483647),
});

const previewBatchQuerySchema = z.object({
  expenseId: z.coerce.number().int().positive().max(2147483647).optional(),
  otherExpenseId: z.coerce.number().int().positive().max(2147483647).optional(),
});

export async function undoPreview(req: Request, res: Response) {
  const params = batchParamsSchema.parse(req.params);
  res.status(200).json(await previewImportUndo(req.user!.id, params.batchId));
}

const undoBodySchema = z.object({
  /** Also delete records the owner edited after importing. Off unless they ticked it. */
  includeEdited: z.boolean().optional(),
});

export async function undo(req: Request, res: Response) {
  const params = batchParamsSchema.parse(req.params);
  const body = undoBodySchema.parse(req.body ?? {});
  res.status(200).json(await undoImport(req.user!.id, params.batchId, body.includeEdited === true));
}

export async function previewBatch(req: Request, res: Response) {
  const params = batchParamsSchema.parse(req.params);
  const { expenseId, otherExpenseId } = previewBatchQuerySchema.parse(req.query);
  const result = await csvImportService.previewImportBatch(req.user!.id, params.batchId, expenseId, otherExpenseId);
  // Null covers "not this owner's batch" too (previewImportBatch never
  // distinguishes the two, matching requireOwnedBusinessProfile's rule), so
  // this 404 carries the same non-disclosure guarantee as everywhere else.
  if (!result) {
    throw new ApiError(404, "No preview available for this import");
  }
  res.status(200).json(result);
}

export async function confirm(req: Request, res: Response) {
  if (!req.file) {
    const input = stagedConfirmSchema.parse(req.body);
    validateMixedInput(input);
    assertColumnsConfirmed(input);
    const staged = await csvImportService.confirmStagedImport(
      req.user!.id,
      input.businessProfileId,
      input.stagedUploadId,
      {
        recordType: input.recordType,
        mixedStrategy: input.mixedStrategy,
        title: input.title,
        columnMapping: input.columnMapping,
        corrections: input.corrections,
        dateFormat: input.dateFormat,
        includedInAvailableFundsBaseline: input.includedInAvailableFundsBaseline,
        availableFundsBaselineAt: input.availableFundsBaselineAt,
      },
    );
    setServerTiming(res, staged.timings);
    const accepted = staged.result.processingStatus === "PENDING" || staged.result.processingStatus === "PROCESSING";
    res.status(accepted ? 202 : 201).json(staged.result);
    return;
  }
  const startedAt = performance.now();
  const input = confirmSchema.parse(req.body);

  /*
   * A mixed file has to say HOW it is mixed, and the two strategies need
   * different things. Refused here rather than defaulted: guessing a strategy
   * is guessing which rows are money in and which are money out, and getting
   * that silently wrong is the one outcome this whole feature must not produce.
   */
  validateMixedInput(input);
  assertColumnsConfirmed(input);

  // Older clients also need replay protection after a lost network response.
  // A fresh explicit token still allows an intentional new import of the file.
  const fallbackKey = `http-${createHash("sha256")
    .update(JSON.stringify(input))
    .update(req.file.buffer)
    .digest("hex")}`;

  const result = await csvImportService.confirmImport(req.user!.id, {
    businessProfileId: input.businessProfileId,
    recordType: input.recordType,
    mixedStrategy: input.mixedStrategy,
    title: input.title,
    buffer: req.file.buffer,
    originalname: req.file.originalname,
    columnMapping: input.columnMapping,
    corrections: input.corrections,
    idempotencyKey: input.idempotencyKey ?? fallbackKey,
    dateFormat: input.dateFormat,
    includedInAvailableFundsBaseline: input.includedInAvailableFundsBaseline,
    availableFundsBaselineAt: input.availableFundsBaselineAt,
  });

  /*
   * 202 when the file was too large to import inside the request: the batch
   * exists and the worker has it, but no records are written yet. The client
   * polls the status route below. 201 keeps its old meaning — the import is
   * finished and the counts in the body are final.
   */
  const accepted = result.processingStatus === "PENDING" || result.processingStatus === "PROCESSING";
  setServerTiming(res, { totalMs: performance.now() - startedAt });
  res.status(accepted ? 202 : 201).json(result);
}

const stageParamsSchema = z.object({
  stageId: z.string().uuid(),
});

export async function deleteStage(req: Request, res: Response) {
  const { stageId } = stageParamsSchema.parse(req.params);
  await csvImportService.deleteStagedCsvUpload(req.user!.id, stageId);
  res.status(204).send();
}

export async function batchStatus(req: Request, res: Response) {
  const params = batchParamsSchema.parse(req.params);
  const status = await csvImportService.getImportBatchStatus(req.user!.id, params.batchId);
  res.status(200).json(status);
}

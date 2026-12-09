import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { SUPABASE_REQUEST_TIMEOUT_MS, supabaseAdmin } from "../config/supabase";
import { env } from "../config/env";
import { ApiError } from "../middleware/error.middleware";
import { logger } from "../config/logger";
import { PAYMENT_PROOF_URL_TTL_SECONDS } from "../config/plans";

// [ADDED] Not provisioned by the Supabase connection step (which only
// created "receipts") — CSVImportBatch.fileReference is NOT NULL in the
// data dictionary, so a real stored reference is needed, not a fake one.
const CSV_IMPORT_BUCKET = "csv-imports";
/** Private: payment proofs are reached only through a short signed link (admin) or not at all (owner). */
const PAYMENT_PROOF_BUCKET = "payment-proofs";

// Public, unlike receipts/csv-imports — a profile photo or business logo is
// rendered directly as an <img src>, so the URL has to work with no auth
// header attached. Neither bucket holds anything sensitive enough to need
// the signed-URL indirection the private buckets require.
const AVATAR_BUCKET = "avatars";

// One retry, for genuinely transient Storage failures (network blips, 5xx).
//
// HISTORICAL NOTE: this retry was originally added to paper over a
// "mysterious intermittent RLS 403 under concurrent load". That diagnosis
// was wrong. The real cause was that auth.service called
// signInWithPassword on the shared supabaseAdmin client, which left the
// signed-in user's `authenticated`-role session on it, so every later
// upload authenticated as that user instead of as service_role. It only
// looked intermittent because it depended on whether a login had happened
// in the process yet — and no number of retries could ever fix it, since
// the client stayed contaminated until restart. Fixed at the source in
// config/supabase.ts (createPasswordAuthClient). The retry stays because
// it's still reasonable for real transients, but it is no longer load-
// bearing: an RLS 403 here now means something is genuinely misconfigured
// and should be investigated, not retried away.
/**
 * How long to wait before the second attempt.
 *
 * An owner is holding a phone waiting for this, so it is a pause, not a
 * backoff schedule. Retrying in the same tick — which is what it used to do —
 * re-ran the request while whatever caused the first failure was still
 * happening, which is the one moment it is least likely to work.
 */
const STORAGE_RETRY_DELAY_MS = 250;
const STORAGE_UPLOAD_ATTEMPTS = 2;

export const PUBLIC_IMAGE_UPLOAD_TRANSACTION_TIMEOUT_MS = 15_000;
// Deletion waits out both bounded Storage attempts plus the transaction window
// before its first public-prefix inventory.
export const PUBLIC_IMAGE_UPLOAD_SETTLE_MS =
  (SUPABASE_REQUEST_TIMEOUT_MS * STORAGE_UPLOAD_ATTEMPTS)
  + STORAGE_RETRY_DELAY_MS
  + PUBLIC_IMAGE_UPLOAD_TRANSACTION_TIMEOUT_MS;

/**
 * Is a second attempt worth the owner's time?
 *
 * Only a failure that might not repeat. A 4xx is Storage stating something
 * about THIS request — the object already exists, the path is invalid, the
 * key is not allowed — and repeating it verbatim gets the same answer, so it
 * used to cost two round trips to reach the same 502. 429 is the exception:
 * it is a 4xx that explicitly means "later". A failure with no status at all
 * is a transport failure, which is the case the retry exists for.
 */
function isRetryableStorageFailure(error: unknown): boolean {
  const raw = (error as { status?: number; statusCode?: string | number }).status
    ?? (error as { statusCode?: string | number }).statusCode;
  const status = typeof raw === "string" ? Number(raw) : raw;
  if (status === undefined || !Number.isFinite(status)) return true;
  return status === 429 || status >= 500;
}

async function uploadWithRetry(
  bucket: string,
  path: string,
  buffer: Buffer,
  contentType: string,
  options: { upsert?: boolean } = {},
) {
  for (let attempt = 1; attempt <= STORAGE_UPLOAD_ATTEMPTS; attempt++) {
    const uploadOptions = options.upsert ? { contentType, upsert: true } : { contentType };
    const { error } = await supabaseAdmin.storage.from(bucket).upload(path, buffer, uploadOptions);
    if (!error) return;

    const status = (error as { status?: number }).status;
    const statusCode = (error as { statusCode?: string }).statusCode;
    const retryable = isRetryableStorageFailure(error);
    logger.error({ bucket, attempt, status, statusCode, retryable }, "Storage upload failed");

    if (attempt === STORAGE_UPLOAD_ATTEMPTS || !retryable) {
      throw new ApiError(502, "Could not upload file to storage");
    }
    await new Promise((resolve) => setTimeout(resolve, STORAGE_RETRY_DELAY_MS));
  }
}

const RECEIPT_IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export async function uploadReceiptImage(
  businessProfileId: number,
  buffer: Buffer,
  mimetype: string,
  _originalname: string,
) {
  const ext = RECEIPT_IMAGE_EXTENSIONS[mimetype];
  if (!ext) throw new ApiError(400, "Receipt image must be JPEG, PNG, or WEBP");
  const path = `${businessProfileId}/${randomUUID()}.${ext}`;
  await uploadWithRetry(env.SUPABASE_STORAGE_BUCKET, path, buffer, mimetype);
  return path;
}

/**
 * How long a receipt image link stays valid. Long enough to open a record,
 * read the receipt and think about it; short enough that a URL copied out of
 * devtools or a shared screenshot stops working well before it could be
 * passed around. The receipts bucket is private precisely so these links are
 * the only way in.
 */
export const RECEIPT_URL_TTL_SECONDS = 10 * 60;

/**
 * A temporary link to a stored receipt image.
 *
 * Returns null rather than throwing when the link can't be minted — a record
 * whose thumbnail is missing should still open and still be editable. Losing
 * the picture is a degraded page; a 500 here would be a page the owner cannot
 * use at all, over an image.
 */
export async function signedReceiptImageUrl(path: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.storage
    .from(env.SUPABASE_STORAGE_BUCKET)
    .createSignedUrl(path, RECEIPT_URL_TTL_SECONDS);

  if (error || !data?.signedUrl) {
    logger.error({ bucket: env.SUPABASE_STORAGE_BUCKET }, "Could not sign receipt image URL");
    return null;
  }
  return data.signedUrl;
}

/**
 * Downloads a private receipt image for durable background processing.
 * Unlike the UI's signed URL this is service-to-service and returns the real
 * bytes; a missing object is a failed job, not an empty OCR result.
 */
export async function downloadReceiptImage(path: string): Promise<Buffer> {
  const { data, error } = await supabaseAdmin.storage.from(env.SUPABASE_STORAGE_BUCKET).download(path);
  if (error || !data) {
    throw new ApiError(502, "Could not download receipt image");
  }
  return Buffer.from(await data.arrayBuffer());
}

export interface ReceiptImageObjectInfo {
  sizeBytes: number;
  mimetype: "image/jpeg" | "image/png" | "image/webp";
}

/** Reads Storage metadata before a receipt object is materialized. */
export async function inspectReceiptImage(path: string): Promise<ReceiptImageObjectInfo> {
  const { data, error } = await supabaseAdmin.storage.from(env.SUPABASE_STORAGE_BUCKET).info(path);
  const mimetype = data?.contentType;
  if (
    error ||
    !data ||
    !Number.isSafeInteger(data.size) ||
    (data.size ?? 0) <= 0 ||
    (mimetype !== "image/jpeg" && mimetype !== "image/png" && mimetype !== "image/webp")
  ) {
    throw new ApiError(502, "Stored receipt evidence is unavailable");
  }
  return { sizeBytes: data.size!, mimetype };
}

/** Refuses an oversized object from metadata before asking Storage for its body. */
export async function downloadReceiptImageBounded(
  path: string,
  maxBytes: number,
  expected: ReceiptImageObjectInfo,
): Promise<Buffer> {
  if (expected.sizeBytes > maxBytes) throw new ApiError(413, "Stored receipt evidence exceeds its byte limit");
  const buffer = await downloadReceiptImage(path);
  if (buffer.byteLength !== expected.sizeBytes || buffer.byteLength > maxBytes) {
    throw new ApiError(400, "Stored receipt evidence changed during processing");
  }
  return buffer;
}

/**
 * How long a link to an imported CSV stays valid.
 *
 * The same reasoning as RECEIPT_URL_TTL_SECONDS, and deliberately the same
 * number: an imported spreadsheet holds the owner's actual figures, so the
 * csv-imports bucket is private for exactly the reason the receipts one is,
 * and a link that leaks out of devtools should stop working just as quickly.
 */
const CSV_URL_TTL_SECONDS = 10 * 60;

/**
 * Recovers the name the owner's file had before it was stored.
 *
 * uploadCsvFile writes `<profileId>/<uuid>-<originalname>`, so the original is
 * whatever follows the UUID. Worth undoing rather than serving the stored path
 * as-is: a file that lands in the owner's Downloads folder as
 * "9f2e1c40-...-expenses.csv" is one they cannot recognise a month later,
 * which defeats the point of offering it.
 *
 * Falls back to the stored basename when the path is not the shape uploadCsvFile
 * writes — an ugly but honest name beats a confidently wrong one.
 */
function originalCsvName(path: string): string {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const withoutUuid = basename.replace(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i,
    "",
  );
  return withoutUuid || basename;
}

/**
 * A temporary link that downloads the file a CSV import came from.
 *
 * `download` rather than an inline view, unlike a receipt photo: a browser
 * renders a spreadsheet as a wall of commas, and the place an owner can
 * actually compare a row against the record it became is their own
 * spreadsheet program.
 *
 * Returns null rather than throwing, exactly as signedReceiptImageUrl does. A
 * record whose source file has since been swept (see lib/sourceCleanup) must
 * still open and still be editable — losing the link is a degraded panel, and
 * a 500 here would be an unusable page over a file the owner may not even want.
 */
export async function signedCsvFileUrl(path: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.storage
    .from(CSV_IMPORT_BUCKET)
    .createSignedUrl(path, CSV_URL_TTL_SECONDS, { download: originalCsvName(path) });

  if (error || !data?.signedUrl) {
    logger.error({ bucket: CSV_IMPORT_BUCKET }, "Could not sign CSV file URL");
    return null;
  }
  return data.signedUrl;
}

/**
 * Removes a stored object, and never fails the caller if it cannot.
 *
 * Deletion is always the SECOND half of an operation whose first half has
 * already succeeded — the database row is gone by the time this runs. If
 * Storage is briefly unreachable, the right outcome is an orphaned file and a
 * logged warning, not an error thrown at an owner whose record was in fact
 * deleted exactly as they asked. An orphan can be swept later; a 500 on a
 * successful delete cannot be taken back.
 *
 * Returns whether the object is gone, so a caller that wants to report or
 * count failures can.
 */
async function removeObject(bucket: string, path: string): Promise<boolean> {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { error } = await supabaseAdmin.storage.from(bucket).remove([path]);
    if (!error) return true;

    const status = (error as { status?: number }).status;
    const statusCode = (error as { statusCode?: string }).statusCode;
    const retryable = isRetryableStorageFailure(error);
    logger.error({ bucket, attempt, status, statusCode, retryable }, "Storage object deletion failed");
    if (attempt === 2 || !retryable) return false;
    await new Promise((resolve) => setTimeout(resolve, STORAGE_RETRY_DELAY_MS));
  }
  return false;
}

/** Deletes a receipt image. Safe to call for a path that is already gone. */
export async function deleteReceiptImage(path: string): Promise<boolean> {
  return removeObject(env.SUPABASE_STORAGE_BUCKET, path);
}

/** Deletes an uploaded CSV. Safe to call for a path that is already gone. */
export async function deleteCsvFile(path: string): Promise<boolean> {
  return removeObject(CSV_IMPORT_BUCKET, path);
}

export interface StoredCsvObject {
  path: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export async function listCsvFilesForProfile(
  businessProfileId: number,
  maxObjects: number,
  offset = 0,
): Promise<{ objects: StoredCsvObject[]; truncated: boolean }> {
  const objects: StoredCsvObject[] = [];
  const prefix = `${businessProfileId}/`;
  let scanned = 0;
  while (scanned < maxObjects + 1) {
    const limit = Math.min(100, maxObjects + 1 - scanned);
    const { data, error } = await supabaseAdmin.storage.from(CSV_IMPORT_BUCKET).list(String(businessProfileId), {
      limit,
      offset: offset + scanned,
      sortBy: { column: "name", order: "asc" },
    });
    if (error || !data) throw new Error("Could not list CSV Storage objects");
    for (const object of data) {
      if (!object.id || object.name.includes("/")) continue;
      objects.push({
        path: `${prefix}${object.name}`,
        createdAt: object.created_at ?? null,
        updatedAt: object.updated_at ?? null,
      });
    }
    scanned += data.length;
    if (data.length < limit) break;
  }
  return { objects: objects.slice(0, maxObjects), truncated: scanned > maxObjects };
}

/** Resolves one of this service's public URLs to its bucket-relative object key. */
export function publicImagePathFromUrl(url: string): string | null {
  const marker = `/storage/v1/object/public/${AVATAR_BUCKET}/`;
  const markerAt = url.indexOf(marker);
  if (markerAt === -1) return null;
  const encodedPath = url.slice(markerAt + marker.length).split("?")[0]!;
  try {
    const path = decodeURIComponent(encodedPath);
    return /^(?:users|businesses)\/[1-9]\d*(?:\.[^/]+)?$/.test(path) ? path : null;
  } catch {
    return null;
  }
}

const RANDOM_PUBLIC_IMAGE_KEY = /\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** True for an avatar/logo key written before uploads got a random suffix. */
export function isGuessablePublicImagePath(path: string): boolean {
  return !RANDOM_PUBLIC_IMAGE_KEY.test(path);
}

/** Reads one avatar/logo object back, or null when it cannot be fetched. */
export async function downloadPublicImage(path: string): Promise<{ buffer: Buffer; mimetype: string } | null> {
  const { data, error } = await supabaseAdmin.storage.from(AVATAR_BUCKET).download(path);
  if (error || !data) return null;
  return { buffer: Buffer.from(await data.arrayBuffer()), mimetype: data.type };
}

/** Deletes one known avatar/logo object key. */
export async function deletePublicImagePath(path: string): Promise<boolean> {
  return removeObject(AVATAR_BUCKET, path);
}

/** Removes an avatar/logo from its persisted public URL, including cache-bust query strings. */
export async function deletePublicImageUrl(url: string): Promise<boolean> {
  const path = publicImagePathFromUrl(url);
  return path ? deletePublicImagePath(path) : true;
}

/**
 * Lists every object owned by one user or business: `<id>.<random>` uploads
 * and the older `<id>` / `<id>.<ext>` keys. With `settledBefore`, objects
 * created at or after it (or with no creation time) are left out.
 */
export async function listPublicImagePaths(prefix: string, settledBefore?: Date): Promise<string[]> {
  const match = /^(users|businesses)\/([1-9]\d*)$/.exec(prefix);
  if (!match) throw new Error("Invalid public-image ownership prefix");
  const [, folder, stem] = match;
  const paths: string[] = [];
  let offset = 0;

  while (true) {
    const limit = 100;
    const { data, error } = await supabaseAdmin.storage.from(AVATAR_BUCKET).list(folder!, {
      limit,
      offset,
      search: stem!,
      sortBy: { column: "name", order: "asc" },
    });
    if (error || !data) {
      const rawStatus = (error as { status?: number; statusCode?: string | number } | null)?.status
        ?? (error as { statusCode?: string | number } | null)?.statusCode;
      if (Number(rawStatus) === 404) return [];
      throw new Error("Could not list public image objects");
    }
    for (const object of data) {
      if (!object.id || object.name.includes("/")) continue;
      if (settledBefore && !(object.created_at && new Date(object.created_at) < settledBefore)) continue;
      if (object.name === stem || object.name.startsWith(`${stem}.`)) {
        paths.push(`${folder}/${object.name}`);
      }
    }
    offset += data.length;
    if (data.length < limit) break;
  }
  return paths;
}

/**
 * Best-effort cleanup of an owner's replaced or orphaned images. Objects
 * younger than the upload settle window are skipped: another upload may
 * have written one and not yet committed its URL.
 */
export async function deleteSupersededPublicImages(
  prefix: string,
  keepPaths: readonly (string | null)[],
): Promise<boolean> {
  try {
    const settledBefore = new Date(Date.now() - PUBLIC_IMAGE_UPLOAD_SETTLE_MS);
    const paths = (await listPublicImagePaths(prefix, settledBefore)).filter((path) => !keepPaths.includes(path));
    const removed = await Promise.all(paths.map((path) => deletePublicImagePath(path)));
    return removed.every(Boolean);
  } catch (error) {
    logger.error({ err: error, prefix }, "Could not inventory superseded public images");
    return false;
  }
}

/**
 * Fetches an imported CSV's own bytes back out of storage, for previewing it
 * as a table rather than only offering it as a download.
 *
 * Returns null on any failure — no object at that path, bucket unreachable —
 * for the same reason signedCsvFileUrl does: the panel this feeds must
 * degrade to "no preview available", never take the record's edit page down
 * with it.
 */
export async function downloadCsvFile(path: string): Promise<Buffer | null> {
  const { data, error } = await supabaseAdmin.storage.from(CSV_IMPORT_BUCKET).download(path);
  if (error || !data) {
    logger.error({ bucket: CSV_IMPORT_BUCKET }, "Could not download CSV file");
    return null;
  }
  return Buffer.from(await data.arrayBuffer());
}

/**
 * Reduces a client-supplied filename to something safe to embed in a storage
 * key, while keeping it recognisable to the owner.
 *
 * WHY SANITISE RATHER THAN DROP. uploadReceiptImage and uploadPublicImage
 * both discard the original name entirely and keep only the extension, which
 * is the simplest safe thing. This one cannot: signedCsvFileUrl reads the
 * name back out of the key (see originalCsvName) to name the download, so an
 * owner opening their Downloads folder a month later sees "expenses.csv"
 * rather than a bare UUID. The name is load-bearing here, so it has to be
 * made safe rather than thrown away.
 *
 * WHAT IT DEFENDS AGAINST. The name arrives from the client verbatim and was
 * previously interpolated straight into the object key, so a crafted name
 * containing "/" or ".." could steer the written key outside the
 * `<profileId>/` prefix every other object in the bucket lives under. Object
 * stores generally treat keys as opaque strings rather than filesystem paths,
 * which is why this was a latent risk rather than an active break — but the
 * prefix is what makes a key attributable to one business, and nothing should
 * be able to write outside its own.
 *
 * An ALLOWLIST, not a list of bad characters to remove: anything outside
 * [A-Za-z0-9._-] becomes an underscore, which covers path separators,
 * control characters, quotes and unicode lookalikes in one rule rather than
 * as a list of individually-remembered cases. Leading dots are stripped
 * separately, so a name cannot begin ".." even though dots are otherwise
 * allowed.
 *
 * The UUID already guarantees uniqueness, so two different names collapsing
 * to the same sanitised string is harmless. The length cap keeps the whole
 * key inside VARCHAR(255) with room for the profile id and UUID prefix, and
 * the fallback covers a name that sanitises away to nothing at all.
 */
export function safeStoredFileName(originalname: string): string {
  const basename = originalname.split(/[/\\]/).pop() ?? "";
  const cleaned = basename
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^\.+/, "")
    .replace(/\.{2,}/g, "_")
    .slice(0, 100);
  return cleaned || "upload.csv";
}

/**
 * Chooses the private object path before an upload starts.
 *
 * Staged CSV imports persist this path before touching Storage. If the process
 * dies after Storage accepted the bytes but before the request completes, the
 * database still names the object and the expiry/purge worker can remove it.
 */
export function csvFileReference(
  businessProfileId: number,
  objectId: string,
  originalname: string,
): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(objectId)) {
    throw new ApiError(500, "Could not prepare CSV storage");
  }
  return `${businessProfileId}/${objectId}-${safeStoredFileName(originalname)}`;
}

/** Uploads only to the already-persisted path for this business profile. */
export async function uploadCsvFileAtReference(
  businessProfileId: number,
  path: string,
  buffer: Buffer,
): Promise<void> {
  const safeReference = new RegExp(
    `^${businessProfileId}/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$`,
    "i",
  );
  if (!safeReference.test(path) || path.includes("..") || path.length > 255) {
    throw new ApiError(500, "Could not prepare CSV storage");
  }
  await uploadWithRetry(CSV_IMPORT_BUCKET, path, buffer, "text/csv");
}

export async function uploadCsvFile(businessProfileId: number, buffer: Buffer, originalname: string) {
  const path = csvFileReference(businessProfileId, randomUUID(), originalname);
  await uploadCsvFileAtReference(businessProfileId, path, buffer);
  return path;
}

const PUBLIC_IMAGE_FORMATS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};
const PUBLIC_IMAGE_MAX_PIXELS = 25_000_000;

export type ValidatedPublicImage = Readonly<{
  buffer: Buffer;
  mimetype: string;
}>;

const validatedPublicImages = new WeakSet<ValidatedPublicImage>();

export async function validatePublicImageUpload(
  buffer: Buffer,
  mimetype: string,
): Promise<ValidatedPublicImage> {
  const expectedFormat = PUBLIC_IMAGE_FORMATS[mimetype];
  if (!expectedFormat || buffer.length === 0) {
    throw new ApiError(400, "Photo must be JPEG, PNG, or WEBP");
  }
  try {
    const image = sharp(buffer, { failOn: "error", limitInputPixels: PUBLIC_IMAGE_MAX_PIXELS });
    const metadata = await image.metadata();
    if (
      metadata.format !== expectedFormat ||
      !metadata.width ||
      !metadata.height ||
      (metadata.pages ?? 1) > 1
    ) {
      throw new ApiError(400, "The photo type does not match its contents");
    }
    await image.resize({ width: 1, height: 1, fit: "inside" }).toBuffer();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "This photo could not be read. Choose a JPEG, PNG, or WEBP image up to 25 megapixels.");
  }

  const validated = { buffer, mimetype };
  validatedPublicImages.add(validated);
  return validated;
}

// The bucket is public, so a random suffix keeps one owner's image from
// being found by counting ids. Deletion inventories the prefix because
// Storage may commit before the DB URL.
async function uploadPublicImage(
  prefix: string,
  buffer: Buffer,
  mimetype: string,
  _originalname: string,
  validated?: ValidatedPublicImage,
) {
  if (
    !validated
    || !validatedPublicImages.has(validated)
    || validated.buffer !== buffer
    || validated.mimetype !== mimetype
  ) {
    await validatePublicImageUpload(buffer, mimetype);
  }
  const path = `${prefix}.${randomUUID()}`;
  // upsert keeps a retried attempt from failing on the first one's object.
  await uploadWithRetry(AVATAR_BUCKET, path, buffer, mimetype, { upsert: true });
  return supabaseAdmin.storage.from(AVATAR_BUCKET).getPublicUrl(path).data.publicUrl;
}

export async function uploadUserAvatar(
  userId: number,
  buffer: Buffer,
  mimetype: string,
  originalname: string,
  validated?: ValidatedPublicImage,
) {
  return uploadPublicImage(`users/${userId}`, buffer, mimetype, originalname, validated);
}

export async function uploadBusinessLogo(
  businessProfileId: number,
  buffer: Buffer,
  mimetype: string,
  originalname: string,
  validated?: ValidatedPublicImage,
) {
  return uploadPublicImage(`businesses/${businessProfileId}`, buffer, mimetype, originalname, validated);
}

/** Stores an owner's payment proof under their id; `mimetype` is the sniffed type. */
export async function uploadPaymentProof(userId: number, buffer: Buffer, mimetype: string): Promise<string> {
  const ext = RECEIPT_IMAGE_EXTENSIONS[mimetype];
  if (!ext) throw new ApiError(400, "The proof must be a JPEG, PNG or WebP image.");
  const path = `users/${userId}/${randomUUID()}.${ext}`;
  await uploadWithRetry(PAYMENT_PROOF_BUCKET, path, buffer, mimetype);
  return path;
}

/** A five-minute link for an administrator; null when it could not be minted. */
export async function signedPaymentProofUrl(path: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.storage.from(PAYMENT_PROOF_BUCKET).createSignedUrl(path, PAYMENT_PROOF_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    logger.error({ bucket: PAYMENT_PROOF_BUCKET }, "Could not sign payment proof URL");
    return null;
  }
  return data.signedUrl;
}

/** True once the object is gone (already-missing counts). */
export async function deletePaymentProof(path: string): Promise<boolean> {
  return removeObject(PAYMENT_PROOF_BUCKET, path);
}

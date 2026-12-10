import { PaymentChannel, Prisma } from "@prisma/client";
import sharp from "sharp";
import { PAYMENT_QR_MAX_BYTES } from "../config/plans";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { writeAudit } from "./admin.service";
import { sniffProofImage } from "./payment.service";

type QrRow = { channel: PaymentChannel; mimeType: string; image: Uint8Array; updatedAt: Date };

const QR_SELECT = { channel: true, mimeType: true, image: true, updatedAt: true } as const;

function dataUrl(row: QrRow): string {
  return `data:${row.mimeType};base64,${Buffer.from(row.image).toString("base64")}`;
}

/** One QR change at a time, so "added" versus "replaced" in the audit log is always right. */
async function lockQrCodes(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('payment_qr_codes'))`;
}

function byChannel<T>(rows: QrRow[], map: (row: QrRow) => T): Record<PaymentChannel, T | null> {
  const out = Object.fromEntries(Object.values(PaymentChannel).map((channel) => [channel, null])) as Record<PaymentChannel, T | null>;
  for (const row of rows) out[row.channel] = map(row);
  return out;
}

/** For owners: each channel's QR as a data URL, or null. */
export async function ownerPaymentQrCodes() {
  return byChannel(await prisma.paymentQrCode.findMany({ select: QR_SELECT }), dataUrl);
}

/** For the admin Settings page: the image and when it was last changed. */
export async function adminPaymentQrCodes() {
  return byChannel(await prisma.paymentQrCode.findMany({ select: QR_SELECT }), (row) => ({
    image: dataUrl(row),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function setPaymentQr(input: { actorId: number; channel: PaymentChannel; buffer: Buffer; requestId?: string }) {
  if (input.buffer.length > PAYMENT_QR_MAX_BYTES) throw new ApiError(400, "The QR image must be 300 KB or smaller.");
  const mimeType = sniffProofImage(input.buffer);
  if (!mimeType) throw new ApiError(400, "The QR code must be a JPEG, PNG or WebP image.");
  // A valid header is not enough: owners have to be able to scan what replaces the old code.
  const decodes = await sharp(input.buffer, { failOn: "error" })
    .stats()
    .then(() => true, () => false);
  if (!decodes) throw new ApiError(400, "That image couldn't be read. Upload the QR code again.");
  const image = new Uint8Array(input.buffer);
  await prisma.$transaction(async (tx) => {
    await lockQrCodes(tx);
    const existing = await tx.paymentQrCode.findUnique({ where: { channel: input.channel }, select: { channel: true } });
    await tx.paymentQrCode.upsert({
      where: { channel: input.channel },
      create: { channel: input.channel, mimeType, image, updatedById: input.actorId },
      update: { mimeType, image, updatedById: input.actorId },
    });
    await writeAudit(tx, {
      actorId: input.actorId,
      action: existing ? "payment_qr.replaced" : "payment_qr.added",
      targetType: "payment_qr",
      targetId: input.channel,
      reason: `${existing ? "Replaced" : "Added"} the ${input.channel} QR code`,
      requestId: input.requestId,
      after: { channel: input.channel, bytes: input.buffer.length },
    });
  });
  return adminPaymentQrCodes();
}

export async function removePaymentQr(input: { actorId: number; channel: PaymentChannel; requestId?: string }) {
  await prisma.$transaction(async (tx) => {
    await lockQrCodes(tx);
    const { count } = await tx.paymentQrCode.deleteMany({ where: { channel: input.channel } });
    if (count === 0) throw new ApiError(404, "There is no QR code for that account.");
    await writeAudit(tx, {
      actorId: input.actorId,
      action: "payment_qr.removed",
      targetType: "payment_qr",
      targetId: input.channel,
      reason: `Removed the ${input.channel} QR code`,
      requestId: input.requestId,
    });
  });
  return adminPaymentQrCodes();
}

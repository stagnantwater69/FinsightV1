import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { Request } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { ApiError } from "../lib/apiError";
import { assertChatBusiness } from "../services/chatSelection.service";

export const selectionFields = {
  clientKey: z.string().uuid(),
  revision: z.number().int().positive().max(2147483647),
};
const querySchema = z.object({ clientKey: selectionFields.clientKey, revision: z.coerce.number().pipe(selectionFields.revision) });
const businessId = z.number().int().positive().max(2147483647);

interface Scope {
  userId: number;
  businessProfileId: number;
  key?: string;
  revision?: number;
  deadline: number;
}

const scope = new AsyncLocalStorage<Scope>();
export const currentChatScope = () => scope.getStore();

// requireAuth has already verified this token. Bind the tab to its session across token refreshes.
export function sessionClientKey(req: Request, clientKey: string) {
  const token = req.get("Authorization")?.slice(7) ?? "";
  let session = token;
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    if (typeof claims.session_id === "string" && claims.session_id) session = claims.session_id;
  } catch { /* Opaque access tokens are scoped to the verified token itself. */ }
  const hash = createHash("sha256").update(JSON.stringify([req.user!.id, session, clientKey])).digest("hex");
  return [hash.slice(0, 8), hash.slice(8, 12), "4" + hash.slice(13, 16), "a" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
}

function unavailable(): never {
  throw new ApiError(404, "Business profile not found", { code: "CHAT_SELECTION_INVALID" });
}

export async function checkCurrentSelection(tx?: Prisma.TransactionClient) {
  const current = currentChatScope();
  if (current?.key && current.revision) {
    await assertChatBusiness(current.userId, current.key, current.revision, current.businessProfileId, tx);
  }
}

export const requireChatScope = asyncHandler(async (req, res, next) => {
  const userId = req.user!.id;
  const read = req.method === "GET" || req.method === "DELETE" || req.method === "HEAD";
  const supplied = read ? req.query.businessProfileId : req.body?.businessProfileId;
  let businessProfileId = supplied === undefined ? undefined : (read ? z.coerce.number().pipe(businessId) : businessId).parse(supplied);
  let key: string | undefined;
  let revision: number | undefined;
  if (req.query.clientKey !== undefined || req.query.revision !== undefined) {
    const query = querySchema.parse(req.query);
    if (!businessProfileId) unavailable();
    key = sessionClientKey(req, query.clientKey);
    revision = query.revision;
    await assertChatBusiness(userId, key, revision, businessProfileId);
  } else {
    // Older clients cannot disambiguate multiple profiles. Only a single active profile is safe.
    const profiles = await prisma.businessProfile.findMany({ where: { userId, archivedAt: null }, take: 2, select: { id: true } });
    if (profiles.length !== 1 || (businessProfileId !== undefined && profiles[0]!.id !== businessProfileId)) unavailable();
    businessProfileId = profiles[0]!.id;
  }
  res.set("Cache-Control", "private, no-store");
  scope.run({ userId, businessProfileId, key, revision, deadline: Date.now() + 12000 }, next);
});

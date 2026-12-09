import { supabaseAdmin } from "../config/supabase";
import { prisma } from "../config/prisma";

export interface AccessTokenVerdict {
  authUserId?: string;
  error: { message: string; name?: string; status?: number } | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The JWT header, read WITHOUT verifying anything; it only picks the path. */
function unverifiedHeader(token: string): { alg?: unknown; kid?: unknown } | undefined {
  const header = token.split(".")[0];
  if (!header) return undefined;
  try {
    return JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as { alg?: unknown; kid?: unknown };
  } catch {
    return undefined;
  }
}

/*
 * Confirms an access token and says whose it is.
 *
 * A token signed with the project's asymmetric key (ES256/RS256) is checked
 * here: the signature against Supabase's published public keys, which
 * supabase-js caches, so no request reaches Supabase Auth. Anything else —
 * the legacy shared-secret tokens, or something that is not a JWT at all —
 * goes to `getUser`, which asks Supabase as before. Either path refuses a
 * forged token; the header only decides which one does the refusing.
 *
 * A valid signature alone is not enough. It stays valid until the token
 * expires (an hour by default), while Supabase deletes the session on log out,
 * "log out everywhere" and a password reset. `getUser` checks that the session
 * still exists, so the local path must too, or a signed-out token would keep
 * working for the rest of its hour.
 */
export async function verifyAccessToken(token: string): Promise<AccessTokenVerdict> {
  const header = unverifiedHeader(token);
  const asymmetric =
    typeof header?.alg === "string" && !header.alg.startsWith("HS") && typeof header.kid === "string";
  if (!asymmetric) {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    return error || !data.user ? { error: error ?? { message: "No user for this token" } } : { authUserId: data.user.id, error: null };
  }

  // getClaims returns auth and network errors; it only throws when WebCrypto
  // rejects the token itself (an alg the published key does not use), which is a refusal.
  const { data, error } = await supabaseAdmin.auth.getClaims(token).catch(() => ({
    data: null,
    error: { message: "Invalid token" },
  }));
  if (error || !data) return { error: error ?? { message: "Invalid token" } };

  // Only a signed-in user's token carries both; API keys and service tokens do not.
  const { sub, session_id: sessionId } = data.claims;
  if (typeof sub !== "string" || typeof sessionId !== "string" || !UUID.test(sub) || !UUID.test(sessionId)) {
    return { error: { message: "Not a user session token" } };
  }

  const live = await prisma.$queryRaw<unknown[]>`
    SELECT 1 FROM auth.sessions
    WHERE id = ${sessionId}::uuid AND user_id = ${sub}::uuid AND (not_after IS NULL OR not_after > now())
    LIMIT 1`;
  if (live.length === 0) return { error: { message: "Session from session_id claim in JWT does not exist" } };

  return { authUserId: sub, error: null };
}

export interface SessionAssurance {
  /** "aal2" once the session has passed a second factor. */
  aal: "aal1" | "aal2" | null;
  /** When TOTP was last verified in this session, in epoch ms; null if never. */
  totpVerifiedAt: number | null;
}

/*
 * Reads the MFA claims from a token's payload. Call it ONLY on a token that
 * verifyAccessToken accepted (directly or through verifiedTokenCache, which is
 * keyed by the whole token): the signature covers the payload, so once the
 * token is verified these claims are Supabase's, not the caller's.
 */
export function sessionAssurance(token: string): SessionAssurance {
  let claims: { aal?: unknown; amr?: unknown } = {};
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as typeof claims;
  } catch {
    // Not a JWT (only possible for tokens a test fake accepts): no assurance.
  }
  const aal = claims.aal === "aal1" || claims.aal === "aal2" ? claims.aal : null;
  const totpSeconds = Array.isArray(claims.amr)
    ? Math.max(
        ...claims.amr.map((entry: { method?: unknown; timestamp?: unknown }) =>
          entry?.method === "totp" && typeof entry.timestamp === "number" ? entry.timestamp : -1,
        ),
        -1,
      )
    : -1;
  return { aal, totpVerifiedAt: totpSeconds >= 0 ? totpSeconds * 1000 : null };
}

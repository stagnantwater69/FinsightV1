/**
 * Sessions for the admin-portal suites. Tokens are HS256-shaped, so
 * verifyAccessToken sends them to `auth.getUser`, which the fake below answers
 * for any token this helper issued. The payload carries the MFA claims the
 * real Supabase token would: `aal`, and `amr` with the TOTP timestamp.
 */
const issued = new Map<string, string>();
export const supabaseCalls: { method: string; args: unknown[] }[] = [];

export function sessionToken(authId: string, mfa: { aal?: "aal1" | "aal2"; totpAgoMs?: number } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const amr = [{ method: "password", timestamp: now - 600 }];
  if (mfa.totpAgoMs !== undefined) amr.push({ method: "totp", timestamp: Math.floor((Date.now() - mfa.totpAgoMs) / 1000) });
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = [
    encode({ alg: "HS256", typ: "JWT" }),
    encode({ sub: authId, exp: now + 3600, aal: mfa.aal ?? "aal1", amr }),
    `sig-${issued.size}`,
  ].join(".");
  issued.set(token, authId);
  return token;
}

export const fakeSupabaseAuth = {
  async getUser(token: string) {
    const id = issued.get(token);
    return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: "bad token" } };
  },
  admin: {
    async updateUserById(id: string, attrs: unknown) {
      supabaseCalls.push({ method: "updateUserById", args: [id, attrs] });
      return { data: { user: { id } }, error: null };
    },
    async getUserById(id: string) {
      return {
        data: { user: { id, identities: [{ provider: "google", identity_data: { sub: "secret" } }], app_metadata: {} } },
        error: null,
      };
    },
    mfa: {
      async listFactors() {
        return { data: { factors: [{ id: "f1", factor_type: "totp", status: "verified" }] }, error: null };
      },
    },
  },
};

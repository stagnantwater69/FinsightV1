import { supabase } from "../../lib/supabaseClient";

export type MfaState = "verified" | "challenge" | "enrol";

/** Where this session stands: already aal2, has a factor to verify, or has none yet. */
export async function mfaState(): Promise<MfaState> {
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) throw error;
  if (data.currentLevel === "aal2") return "verified";
  return data.nextLevel === "aal2" ? "challenge" : "enrol";
}

/** Starts enrolment, clearing any half-finished factor so the new one is the only one. */
export async function startEnrolment() {
  const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) throw listError;
  for (const factor of factors.all) {
    if (factor.status !== "unverified") continue;
    const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
    if (error) throw error;
  }
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp" });
  if (error) throw error;
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
}

/**
 * Checks a 6-digit code. On success Supabase replaces the stored session with
 * one whose token carries aal2 and a fresh TOTP time, which every following
 * API request then sends.
 */
export async function verifyCode(code: string, factorId?: string) {
  let id = factorId;
  if (!id) {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) throw error;
    id = data.totp[0]?.id;
    if (!id) throw new Error("No authenticator is set up for this account.");
  }
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: id, code });
  if (error) throw new Error("That code didn't match. Check the time on your phone and try the newest code.");
}

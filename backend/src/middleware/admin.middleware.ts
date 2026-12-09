import type { NextFunction, Request, Response } from "express";
import { securityEvent } from "../lib/securityLog";

/** How recently TOTP must have been verified for a step-up action. */
export const STEP_UP_WINDOW_MS = 5 * 60_000;

/*
 * Runs after requireAuth, which has already refused any account that is not
 * ACTIVE and read the role from the database on this request. The role check
 * comes first, so an owner is told only "no" and learns nothing about MFA.
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== "ADMIN") {
    if (req.user) securityEvent("admin.refused_role", { userId: req.user.id });
    return res.status(403).json({ error: "This page is for FinSight administrators.", code: "ADMIN_ONLY" });
  }
  if (req.user.assurance?.aal !== "aal2") {
    return res.status(403).json({ error: "Verify your authenticator code to continue.", code: "MFA_REQUIRED" });
  }
  next();
}

/** For actions that change someone's account: TOTP verified in the last five minutes. */
export function requireRecentTotp(req: Request, res: Response, next: NextFunction) {
  const verifiedAt = req.user?.assurance?.totpVerifiedAt;
  if (verifiedAt == null || Date.now() - verifiedAt > STEP_UP_WINDOW_MS) {
    return res.status(403).json({
      error: "Enter a fresh authenticator code to confirm this change.",
      code: "STEP_UP_REQUIRED",
    });
  }
  next();
}

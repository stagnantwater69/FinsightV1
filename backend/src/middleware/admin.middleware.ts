import type { NextFunction, Request, Response } from "express";
import { securityEvent } from "../lib/securityLog";

/*
 * Runs after requireAuth, which has already refused any account that is not
 * ACTIVE and read the role from the database on this request.
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== "ADMIN") {
    if (req.user) securityEvent("admin.refused_role", { userId: req.user.id });
    return res.status(403).json({ error: "This page is for FinSight administrators.", code: "ADMIN_ONLY" });
  }
  next();
}

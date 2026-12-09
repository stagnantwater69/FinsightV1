/**
 * Makes an existing FinSight account an administrator, or (with --revoke)
 * an owner again. This is the only way a role changes: there is no endpoint
 * for it, and signup and Supabase user metadata never set one.
 *
 *   npm run admin:grant -- person@example.com
 *   npm run admin:grant -- person@example.com --revoke
 *
 * Runs against whatever DATABASE_URL points at, so check it first. Each change
 * writes a row to AdminAuditLog with no actor (the server console). Revoking
 * the last active administrator is refused. The new admin must then enrol an
 * authenticator app at /admin before any admin page opens.
 */
import { UserRole } from "@prisma/client";
import { prisma } from "../src/config/prisma";
import { setUserRole } from "../src/services/admin.service";

async function main() {
  const args = process.argv.slice(2);
  const email = args.find((arg) => !arg.startsWith("--"));
  if (!email) {
    console.error("Usage: npm run admin:grant -- <email> [--revoke]");
    process.exitCode = 1;
    return;
  }
  const role = args.includes("--revoke") ? UserRole.OWNER : UserRole.ADMIN;
  const { userId, changed } = await setUserRole(email, role, role === UserRole.ADMIN ? "granted from the server console" : "revoked from the server console");
  console.log(changed ? `Account ${userId} is now ${role}.` : `Account ${userId} was already ${role}; nothing changed.`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

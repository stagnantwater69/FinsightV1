import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { RouteContentFallback } from "./RouteContentFallback";

/** `admin` marks the admin portal: administrator accounts are sent there from every owner page. */
export function ProtectedRoute({ children, admin = false }: { children: ReactNode; admin?: boolean }) {
  const { profile, loading, sessionExpired } = useAuth();

  if (loading) return <RouteContentFallback fullPage message="Checking your session…" />;

  if (!profile) {
    // The flag rides along in route state so /login can explain why the user
    // is suddenly looking at it, rather than appearing to have logged them out
    // for no reason.
    return <Navigate to="/login" replace state={{ sessionExpired }} />;
  }

  if (profile.role === "ADMIN" && !admin) return <Navigate to="/admin" replace />;

  return <>{children}</>;
}

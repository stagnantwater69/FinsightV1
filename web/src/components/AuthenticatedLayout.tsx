import { Suspense } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { ProtectedRoute } from "./ProtectedRoute";
import { BusinessProfileProvider } from "../context/BusinessProfileContext";
import { ExpenseCategoryProvider } from "../context/ExpenseCategoryContext";
import { NotificationProvider } from "../context/NotificationContext";
import { TourProvider } from "../context/TourContext";
import { AiChatProvider } from "../context/AiChatContext";
import { ReportingPeriodProvider } from "../context/ReportingPeriodContext";
import { RouteDataPrefetchProvider } from "../lib/routeDataPrefetch";
import { FutureDatedRecordsProvider } from "../context/FutureDatedRecordsContext";
import { FutureDateGate } from "./FutureDateGate";
import { AppShell } from "./AppShell";
import { AskFinSightDrawer } from "./AskFinSightDrawer";
import { UpgradePrompt } from "./UpgradePrompt";
import { RequireBusinessProfile } from "./RequireBusinessProfile";
import { RouteContentFallback } from "./RouteContentFallback";
import { BusinessOwnedBoundary } from "./BusinessOwnedBoundary";

/**
 * Provider order matters here: notifications are scoped to the selected
 * business profile, so NotificationProvider has to sit inside
 * BusinessProfileProvider to read it.
 *
 * AiChatProvider sits inside BusinessProfileProvider for the same reason — a
 * conversation belongs to one business — and OUTSIDE AppShell, so the shell's
 * own GlobalSearch can open the drawer, and so the whole conversation survives
 * every route change beneath it. Ask FinSight losing its thread on navigation
 * is the exact bug this placement exists to prevent; moving it inside a page
 * or inside RequireBusinessProfile would reintroduce it.
 * BusinessOwnedBoundary remounts this business-owned subtree only when the
 * selected business changes. Route changes keep it intact.
 *
 * RequireBusinessProfile sits inside the profile provider because it decides on
 * the profile list, and inside AppShell so the redirect it may issue happens
 * without the chrome flashing in first.
 */
export function AuthenticatedLayout() {
  const { pathname } = useLocation();
  const pageModule = pathname === "/insights/recovery" ? "Recovery Target"
    : pathname === "/insights/spending-impact" ? "Spending Impact"
    : pathname.startsWith("/insights/expense-behavior") ? "Expense Insights"
    : pathname === "/dashboard" ? "Dashboard" : undefined;
  return (
    <ProtectedRoute>
      <BusinessProfileProvider>
        <ExpenseCategoryProvider>
          <BusinessOwnedBoundary>
            <NotificationProvider>
              {/* Pages share the month list and keep their own period selections. */}
              <ReportingPeriodProvider>
                {/* TourProvider wraps AppShell so the shell can hold its Quick-add
                    menu open for the tour steps that highlight items inside it. */}
                <TourProvider>
                  <AiChatProvider pageModule={pageModule}>
                    {/* Records dated after today lock the record and insight
                        pages behind a correction screen until they are fixed. */}
                    <FutureDatedRecordsProvider>
                      {/* Lets nav links start a screen's main read on intent. */}
                      <RouteDataPrefetchProvider>
                        <AppShell>
                          <FutureDateGate>
                            <Suspense fallback={<RouteContentFallback />}>
                              <RequireBusinessProfile />
                            </Suspense>
                          </FutureDateGate>
                        </AppShell>
                      </RouteDataPrefetchProvider>
                    </FutureDatedRecordsProvider>
                    {/* One instance for the whole authenticated app, not one per
                        page: the drawer portals to <body> anyway, and four copies
                        would be four open flags racing each other. */}
                    <AskFinSightDrawer />
                    <UpgradePrompt />
                  </AiChatProvider>
                </TourProvider>
              </ReportingPeriodProvider>
            </NotificationProvider>
          </BusinessOwnedBoundary>
        </ExpenseCategoryProvider>
      </BusinessProfileProvider>
    </ProtectedRoute>
  );
}

/**
 * The wizard's shell: authenticated and profile-aware, but WITHOUT AppShell.
 *
 * Deliberately no navigation chrome. A sidebar full of Records, Insights and
 * Categories during setup offers an owner a dozen doors into an app that has
 * nothing behind any of them yet, and every one of those doors would bounce
 * them straight back here.
 */
export function OnboardingLayout() {
  return (
    <ProtectedRoute>
      <BusinessProfileProvider>
        <Outlet />
      </BusinessProfileProvider>
    </ProtectedRoute>
  );
}

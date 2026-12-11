import { matchPath, useLocation } from "react-router-dom";
import { RECORD_SOURCE_PATH, recordSourceKind } from "../lib/recordSource";
import { RecordSourceSkeleton } from "./RecordSourceSkeleton";
import { SkeletonDashboard, SkeletonFormFields, SkeletonLine, SkeletonPanel, SkeletonRows } from "./Skeleton";

const cardClass = "rounded-2xl border border-paper-200 bg-paper";

function layoutForPath(path: string) {
  if (/^\/(auth|login|register|recover-password|verify-email)(\/|$)/.test(path)) return "auth";
  if (path === "/dashboard") return "dashboard";
  if (path === "/calendar") return "calendar";
  if (path === "/" || /^\/(blogs|faqs|tutorials|contact|privacy|terms)$/.test(path)) return "public";
  if (/\/(new|edit|operating-schedule)$/.test(path) || /^\/(onboarding|profile|settings|account-settings)(\/|$)/.test(path)) return "form";
  if (/^\/(records|notifications|business-profiles|support|admin)(\/|$)/.test(path)) return "list";
  if (/^\/insights(\/|$)/.test(path)) return "report";
  return "generic";
}

export function RouteContentFallback({ fullPage = false, message }: { fullPage?: boolean; message?: string }) {
  const { pathname, search, state } = useLocation();
  const matchingSource = matchPath(RECORD_SOURCE_PATH, pathname);
  const layout = layoutForPath(pathname.replace(/\/$/, "") || "/");
  const rootClass = fullPage ? "min-h-dvh bg-paper-50 px-4 py-8 sm:px-8 sm:py-12" : "";

  if (matchingSource) {
    return <div className={rootClass}><RecordSourceSkeleton kind={recordSourceKind(state, matchingSource.params.type, search)} label={message} /></div>;
  }
  if (layout === "dashboard") {
    return <div className={rootClass}><SkeletonDashboard label={message} /></div>;
  }

  return (
    <div role="status" aria-live="polite" className={rootClass}>
      <span className="sr-only">{message ?? "Loading page…"}</span>
      <div aria-hidden className="space-y-5 motion-safe:animate-fade-up">
        {layout === "auth" ? (
          <div className={`mx-auto mt-8 max-w-md space-y-6 p-6 sm:mt-12 sm:p-8 ${cardClass}`}>
            <div className="space-y-3"><SkeletonLine className="h-7 w-44" /><SkeletonLine className="w-3/4" /></div>
            <SkeletonFormFields fields={pathname === "/register" ? 4 : 2} />
          </div>
        ) : layout === "public" ? (
          <div className="mx-auto max-w-5xl space-y-8">
            <div className="flex items-center justify-between border-b border-paper-200 pb-4"><SkeletonLine className="h-6 w-28" /><SkeletonLine className="w-20" /></div>
            <div className="mx-auto max-w-2xl space-y-4 py-12 sm:py-20">
              <SkeletonLine className="mx-auto h-8 w-3/4 sm:h-12" />
              <SkeletonLine className="mx-auto w-1/2" />
              <div className="skeleton mx-auto mt-6 h-11 w-36 rounded-xl" />
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4 pb-1">
              <div className="space-y-3"><SkeletonLine className="h-7 w-40" /><SkeletonLine className="w-52 max-w-full" /></div>
              {layout === "list" || layout === "calendar" ? <div className="skeleton h-11 w-28 rounded-xl" /> : null}
            </div>
            {layout === "form" ? (
              <div className={`max-w-3xl p-5 sm:p-6 ${cardClass}`}><SkeletonFormFields fields={4} /></div>
            ) : layout === "list" ? (
              <div className={`overflow-hidden ${cardClass}`}>
                <div className="flex items-center gap-3 border-b border-paper-200 p-3">
                  <div className="skeleton h-10 w-full max-w-72 rounded-lg" /><div className="skeleton h-10 w-24 shrink-0 rounded-lg" />
                </div>
                <SkeletonRows rows={7} />
              </div>
            ) : layout === "calendar" ? (
              <div className={`overflow-hidden ${cardClass}`}>
                <div className="flex items-center justify-between border-b border-paper-200 p-4"><SkeletonLine className="h-5 w-28" /><SkeletonLine className="w-16" /></div>
                <div className="grid grid-cols-7 gap-px bg-paper-200">
                  {Array.from({ length: 28 }, (_, index) => (
                    <div key={index} className="h-10 bg-paper px-2 py-2 sm:h-16"><SkeletonLine className="h-2 w-3" /></div>
                  ))}
                </div>
              </div>
            ) : layout === "report" ? (
              <div className="grid gap-5 lg:grid-cols-2">
                <SkeletonPanel lines={5} />
                <SkeletonPanel lines={5} />
                <div className={`p-5 lg:col-span-2 ${cardClass}`}><div className="skeleton h-56 w-full rounded-xl" /></div>
              </div>
            ) : <SkeletonPanel lines={6} />}
          </>
        )}
      </div>
    </div>
  );
}

import { lazy, Suspense, useEffect } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { RecordSourceSkeleton } from "../components/RecordSourceSkeleton";
import { Callout } from "../components/ui";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { recordSourceKind, type SourceSelection } from "../lib/recordSource";
import { loadRecordSourceDetails } from "../lib/routeLoaders";

const SourceDetails = lazy(() => loadRecordSourceDetails().then((module) => ({ default: module.SourceDetails })));

export function RecordSource() {
  const { businessId, type, id } = useParams();
  const { search, state } = useLocation();
  const kindHint = recordSourceKind(state, type, search);
  const { profiles, selected, selectProfile, loading, error } = useBusinessProfiles();
  const business = profiles.find((profile) => String(profile.id) === businessId);
  const recordId = Number(id);
  const validRecord = id === String(recordId) && Number.isSafeInteger(recordId) && recordId > 0
    && (type === "expense" || type === "sales");
  const businessProfileId = business?.id;

  useEffect(() => {
    if (validRecord && businessProfileId !== undefined && businessProfileId !== selected?.id) {
      selectProfile(businessProfileId);
    }
  }, [validRecord, businessProfileId, selected?.id, selectProfile]);

  const record: SourceSelection | null = validRecord && businessProfileId !== undefined && businessProfileId === selected?.id
    ? { businessProfileId, type, id: recordId }
    : null;

  return (
    <div>
      <nav aria-label="Breadcrumb" className="mb-3 text-sm xl:hidden">
        <ol className="flex min-w-0 items-center gap-2 text-ink-600">
          {business ? (
            <>
              <li className="min-w-0 truncate">{business.name}</li>
              <li aria-hidden><ChevronRight size={14} /></li>
            </>
          ) : null}
          <li className="shrink-0">
            <Link to={{ pathname: "/records", search }} className="link-action inline-flex min-h-tap items-center">Records</Link>
          </li>
          <li aria-hidden><ChevronRight size={14} /></li>
          <li className="shrink-0 font-semibold text-ink-900" aria-current="page">Source details</li>
        </ol>
      </nav>
      <h1 className="sr-only">Source details</h1>
      <section aria-label="Source details">
        {record ? (
          <Suspense key={`${businessProfileId}:${type}:${recordId}`} fallback={<RecordSourceSkeleton kind={kindHint} />}>
            <SourceDetails record={record} expanded kindHint={kindHint} />
          </Suspense>
        ) : validRecord && (loading || business) ? (
          <RecordSourceSkeleton kind={kindHint} />
        ) : (
          <Callout tone="warn"><p role="alert">{error ?? "This record source is unavailable."}</p></Callout>
        )}
      </section>
    </div>
  );
}

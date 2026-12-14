import { lazy, Suspense, useState } from "react";
import type { SourceSelection } from "../lib/recordSource";
import { loadRecordSourceDetails } from "../lib/routeLoaders";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { LoadingRows } from "./Skeleton";

const SourceDetails = lazy(() => loadRecordSourceDetails().then((module) => ({ default: module.SourceDetails })));

export function RecordSourceAction({ record }: { record: SourceSelection }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>View source</Button>
      <RecordSourceModal record={open ? record : null} onClose={() => setOpen(false)} />
    </>
  );
}

export function RecordSourceModal({ record, onClose }: { record: SourceSelection | null; onClose: () => void }) {
  return (
    <Modal open={record !== null} onClose={onClose} title="Source details" size="wide">
      {record ? (
        <Suspense fallback={<LoadingRows label="Loading source details…" />}>
          <SourceDetails key={`${record.businessProfileId}:${record.type}:${record.id}`} record={record} />
        </Suspense>
      ) : null}
    </Modal>
  );
}

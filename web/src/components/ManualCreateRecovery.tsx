import { Link } from "react-router-dom";
import { Button } from "./Button";
import { FormError } from "./Field";
import { Callout } from "./ui";
import type { useManualRecordCreate } from "../lib/useManualRecordCreate";

export function ManualCreateRecovery({ recovery }: { recovery: ReturnType<typeof useManualRecordCreate> }) {
  if (!recovery.pending && !recovery.corrupt) return recovery.error ? <FormError>{recovery.error}</FormError> : null;
  const confirmed = Boolean(recovery.pending?.confirmedRecord);
  if (confirmed) {
    return <Callout tone="brand"><p role="status">Saved. Press Finish recovery to close this; nothing is sent again.</p></Callout>;
  }
  return (
    <Callout tone="warn">
      <p role="status">
        {recovery.corrupt ? "A save here couldn't be read." : "We couldn't confirm this was saved."}{" "}
        <Link to="/records" target="_blank" rel="noopener noreferrer" className="link-action">Check your records</Link>
        {recovery.corrupt ? ", then start over." : ", then try again or start over."}
      </p>
      {recovery.deferredDraft ? <p className="mt-1">Your other draft comes back after this.</p> : null}
      <Button type="button" variant="secondary" size="sm" className="mt-2" disabled={recovery.busy} onClick={() => void recovery.resolveAfterChecking()}>Start over</Button>
      {recovery.error ? <p role="alert" className="mt-2 text-sm">{recovery.error}</p> : null}
    </Callout>
  );
}

import { FormError } from "./Field";
import type { useManualRecordCreate } from "../lib/useManualRecordCreate";

/** Only a failed save's message; an unconfirmed save from an earlier visit is cleared when the form opens. */
export function ManualCreateRecovery({ recovery }: { recovery: ReturnType<typeof useManualRecordCreate> }) {
  return recovery.error ? <FormError>{recovery.error}</FormError> : null;
}

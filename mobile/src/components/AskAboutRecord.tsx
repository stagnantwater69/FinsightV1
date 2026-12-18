import { useState } from "react";
import { useChatActions } from "../context/chatActions";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import type { RecordItem } from "../lib/types";
import { AskFinSight } from "./AskFinSight";
import { Button } from "./ui";

type RecordReference = Pick<RecordItem, "id" | "type" | "businessProfileId" | "largeExpenseFlag">;

export function AskAboutRecord({ record, disabled }: { record: RecordReference; disabled: boolean }) {
  const { selected } = useBusinessProfiles();
  const chat = useChatActions();
  const [open, setOpen] = useState(false);
  if (!chat || selected?.id !== record.businessProfileId) return null;

  const label = record.type === "expense" ? "expense" : "sale";
  const question = record.largeExpenseFlag
    ? "Why was this expense marked as large?"
    : `What does this ${label} show, and does it need review?`;
  function close() {
    const state = chat?.getState();
    const focus = state?.pendingFocus;
    if (state && !state.pendingSend && !state.sending && state.activeId === null && state.input === question &&
        focus?.kind === "record" && focus.recordType === record.type && focus.recordId === record.id) {
      chat?.newChat();
    }
    setOpen(false);
  }

  return (
    <>
      <Button title={`Ask about this ${label}`} variant="ghost" disabled={disabled}
        onPress={() => {
          const state = chat.getState();
          if (!state.sending && !state.pendingSend) {
            chat.prepareQuestion(question, undefined,
              { kind: "record", recordType: record.type, recordId: record.id }, "Records Review");
          }
          setOpen(true);
        }} />
      {open ? <AskFinSight visible onClose={close} module="Records Review" /> : null}
    </>
  );
}

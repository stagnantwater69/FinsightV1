import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import type { ChatMessage } from "../../lib/types";

/** The server refuses a sixth answer to one question (CHAT_VERSION_LIMIT). */
export const VERSION_CAP = 5;

const iconButton =
  "tap flex h-8 w-8 items-center justify-center rounded-md text-ink-500 transition hover:text-ink-800 disabled:cursor-not-allowed disabled:text-ink-300 disabled:hover:text-ink-300";

/**
 * The latest answer's version controls: ‹ n / N › once there is more than one
 * answer, and "Try another answer" until the cap. Older answers show neither;
 * the thread continued from the version they show.
 */
export function AnswerVersionControls({
  message,
  canRegenerate,
  onRegenerate,
  onSwitch,
}: {
  message: ChatMessage;
  canRegenerate: boolean;
  onRegenerate: () => void;
  onSwitch: (versionId: number) => void;
}) {
  const versions = message.versions ?? [];
  const count = versions.length > 1 ? versions.length : 1;
  const index = Math.min(Math.max(versions.findIndex((version) => version.id === message.id), 0), count - 1);
  return (
    <>
      {count > 1 ? (
        <span className="flex items-center">
          <button type="button" aria-label="Previous answer" disabled={index === 0} onClick={() => onSwitch(versions[index - 1]!.id)} className={iconButton}>
            <ChevronLeft aria-hidden size={16} />
          </button>
          <span aria-live="polite" className="min-w-[2.5rem] text-center text-xs font-medium tabular-nums text-ink-600">
            <span aria-hidden>{index + 1} / {count}</span>
            <span className="sr-only">Answer {index + 1} of {count}</span>
          </span>
          <button type="button" aria-label="Next answer" disabled={index === count - 1} onClick={() => onSwitch(versions[index + 1]!.id)} className={iconButton}>
            <ChevronRight aria-hidden size={16} />
          </button>
        </span>
      ) : null}
      {canRegenerate && count < VERSION_CAP ? (
        <button type="button" aria-label="Try another answer" title="Try another answer" onClick={onRegenerate} className={iconButton}>
          <RefreshCw aria-hidden size={15} />
        </button>
      ) : null}
    </>
  );
}

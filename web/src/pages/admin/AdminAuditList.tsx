import { ACTION_LABEL, describeChange, formatWhen, fullName, type AuditEntry } from "./adminApi";

export function AuditList({ entries, empty, showTarget = true }: { entries: AuditEntry[]; empty: string; showTarget?: boolean }) {
  if (entries.length === 0) return <p className="py-6 text-center text-sm text-ink-500">{empty}</p>;
  return (
    <ul className="divide-y divide-paper-200">
      {entries.map((entry) => {
        const change = describeChange(entry);
        const target = entry.targetType === "user" ? "account" : entry.targetType.replaceAll("_", " ");
        const details = [showTarget ? `${target} #${entry.targetId}` : null, change].filter(Boolean).join(" · ");
        return (
          <li key={entry.id} className="break-words py-3 text-sm">
            <p className="font-semibold text-ink-900">
              {ACTION_LABEL[entry.action] ?? entry.action}
              {details ? <span className="admin-audit-details font-normal text-ink-500"><span className="admin-audit-separator"> · </span>{details}</span> : null}
            </p>
            <p className="text-ink-700">“{entry.reason}”</p>
            <p className="admin-audit-byline text-xs text-ink-500">
              <span>{entry.actor ? fullName(entry.actor) : entry.actorId === null ? "Server console" : `Admin #${entry.actorId}`}</span>
              <span className="admin-audit-separator"> · </span>
              <time dateTime={entry.createdAt}>{formatWhen(entry.createdAt)}</time>
            </p>
          </li>
        );
      })}
    </ul>
  );
}

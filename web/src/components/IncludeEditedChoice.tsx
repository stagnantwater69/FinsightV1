import { useState } from "react";

/** Its own state, because the confirm dialog renders the body it was given once. */
export function IncludeEditedChoice({ count, onChange }: { count: number; onChange: (checked: boolean) => void }) {
  const [checked, setChecked] = useState(false);
  return (
    <label className="mt-3 flex min-h-tap cursor-pointer items-center gap-2.5">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => { setChecked(event.target.checked); onChange(event.target.checked); }}
        className="h-4 w-4 shrink-0 accent-brand-600"
      />
      <span className="text-sm font-medium text-ink-800">
        Also delete the {count.toLocaleString()} {count === 1 ? "record" : "records"} I edited
      </span>
    </label>
  );
}

import { LoaderCircle } from "lucide-react";

export function InlineLoading({ children, className = "", align = "center" }: { children: string; className?: string; align?: "start" | "center" }) {
  return (
    <p role="status" className={`flex items-center gap-2 text-xs text-ink-600 ${align === "center" ? "justify-center" : "justify-start"} ${className}`}>
      <LoaderCircle size={14} aria-hidden className="shrink-0 motion-safe:animate-spin" />
      {children}
    </p>
  );
}

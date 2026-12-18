export function ThinkingBubble() {
  return (
    <div aria-hidden className="flex items-center gap-2.5 rounded-2xl rounded-tl-md border border-paper-200 bg-paper px-4 py-2.5 text-sm text-ink-600 shadow-sm">
      <span className="flex h-3 items-end gap-1">
        {[0, 150, 300].map((delay) => (
          <span key={delay} className="h-1.5 w-1.5 rounded-full bg-brand-500 motion-safe:animate-dot-rise" style={{ animationDelay: `${delay}ms` }} />
        ))}
      </span>
      <span>Preparing your answer…</span>
    </div>
  );
}

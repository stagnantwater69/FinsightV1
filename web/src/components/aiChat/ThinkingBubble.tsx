import { useEffect, useState } from "react";
import { useReducedMotion } from "../../lib/useReducedMotion";

/**
 * Only steps the server really takes for every answer. Nothing here claims a
 * count or a specific record, because the client does not know either.
 */
const THINKING_PHRASES = ["Reading your records…", "Checking the figures…", "Writing your answer…"];
const PHRASE_MS = 2500;

/**
 * The wait for an answer, beside Fin's pulsing badge: three dots rising in
 * turn and a caption that moves through the phrases above. Reduced motion keeps
 * the dots still and the first caption fixed. Decorative: the thread's status
 * region says the same thing once, in words.
 */
export function ThinkingBubble() {
  const reduced = useReducedMotion();
  const [phrase, setPhrase] = useState(0);
  useEffect(() => {
    if (reduced) return;
    const timer = window.setInterval(() => setPhrase((p) => (p + 1) % THINKING_PHRASES.length), PHRASE_MS);
    return () => window.clearInterval(timer);
  }, [reduced]);
  return (
    <div aria-hidden className="flex items-center gap-2.5 rounded-2xl rounded-tl-md border border-paper-200 bg-paper px-4 py-2.5 text-sm text-ink-600 shadow-sm">
      <span className="flex h-3 items-end gap-1">
        {[0, 150, 300].map((delay) => (
          <span key={delay} className="h-1.5 w-1.5 rounded-full bg-brand-500 motion-safe:animate-dot-rise" style={{ animationDelay: `${delay}ms` }} />
        ))}
      </span>
      <span key={phrase} className="motion-safe:animate-fade-in">{THINKING_PHRASES[reduced ? 0 : phrase]}</span>
    </div>
  );
}

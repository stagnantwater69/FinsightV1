/**
 * The brand lettering only; surrounding layouts own mascot size and color.
 *
 * Sora rather than a display serif: Cinzel's Roman serifs and high stroke
 * contrast thin out badly at the 16px the sidebar renders this at, where the
 * light strokes half-disappear into the dark rail. Sora at 800 holds its
 * weight at that size.
 *
 * The app UI is Nunito; Sora (`font-wordmark`) is kept for this mark only,
 * as a tracked, uppercase, 800-weight shape to recognise, not a line to read.
 *
 * `sightClassName` is optional and paints the second half of the mark only —
 * the two-tone "Fin/Sight" treatment the sidebar has always used. It is a
 * prop rather than a fixed colour because the rail is the one surface whose
 * own background flips per theme, so its colours have to come from the
 * caller's themed tokens; the marketing and auth layouts pass nothing and
 * stay single-tone.
 */
export function Wordmark({
  className = "",
  sightClassName,
}: {
  className?: string;
  sightClassName?: string;
}) {
  return (
    <span className={`font-wordmark font-extrabold uppercase tracking-[0.08em] whitespace-nowrap ${className}`}>
      Fin{sightClassName ? <span className={sightClassName}>Sight</span> : "Sight"}
    </span>
  );
}

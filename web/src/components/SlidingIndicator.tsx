import { useEffect, useLayoutEffect, useRef, useState } from "react";

const ACTIVE =
  '[aria-selected="true"],[aria-checked="true"],[aria-pressed="true"],[data-active="true"],[aria-current="page"]';

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Edge timings: the edge heading toward the new option leads, the other trails. */
const LEAD_MS = 260;
const TRAIL_MS = 440;
const EASE = "cubic-bezier(.22,1,.36,1)";

/**
 * The highlight behind the selected option of a tab list or segmented
 * control. On a switch the edge nearest the new option moves first and the
 * far edge catches up, so the highlight stretches across and settles rather
 * than sliding as a rigid block.
 *
 * Render it as the first child of the list. The list must be `relative`;
 * options sit above the highlight with `relative z-10` (or any positioned
 * ancestor after it) and drop their own selected background.
 */
export function SlidingIndicator({
  activeKey,
  className,
}: {
  /** Changes whenever the selection does, so the highlight is re-measured. */
  activeKey: unknown;
  className: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [animate, setAnimate] = useState(false);
  // Which way the last move went on each axis: right / down is true.
  const [dir, setDir] = useState({ x: true, y: true });
  const last = useRef<Box | null>(null);

  useLayoutEffect(() => {
    const list = ref.current?.parentElement;
    if (!list) return;
    const measure = () => {
      const active = list.querySelector<HTMLElement>(ACTIVE);
      if (!active) return setBox(null);
      // Rects, not offsetLeft: an option inside a positioned <li> reports
      // offsets relative to that <li>, not to the list.
      const l = list.getBoundingClientRect();
      const a = active.getBoundingClientRect();
      const left = a.left - l.left - list.clientLeft + list.scrollLeft;
      const top = a.top - l.top - list.clientTop + list.scrollTop;
      const next = {
        left,
        top,
        right: list.clientWidth - left - a.width,
        bottom: list.clientHeight - top - a.height,
      };
      const prev = last.current;
      if (prev && (prev.left !== left || prev.top !== top)) {
        setDir((d) => ({ x: left === prev.left ? d.x : left > prev.left, y: top === prev.top ? d.y : top > prev.top }));
      }
      last.current = next;
      setBox(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeKey]);

  // Placed without motion first, so it never slides in from the corner on load.
  useEffect(() => {
    if (!box || animate) return;
    const frame = requestAnimationFrame(() => setAnimate(true));
    return () => cancelAnimationFrame(frame);
  }, [box, animate]);

  const [leftMs, rightMs] = dir.x ? [TRAIL_MS, LEAD_MS] : [LEAD_MS, TRAIL_MS];
  const [topMs, bottomMs] = dir.y ? [TRAIL_MS, LEAD_MS] : [LEAD_MS, TRAIL_MS];

  return (
    <span
      ref={ref}
      aria-hidden
      data-testid="sliding-indicator"
      className={`pointer-events-none absolute ${box ? "" : "hidden"} ${className}`}
      style={
        box
          ? {
              left: box.left,
              right: box.right,
              top: box.top,
              bottom: box.bottom,
              transition: animate
                ? `left ${leftMs}ms ${EASE}, right ${rightMs}ms ${EASE}, top ${topMs}ms ${EASE}, bottom ${bottomMs}ms ${EASE}`
                : undefined,
            }
          : undefined
      }
    />
  );
}

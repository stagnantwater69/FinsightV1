import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../lib/api";

type Question = { label: string; ask: () => void };
type AnalysisReply = {
  insight: string | null;
  detail?: { finding: string; scenario?: string; check: string };
};
type Props = {
  businessProfileId: number;
  evidence: object | null;
  summary: string;
} & (
  | { section: "expense" | "recovery"; questions: Question[] }
  | { section: "spending"; children: ReactNode }
);

function QuestionRow({ questions }: { questions: Question[] }) {
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const row = track.current!;
    function measure() {
      const left = row.scrollLeft > 1;
      const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
      setEdges(old => old.left === left && old.right === right ? old : { left, right });
    }
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(row);
    if (row.firstElementChild) observer?.observe(row.firstElementChild);
    row.addEventListener("scroll", measure);
    return () => {
      row.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, []);
  const scroll = (dir: number) => {
    const row = track.current!;
    row.scrollBy({ left: dir * row.clientWidth * 0.8, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };
  const arrow = "grid min-h-tap w-8 shrink-0 place-items-center rounded-lg text-tone-brand hover:bg-paper-100 disabled:opacity-30";
  const overflow = edges.left || edges.right;
  return (
    <div className="mt-2 flex min-w-0 items-center gap-1">
      {overflow && <button type="button" className={arrow} aria-label="Previous questions" disabled={!edges.left} onClick={() => scroll(-1)}><ChevronLeft size={18} /></button>}
      <div ref={track} className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
        <div className="flex w-max gap-2 p-1">
          {questions.map(question => (
            <button key={question.label} type="button" aria-haspopup="dialog"
              title="Send to Ask FinSight" onClick={question.ask}
              className="min-h-tap shrink-0 whitespace-nowrap rounded-full border border-edge-brand px-3 text-[13px] font-bold text-tone-brand hover:bg-tint-brand focus-visible:ring-2 focus-visible:ring-focus">
              {question.label}
            </button>
          ))}
        </div>
      </div>
      {overflow && <button type="button" className={arrow} aria-label="More questions" disabled={!edges.right} onClick={() => scroll(1)}><ChevronRight size={18} /></button>}
    </div>
  );
}

export function DashboardAnalysis(props: Props) {
  const { businessProfileId, section, evidence } = props;
  const body = evidence && JSON.stringify({ businessProfileId, section, evidence });
  return <Analysis key={body ?? businessProfileId + props.summary} {...props} body={body} />;
}

function Analysis(props: Props & { body: string | null }) {
  const { businessProfileId, section, summary, body } = props;
  const [answer, setAnswer] = useState<AnalysisReply | null>(null);
  const detail = answer?.detail;
  const inline = section === "spending";
  useEffect(() => {
    if (!body) return;
    // Honor previous opt-outs before starting a metered check.
    try {
      if (localStorage.getItem("finsight:auto-analysis:" + businessProfileId) === "off") return;
    } catch { /* Storage may be unavailable. */ }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await api.post<AnalysisReply>("/ai/dashboard-analysis", JSON.parse(body), { signal: controller.signal });
        if (!controller.signal.aborted) setAnswer(data.insight ? data : null);
      } catch {
        if (!controller.signal.aborted) setAnswer(null);
      }
    }, inline ? 2500 : 1800);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [body, businessProfileId, inline]);

  return (
    <section aria-label="Fin’s analysis" className={inline ? "min-w-0" : "card min-w-0 rounded-2xl p-4 sm:px-5"}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <img width="28" height="28" src="/favicon-newmascot-v2-48.png" alt="" />
        <h3 className="text-sm font-bold text-tone-brand">{answer ? "Fin’s AI analysis" : "Fin’s summary"}</h3>
      </div>
      <div className="mt-1.5 text-sm leading-relaxed text-ink-800 [overflow-wrap:anywhere]">
        <span className="font-semibold">{summary}</span>
        <span aria-live="polite" aria-atomic="true">
          {detail ? (
            <>
              <span className="figure mt-1 block">{detail.finding}</span>
              {detail.scenario && <span className="figure block text-ink-700">{detail.scenario}</span>}
              <span className="mt-1 block font-semibold text-tone-brand">{detail.check}</span>
            </>
          ) : answer && " " + answer.insight}
        </span>
      </div>
      {props.section === "spending" ? props.children : <QuestionRow questions={props.questions} />}
    </section>
  );
}

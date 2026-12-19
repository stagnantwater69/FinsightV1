import { useEffect, useState } from "react";
import { api } from "./api";

type AnalysisReply = {
  insight: string | null;
  detail?: { finding: string; scenario?: string; check: string };
};

export function useDashboardExplanation(businessProfileId: number, body: string | null, delay = 1800) {
  const [reply, setReply] = useState<{ body: string; data: AnalysisReply } | null>(null);
  useEffect(() => {
    if (!body) return;
    try {
      if (localStorage.getItem("finsight:auto-analysis:" + businessProfileId) === "off") return;
    } catch { /* Storage may be unavailable. */ }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await api.post<AnalysisReply>("/ai/dashboard-analysis", JSON.parse(body), { signal: controller.signal });
        if (!controller.signal.aborted) setReply(data.insight ? { body, data } : null);
      } catch {
        if (!controller.signal.aborted) setReply(null);
      }
    }, delay);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [body, businessProfileId, delay]);
  return reply?.body === body ? reply.data : null;
}

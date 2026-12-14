import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { getSubscriptionSummary, SUBSCRIPTION_SCOPE } from "./subscription";
import type { SubscriptionSummary } from "./types";
import { useServerStateRefresh } from "./useServerStateRefresh";

type Plan = Pick<SubscriptionSummary, "plan" | "isSimulated" | "endsAt" | "billingMode" | "unlimited">;

export function useAccountPlan() {
  const { profile } = useAuth();
  const ownerId = profile?.role === "ADMIN" ? undefined : profile?.id;
  const { pathname } = useLocation();
  const [account, setAccount] = useState<{ ownerId: number; plan: Plan } | null>(null);
  const latest = useRef(0);

  const refresh = useCallback((signal: AbortSignal) => {
    if (ownerId === undefined) return;
    const request = ++latest.current;
    getSubscriptionSummary(signal).then(
      ({ plan, isSimulated, endsAt, billingMode, unlimited }) => {
        if (signal.aborted || request !== latest.current) return;
        setAccount({ ownerId, plan: { plan, isSimulated, endsAt, billingMode, unlimited } });
      },
      () => {
        if (!signal.aborted && request === latest.current) setAccount(null);
      },
    );
  }, [ownerId]);

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal);
    return () => controller.abort();
  }, [refresh, pathname]);
  useServerStateRefresh([SUBSCRIPTION_SCOPE], refresh);
  return account && account.ownerId === ownerId ? account.plan : null;
}

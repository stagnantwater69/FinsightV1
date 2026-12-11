import { api } from "./api";
import { queryServerState } from "./serverStateCache";
import type { SubscriptionSummary } from "./types";

export const SUBSCRIPTION_SCOPE = { resource: "/subscription", businessProfileId: null };

export function getSubscriptionSummary(signal?: AbortSignal): Promise<SubscriptionSummary> {
  return queryServerState(
    SUBSCRIPTION_SCOPE,
    (requestSignal) => api.get<SubscriptionSummary>("/subscription", { signal: requestSignal }).then(({ data }) => data),
    { signal, staleTimeMs: 0, cacheTimeMs: 0 },
  );
}

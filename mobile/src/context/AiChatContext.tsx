import { AiChatContext } from "./chatActions";
import { useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { api, selectChatBusiness } from "../lib/api";
import { createChatStore, type ChatState, type ChatStore, type ChatTransport } from "../lib/chatStore";
import { useBusinessProfiles } from "./BusinessProfileContext";
import type { ChatRegenerateResponse, ChatSendResponse, ChatVersionSwitchResponse, ConversationPage, ConversationDetail, ChatSendStatus } from "../lib/types";
import { chatSendPersistence } from "../lib/chatSendRecovery";

/**
 * The React wrapper around lib/chatStore.
 *
 * All of the reasoning lives in the store — this file only wires it to the
 * network, to the selected business, and to React's subscription model. Kept
 * deliberately thin: the store is the part that can be tested in this project,
 * because there is no render harness (docs/PROGRESS-REPORT.md) and lib/api
 * reaches react-native through the Supabase client, so nothing that imports it
 * can be loaded by the test runner at all.
 *
 * WHERE IT IS MOUNTED. App.tsx, inside BusinessProfileProvider and ABOVE the
 * tab navigator — so it outlives every screen. That placement is the whole
 * point: a provider mounted inside a screen would take the conversation down
 * with the screen, which is the bug this replaces.
 */

/** JSON over the shared api client. The only place conversation routes are named. */
const transport: ChatTransport = {
  listConversations: (businessProfileId, cursor) =>
    api.get<ConversationPage>("/ai/conversations", { businessProfileId, pageSize: 50, cursor }),
  getConversation: (id, businessProfileId, cursor) => api.get<ConversationDetail>(`/ai/conversations/${id}`, { businessProfileId, pageSize: 50, cursor }),
  createConversation: (input) => api.post<ChatSendResponse>("/ai/conversations", input),
  sendMessage: (conversationId, question, reductionOpportunity, focus, send) =>
    api.post<ChatSendResponse>(`/ai/conversations/${conversationId}/messages`, {
      question,
      reductionOpportunity,
      focus,
      ...send,
    }),
  getSendStatus: (key, businessProfileId) => api.get<ChatSendStatus>(`/ai/send-requests/${encodeURIComponent(key)}`, { businessProfileId }),
  regenerate: (conversationId, messageId, send) =>
    api.post<ChatRegenerateResponse>(`/ai/conversations/${conversationId}/messages/${messageId}/regenerate`, send),
  setActiveVersion: (conversationId, messageId, businessProfileId) =>
    api.patch<ChatVersionSwitchResponse>(`/ai/conversations/${conversationId}/messages/${messageId}/active`, { businessProfileId }),
  rateMessage: async (conversationId, messageId, feedback, businessProfileId) => {
    await api.put(`/ai/conversations/${conversationId}/messages/${messageId}/feedback`, { feedback, businessProfileId });
  },
  renameConversation: async (conversationId, title, businessProfileId) => {
    await api.patch(`/ai/conversations/${conversationId}`, { title, businessProfileId });
  },
  deleteConversation: async (conversationId, businessProfileId) => {
    await api.delete(`/ai/conversations/${conversationId}`, undefined, { query: { businessProfileId } });
  },
};

export function AiChatProvider({ children }: { children: ReactNode }) {
  const { selected, accountId } = useBusinessProfiles();
  // Created once for the life of the provider. A store rebuilt on any render
  // would be a conversation lost on any render.
  const storeRef = useRef<ChatStore | null>(null);
  if (!storeRef.current) storeRef.current = createChatStore(transport, accountId === undefined ? undefined : chatSendPersistence);
  const store = storeRef.current;

  /*
   * Keyed on the id rather than the object: BusinessProfileContext hands back
   * a new object identity on every refresh, and depending on that would clear
   * the open conversation each time one landed.
   */
  const businessProfileId = selected?.id ?? null;
  useLayoutEffect(() => {
    if (accountId != null) selectChatBusiness(businessProfileId);
    store.setBusinessProfile(businessProfileId, accountId);
    return () => {
      // The keyed business boundary can unmount while a native Alert still
      // holds one of this store's callbacks. Deactivate it before that stale
      // callback can issue a request for the business that just lost focus.
      store.setBusinessProfile(null);
      if (accountId != null) selectChatBusiness(null);
    };
  }, [store, businessProfileId, accountId]);

  return <AiChatContext.Provider value={store}>{children}</AiChatContext.Provider>;
}

/**
 * The live state plus the store's actions.
 *
 * `useSyncExternalStore` rather than putting the state in context state: the
 * store is the source of truth and React is only reading it, which is exactly
 * what this hook is for — and it keeps the tearing rules React's own, rather
 * than something this file invents.
 */
export function useAiChat(): ChatState & ChatStore {
  const store = useContext(AiChatContext);
  if (!store) throw new Error("useAiChat must be used inside <AiChatProvider>");
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  return useMemo(() => ({ ...state, ...store }), [state, store]);
}

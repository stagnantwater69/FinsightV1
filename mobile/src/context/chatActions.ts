import { createContext, useContext } from "react";
import type { ChatStore } from "../lib/chatStore";

export const AiChatContext = createContext<ChatStore | null>(null);

/** Open a chat without subscribing the record form to every keystroke. */
export function useChatActions() {
  return useContext(AiChatContext);
}

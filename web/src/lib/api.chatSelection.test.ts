import { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginServerStateSession, endServerStateSession } from "./serverStateCache";

vi.mock("./supabaseClient", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "fake" } } }) } },
}));

const { api, selectChatBusiness } = await import("./api");
const selection = "/ai/selection";
const list = "/ai/conversations";
const calls: InternalAxiosRequestConfig[] = [];
const success = (config: InternalAxiosRequestConfig) => ({ data: {}, status: 200, statusText: "OK", headers: {}, config });
const payload = (at: number) => JSON.parse(calls[at].data);

beforeEach(() => {
  beginServerStateSession(7);
  calls.length = 0;
  api.defaults.adapter = async (config) => {
    calls.push(config);
    return success(config);
  };
});
afterEach(endServerStateSession);

describe("chat selection", () => {
  it("waits for the active business and attaches one revision to reads, actions and sends only", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    api.defaults.adapter = async (config) => {
      calls.push(config);
      if (config.url === selection) await gate;
      return success(config);
    };
    selectChatBusiness(12);
    const pending = api.get(list, { params: { businessProfileId: 12, cursor: "next" } });
    await vi.waitFor(() => expect(calls.map(c => c.url)).toEqual([selection]));
    release();
    const { clientKey, revision } = payload(0);
    expect(clientKey).toMatch(/^[a-z0-9-]{36}$/);
    expect(revision).toBeGreaterThan(0);
    expect((await pending).config.params).toEqual({ businessProfileId: 12, cursor: "next", clientKey, revision });
    for (const url of [list + "/2/messages", "/ai/ask", "/ai/history", "/ai/starters", "/ai/send-requests/request-key"]) {
      expect((await api.post(url, { businessProfileId: 12 })).config.params).toEqual({ clientKey, revision });
    }
    expect((await api.post("/ai/suggest-category", { businessProfileId: 12 })).config.params).toBeUndefined();
    expect(calls.filter(c => c.url === selection)).toHaveLength(1);
  });

  it("blocks stale selection, foreign business and missing scopes even when switching back", async () => {
    selectChatBusiness(12);
    const request = await api.get(list, { params: { businessProfileId: 12 } });
    selectChatBusiness(13);
    await expect(api.get(list, { params: { businessProfileId: 12 } })).rejects.toThrow();
    await expect(api.get(list)).rejects.toThrow();
    selectChatBusiness(12);
    await expect(api.request(request.config)).rejects.toThrow();
    const next = await api.get(list, { params: { businessProfileId: 12 } });
    expect(next.config.params).toMatchObject({ revision: payload(0).revision + 2 });
    selectChatBusiness(null);
    await expect(api.request(next.config)).rejects.toThrow();
    await vi.waitFor(() => expect(payload(calls.length - 1).businessProfileId).toBeNull());
    expect(calls.filter(c => c.url === list)).toHaveLength(2);
  });

  it("retries failed activation with the same revision and recovers one expired selection", async () => {
    let offline = true;
    let expired = true;
    api.defaults.adapter = async (config) => {
      calls.push(config);
      if (config.url === selection && offline) throw new Error("offline");
      if (config.url === list && expired) {
        expired = false;
        throw new AxiosError("expired", "ERR_BAD_REQUEST", config, null, {
          ...success(config), status: 404, data: { code: "CHAT_SELECTION_INVALID" },
        });
      }
      return success(config);
    };
    selectChatBusiness(12);
    await expect(api.get(list, { params: { businessProfileId: 12 } })).rejects.toThrow("offline");
    offline = false;
    await api.get(list, { params: { businessProfileId: 12 } });
    expect(calls.map(c => c.url)).toEqual([selection, selection, list, selection, list]);
    expect(payload(0)).toEqual(payload(1));
    expect(payload(0)).toEqual(payload(3));
  });

  it("discards an answer that arrives after an account switch", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    api.defaults.adapter = async (config) => {
      calls.push(config);
      if (config.url === list) await gate;
      return success(config);
    };
    selectChatBusiness(12);
    const question = api.post(list, { businessProfileId: 12, question: "What were my sales?" });
    await vi.waitFor(() => expect(calls.length).toBe(2));
    endServerStateSession();
    beginServerStateSession(8);
    release();
    await expect(question).rejects.toThrow("Select a business");
  });
});

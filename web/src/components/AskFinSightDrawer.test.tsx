// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { AiChatProvider, useAiChat } from "../context/AiChatContext";
import { AskFinSightDrawer } from "./AskFinSightDrawer";
import { useAskFinSight } from "./AskFinSightButton";
import { ToastProvider } from "./Toast";
import type { ChatMessage, Conversation, InteractionModule, ReductionOpportunity } from "../lib/types";
import { stubReducedMotion } from "../test/reducedMotion";

/**
 * WHAT THIS FILE GUARDS.
 *
 * The drawer went back to being a drawer, but it must NOT go back to being the
 * drawer it originally was. The one that shipped first refetched on open and
 * threw its thread away on close, so pressing Escape or walking to another
 * screen cost an owner their line of enquiry. That is the invariant with the
 * most tests here:
 *
 *   1. INDEPENDENCE — opening and closing the drawer starts no conversation,
 *      resets none, and issues no request.
 *   2. SURVIVAL — a conversation and its messages outlive closing the drawer,
 *      navigating to a different page, and reopening it there. The state lives
 *      in AiChatContext, above the route.
 *   3. LAZY CREATION — "New chat" persists nothing; only the first send writes.
 *
 * It also carries the coverage the old AskFinSightDrawer.test.tsx and the
 * short-lived AiChat.test.tsx held between them: the grouped history list, the
 * rename/delete menu, the unavailable banner, and starter chips priming the box
 * without ever sending.
 */

// jsdom implements no scrolling, and the message list pins itself to the newest
// message on every render. Not a stub of anything under test.
Element.prototype.scrollTo = () => {};

const profile = { id: 7, name: "Sari-sari" };

vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: profile }),
}));

let confirmResult = true;
const confirmSpy = vi.fn(async () => confirmResult);
vi.mock("./ConfirmDialog", () => ({
  // The real ConfirmProvider drives a <dialog>, which jsdom does not implement.
  // What matters here is that deletion goes THROUGH the shared confirm rather
  // than round a native confirm() or no gate at all, so the spy asserts the
  // options it was handed.
  useConfirm: () => confirmSpy,
}));

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
const del = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
    patch: (...args: unknown[]) => patch(...args),
    delete: (...args: unknown[]) => del(...args),
  },
}));

const DAY = 24 * 60 * 60 * 1000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

function conversation(over: Partial<Conversation> = {}): Conversation {
  return {
    id: 1,
    title: "Why did rent go up?",
    originModule: "Dashboard",
    createdAt: iso(0),
    lastMessageAt: iso(0),
    ...over,
  };
}

function message(id: number, role: ChatMessage["role"], content: string): ChatMessage {
  return { id, role, content, createdAt: iso(0) };
}

const LIST = [
  conversation({ id: 1, title: "Why did rent go up?" }),
  // Yesterday, so the date grouping has two headings to prove rather than one.
  conversation({ id: 2, title: "Supplies last month", lastMessageAt: iso(DAY) }),
];

const DETAIL: Record<number, ChatMessage[]> = {
  1: [message(11, "user", "Why did rent go up?"), message(12, "assistant", "Rent rose by 8%.")],
  2: [message(21, "user", "Supplies last month?"), message(22, "assistant", "Supplies were 12,400.")],
};

beforeEach(() => {
  // These tests read settled answers; the word-by-word reveal has its own tests in AskFinSightVersions.test.tsx.
  stubReducedMotion(true);
  get.mockReset();
  post.mockReset();
  patch.mockReset();
  del.mockReset();
  confirmSpy.mockClear();
  confirmResult = true;

  get.mockImplementation(async (url: string) => {
    if (url === "/ai/conversations") return { data: LIST };
    const id = Number(url.split("/").pop());
    return { data: { ...conversation({ id }), messages: DETAIL[id] ?? [] } };
  });

  post.mockImplementation(async (url: string, body: { question: string }) => {
    const append = /\/ai\/conversations\/(\d+)\/messages$/.exec(url);
    const id = append ? Number(append[1]) : 99;
    return {
      data: {
        conversation: conversation({ id, title: LIST.find((item) => item.id === id)?.title ?? body.question }),
        userMessage: message(101, "user", body.question),
        assistantMessage: message(102, "assistant", "Here is what I found."),
        provider: "gemini",
        detectedAmount: null,
      },
    };
  });

  patch.mockResolvedValue({ data: {} });
  del.mockResolvedValue({ data: {} });
});

/**
 * Two real routes under one provider — the same shape AuthenticatedLayout
 * mounts. Navigation has to be real here: "the thread survived a route change"
 * is not something a single-page render can prove.
 */
const reductionOpportunity: ReductionOpportunity = {
  id: "opp-1",
  type: "CATEGORY_PRESSURE",
  categoryId: 3,
  categoryName: "Office Supplies",
  priority: "high",
  confidence: "strong",
  observation: "Office Supplies made up a large share of expenses this period.",
  rationale: "Office Supplies crossed the high-share threshold this period.",
  evidence: {
    currentAmount: 7654,
    previousAmount: 5000,
    changeAmount: 2654,
    changePercent: 53.1,
    expenseSharePercent: 22.5,
    recordCount: 4,
    unusualRecordCount: 0,
    possibleDuplicateCount: 0,
  },
  costBehavior: "unclassified",
  suggestedChecks: ["Review the records contributing most to this category."],
  relatedRecordIds: [101, 102],
  limitations: [],
};

function Page({ name, module }: { name: string; module: InteractionModule }) {
  const ask = useAskFinSight(module);
  const { openChat, askInNewChat } = useAiChat();
  return (
    <main>
      <h1>{name}</h1>
      <button type="button" onClick={() => askInNewChat("Recovery Target", "Which bills count?")}>Ask about bills</button>
      <button type="button" onClick={() => ask()}>
        Ask FinSight from {name}
      </button>
      <button type="button" onClick={() => ask("Why did Supplies rise 32%?")}>
        Explain this from {name}
      </button>
      <button
        type="button"
        onClick={() =>
          ask("Why was this reduction opportunity selected, and what should I check first?", reductionOpportunity)
        }
      >
        Ask about opportunity from {name}
      </button>
      <button type="button" onClick={() => openChat(module, undefined, undefined, undefined, { kind: "month", month: "2026-03" })}>
        Ask with March from {name}
      </button>
      <Link to={name === "Dashboard" ? "/records" : "/dashboard"}>Go elsewhere</Link>
    </main>
  );
}

function renderApp() {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <ToastProvider>
        <AiChatProvider>
          <Routes>
            <Route path="/dashboard" element={<Page name="Dashboard" module="Dashboard" />} />
            <Route path="/records" element={<Page name="Records" module="Expense Insights" />} />
          </Routes>
          <AskFinSightDrawer />
        </AiChatProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
}

/** The panel itself. It stays mounted when closed, so "closed" is `inert`. */
const drawer = () => screen.getByRole("dialog", { name: "Ask FinSight" });
const isOpen = () => !drawer().hasAttribute("inert");

const box = () => screen.getByLabelText("Ask about your numbers");
const historyToggle = () => screen.getByRole("button", { name: "Chat history" });

async function open(from = "Dashboard") {
  await userEvent.click(screen.getByRole("button", { name: `Ask FinSight from ${from}` }));
}

async function openHistory() {
  await userEvent.click(historyToggle());
}

describe("the drawer's open flag is not a conversation lifecycle", () => {
  it("sends a dashboard question once in a fresh conversation and continues there", async () => {
    renderApp();
    await open();
    await openHistory();
    await userEvent.click(await screen.findByText("Why did rent go up?"));
    await screen.findByText("Rent rose by 8%.");
    await userEvent.click(screen.getByRole("button", { name: "Close Ask FinSight" }));
    await userEvent.click(screen.getByRole("button", { name: "Ask about bills" }));
    expect(isOpen()).toBe(true);
    await waitFor(() => expect(within(drawer()).getByText("Here is what I found.")).toBeVisible());
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/ai/conversations", expect.objectContaining({
      originModule: "Recovery Target", pageModule: "Recovery Target", businessProfileId: 7, question: "Which bills count?",
    }));
    expect(box()).toHaveValue("");
    await userEvent.type(box(), "And rent?{Enter}");
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/ai/conversations/99/messages",
      expect.objectContaining({ question: "And rent?" })));
  });

  it("starts closed, parked out of the tab order rather than unmounted", () => {
    renderApp();
    expect(isOpen()).toBe(false);
    // Nothing is fetched for a panel nobody has opened.
    expect(get).not.toHaveBeenCalled();
  });

  it("casts no shadow while closed, so nothing bleeds onto the page's right edge", async () => {
    renderApp();
    const shadow = /(?<![\w:-])shadow(?:-\w+)?(?![\w-])/;
    expect(drawer().className).not.toMatch(shadow);
    await open();
    expect(drawer().className).toMatch(shadow);
    await userEvent.click(screen.getByRole("button", { name: "Close Ask FinSight" }));
    expect(drawer().className).not.toMatch(shadow);
  });

  it("opening and closing writes nothing and refetches nothing", async () => {
    renderApp();
    await open();
    expect(isOpen()).toBe(true);
    await waitFor(() => expect(get).toHaveBeenCalledWith("/ai/conversations", expect.anything()));

    await userEvent.click(screen.getByRole("button", { name: "Close Ask FinSight" }));
    expect(isOpen()).toBe(false);

    await open();
    expect(isOpen()).toBe(true);

    // One list fetch across two opens: the guard is on having fetched, not on
    // the drawer being shut.
    expect(get.mock.calls.filter((c) => c[0] === "/ai/conversations")).toHaveLength(1);
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps the conversation and its messages across close, navigate and reopen", async () => {
    renderApp();
    await open();
    await openHistory();
    await userEvent.click(await screen.findByRole("button", { name: "Why did rent go up?" }));
    await screen.findByText("Rent rose by 8%.");
    // Starters are re-read on open on purpose; the conversation is not.
    const chatFetches = () => get.mock.calls.filter(([url]) => url !== "/ai/starters").length;
    const fetches = chatFetches();

    await userEvent.click(screen.getByRole("button", { name: "Close Ask FinSight" }));
    // A different page entirely, with its own module.
    await userEvent.click(screen.getByRole("link", { name: "Go elsewhere" }));
    await screen.findByRole("heading", { name: "Records" });

    await open("Records");
    expect(isOpen()).toBe(true);
    // The SAME conversation, with the same messages and the same title — not a
    // fresh thread, and not a reload of the one that was already there.
    expect(screen.getByText("Rent rose by 8%.")).toBeInTheDocument();
    expect(within(drawer()).getByRole("heading", { name: "Why did rent go up?" })).toBeInTheDocument();
    expect(chatFetches()).toBe(fetches);
    expect(post).not.toHaveBeenCalled();
  });

  it("continues the same conversation after a route change instead of creating a second", async () => {
    renderApp();
    await open();
    await openHistory();
    await userEvent.click(await screen.findByRole("button", { name: "Why did rent go up?" }));
    await screen.findByText("Rent rose by 8%.");

    await userEvent.click(screen.getByRole("link", { name: "Go elsewhere" }));
    await screen.findByRole("heading", { name: "Records" });

    await userEvent.type(box(), "By how much?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await screen.findByText("Here is what I found.");
    expect(post).toHaveBeenCalledWith("/ai/conversations/1/messages", {
      pageModule: "Dashboard",
      businessProfileId: 7,
      idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,100}$/),
      question: "By how much?",
    });
  });
});

describe("lazy conversation creation", () => {
  it("writes nothing when a new chat is opened and abandoned", async () => {
    renderApp();
    await open();
    await openHistory();
    await screen.findByRole("button", { name: "Why did rent go up?" });
    await userEvent.click(historyToggle());

    await userEvent.click(screen.getByRole("button", { name: "New chat" }));

    // The whole point: an abandoned empty chat leaves no trace, so nothing was
    // posted and the history list grew no row.
    expect(post).not.toHaveBeenCalled();
    await openHistory();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("creates the conversation on the first send, and prepends it to the history", async () => {
    renderApp();
    await open();

    await userEvent.type(box(), "What can I cut?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await screen.findByText("Here is what I found.");
    expect(post).toHaveBeenCalledWith("/ai/conversations", {
      pageModule: "Dashboard",
      businessProfileId: 7,
      idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,100}$/),
      originModule: "Dashboard",
      question: "What can I cut?",
    });

    await openHistory();
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("What can I cut?");
  });

  it("sends the originModule of the screen the owner opened it from", async () => {
    renderApp();
    await userEvent.click(screen.getByRole("link", { name: "Go elsewhere" }));
    await screen.findByRole("heading", { name: "Records" });
    await open("Records");

    await userEvent.type(box(), "Why did my expenses increase?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/ai/conversations",
        expect.objectContaining({ originModule: "Expense Insights", businessProfileId: 7, idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,100}$/) }),
      ),
    );
  });
});

describe("the selected reduction opportunity handed over with a primed question", () => {
  it("posts the selected opportunity's structured fields alongside the first send that uses it", async () => {
    renderApp();
    await userEvent.click(screen.getByRole("button", { name: "Ask about opportunity from Dashboard" }));

    expect(box()).toHaveValue("Why was this reduction opportunity selected, and what should I check first?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await screen.findByText("Here is what I found.");
    expect(post).toHaveBeenCalledWith("/ai/conversations", {
      pageModule: "Dashboard",
      businessProfileId: 7,
      idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,100}$/),
      originModule: "Dashboard",
      question: "Why was this reduction opportunity selected, and what should I check first?",
      reductionOpportunity,
    });
  });

  it("does not resend the reduction opportunity on a second message in the same conversation", async () => {
    renderApp();
    await userEvent.click(screen.getByRole("button", { name: "Ask about opportunity from Dashboard" }));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Here is what I found.");
    post.mockClear();

    await userEvent.type(box(), "And what about last month?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(post).toHaveBeenCalled());
    const [, body] = post.mock.calls[0];
    expect(body).not.toHaveProperty("reductionOpportunity");
  });
});

describe("the history overlay", () => {
  it("is hidden until asked for, and reports that in aria-expanded", async () => {
    renderApp();
    await open();
    expect(historyToggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("heading", { name: "Chat history" })).not.toBeInTheDocument();

    await openHistory();
    expect(historyToggle()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("heading", { name: "Chat history" })).toBeInTheDocument();
  });

  it("groups the list by date", async () => {
    renderApp();
    await open();
    await openHistory();

    await screen.findByRole("button", { name: "Why did rent go up?" });
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(screen.getByText("Yesterday")).toBeInTheDocument();
  });

  it("loads the chosen conversation and gives the width back to the messages", async () => {
    renderApp();
    await open();
    await openHistory();
    await userEvent.click(await screen.findByRole("button", { name: "Supplies last month" }));

    expect(await screen.findByText("Supplies were 12,400.")).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("/ai/conversations/2", { params: { pageSize: 50, businessProfileId: 7 }, signal: expect.any(AbortSignal) });
    // The list stood down on its own once it had done its job.
    expect(historyToggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("heading", { name: "Chat history" })).not.toBeInTheDocument();
  });

  it("serves an already-read conversation from cache, so going back is instant and silent", async () => {
    renderApp();
    await open();
    await openHistory();
    await userEvent.click(await screen.findByRole("button", { name: "Why did rent go up?" }));
    await screen.findByText("Rent rose by 8%.");

    await openHistory();
    await userEvent.click(screen.getByRole("button", { name: "Supplies last month" }));
    await screen.findByText("Supplies were 12,400.");

    await openHistory();
    await userEvent.click(screen.getByRole("button", { name: "Why did rent go up?" }));
    expect(screen.getByText("Rent rose by 8%.")).toBeInTheDocument();

    // One fetch per conversation — the third choice added none.
    expect(get.mock.calls.filter((c) => String(c[0]).startsWith("/ai/conversations/"))).toHaveLength(2);
  });

  it("closes back to the conversation on Escape rather than closing the drawer", async () => {
    renderApp();
    await open();
    await openHistory();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("heading", { name: "Chat history" })).not.toBeInTheDocument();
    expect(isOpen()).toBe(true);

    await userEvent.keyboard("{Escape}");
    expect(isOpen()).toBe(false);
  });
});

describe("renaming and deleting", () => {
  async function openMenuFor(title: string) {
    renderApp();
    await open();
    await openHistory();
    const row = await screen.findByRole("button", { name: title });
    await userEvent.click(within(row.closest("li")!).getByRole("button", { name: new RegExp(`More options for`) }));
  }

  it("renames a conversation in place and updates the list", async () => {
    await openMenuFor("Why did rent go up?");
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename" }));

    const input = screen.getByLabelText("Rename conversation");
    await userEvent.clear(input);
    await userEvent.type(input, "Rent{Enter}");

    expect(patch).toHaveBeenCalledWith("/ai/conversations/1", { title: "Rent", businessProfileId: 7 });
    expect(await screen.findByRole("button", { name: "Rent" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Why did rent go up?" })).not.toBeInTheDocument();
  });

  it("keeps the old title when the box is emptied rather than blanking the row", async () => {
    await openMenuFor("Why did rent go up?");
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    await userEvent.clear(screen.getByLabelText("Rename conversation"));
    await userEvent.type(screen.getByLabelText("Rename conversation"), "{Enter}");

    expect(patch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Why did rent go up?" })).toBeInTheDocument();
  });

  it("confirms before deleting, then drops the row and says so", async () => {
    await openMenuFor("Why did rent go up?");
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    // The shared ConfirmDialog, with the verb restated — never a native
    // confirm(), and never an unguarded delete.
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: "Delete conversation", tone: "danger" }),
    );
    await waitFor(() => expect(del).toHaveBeenCalledWith("/ai/conversations/1", { params: { businessProfileId: 7 } }));
    expect(screen.queryByRole("button", { name: "Why did rent go up?" })).not.toBeInTheDocument();
    expect(await screen.findByText("Conversation deleted")).toBeInTheDocument();
  });

  it("deletes nothing when the confirmation is declined", async () => {
    confirmResult = false;
    await openMenuFor("Why did rent go up?");
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(del).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Why did rent go up?" })).toBeInTheDocument();
  });
});

describe("what the drawer has always had to say", () => {
  it("shows Fin large on the welcome and small beside each reply", async () => {
    renderApp();
    await open();
    // The panel portals to <body>, so the render container is not where its
    // markup lands. One badge in the header, one large one on the welcome.
    const welcomeBadges = () => drawer().querySelectorAll('img[src="/mascot/fin-avatar.webp"]');
    expect(welcomeBadges()).toHaveLength(2);
    expect(within(drawer()).getByRole("heading", { name: "Make sense of your numbers." })).toBeInTheDocument();

    await openHistory();
    await userEvent.click(await screen.findByRole("button", { name: "Why did rent go up?" }));
    await screen.findByText("Rent rose by 8%.");

    // Header plus one per reply: the welcome portrait has gone, so Fin is
    // never on screen twice saying the same thing.
    expect(welcomeBadges()).toHaveLength(2);
    expect(within(drawer()).queryByRole("heading", { name: "Make sense of your numbers." })).not.toBeInTheDocument();
  });

  it("shows the greeting of the module it was opened from", async () => {
    renderApp();
    await userEvent.click(screen.getByRole("link", { name: "Go elsewhere" }));
    await screen.findByRole("heading", { name: "Records" });
    await open("Records");

    expect(screen.getByText(/I can help you understand your expense behaviour/i)).toBeInTheDocument();
  });

  it("asks a starter question as soon as its card is tapped", async () => {
    renderApp();
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "What needs my attention?" }));

    await screen.findByText("Here is what I found.");
    expect(post).toHaveBeenCalledWith("/ai/conversations", expect.objectContaining({ question: "What needs my attention?" }));
  });

  it("swaps in the starters picked from the owner's data for the screen it was opened from", async () => {
    const fallback = get.getMockImplementation()!;
    get.mockImplementation(async (url: string, config?: unknown) =>
      url === "/ai/starters" ? { data: { starters: [{ id: "records-review", text: "Which records need checking first?" }] } } : fallback(url, config));
    renderApp();
    await open();

    const picked = await screen.findByRole("button", { name: "Which records need checking first?" });
    expect(get).toHaveBeenCalledWith("/ai/starters", expect.objectContaining({ params: { businessProfileId: 7, module: "Dashboard" } }));
    expect(screen.queryByRole("button", { name: "Summarise this month for me" })).not.toBeInTheDocument();
    await userEvent.click(picked);
    await screen.findByText("Here is what I found.");
  });

  it("shows placeholders, settles on the fixed set at the deadline, and ignores a late answer", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const fallback = get.getMockImplementation()!;
    get.mockImplementation((url: string, config?: unknown) =>
      url === "/ai/starters" ? new Promise((resolve) => { answer = resolve; }) : fallback(url, config));
    renderApp();
    await open();

    expect(screen.queryByRole("button", { name: "What needs my attention?" })).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "What needs my attention?" }, { timeout: 2000 })).toBeInTheDocument();
    answer({ data: { starters: [{ id: "records-review", text: "Which records need checking first?" }] } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("button", { name: "Which records need checking first?" })).not.toBeInTheDocument();
  });

  it("says which period a typed question covers, and sends the page's period with the first message only", async () => {
    renderApp();
    await userEvent.click(screen.getByRole("button", { name: "Ask with March from Dashboard" }));
    expect(screen.getByText("Questions cover March 2026 unless you name another period.")).toBeInTheDocument();

    await userEvent.type(box(), "Which category is highest?{Enter}");
    await screen.findByText("Here is what I found.");
    expect(post).toHaveBeenLastCalledWith("/ai/conversations", expect.objectContaining({
      question: "Which category is highest?",
      pagePeriod: { period: "month", month: "2026-03" },
    }));
    // The thread now holds its own period; the note is for new chats only.
    expect(screen.queryByText(/Questions cover March 2026/)).not.toBeInTheDocument();

    await userEvent.type(box(), "And the lowest?{Enter}");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1]![1]).not.toHaveProperty("pagePeriod");
  });

  it("edits the newest question in its bubble and sends the change", async () => {
    renderApp();
    await open();
    await userEvent.type(box(), "What can I cut?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Here is what I found.");
    post.mockClear();

    await userEvent.click(screen.getByRole("button", { name: "Edit this question" }));
    const editor = screen.getByRole("textbox", { name: "Edit your question" });
    expect(editor).toHaveValue("What can I cut?");
    expect(editor).toHaveFocus();
    expect(box()).toHaveValue("");

    await userEvent.clear(editor);
    await userEvent.type(editor, "What can I cut this week?");
    await userEvent.click(screen.getByRole("button", { name: "Send edited question" }));

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(post.mock.calls[0])).toContain("What can I cut this week?");
    expect(screen.queryByRole("textbox", { name: "Edit your question" })).not.toBeInTheDocument();
  });

  it("leaves the question alone when the edit is cancelled", async () => {
    renderApp();
    await open();
    await userEvent.type(box(), "What can I cut?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Here is what I found.");
    post.mockClear();

    await userEvent.click(screen.getByRole("button", { name: "Edit this question" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("textbox", { name: "Edit your question" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit this question" })).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it("primes the box from the question the card handed over, and sends nothing", async () => {
    renderApp();
    await userEvent.click(screen.getByRole("button", { name: "Explain this from Dashboard" }));

    expect(isOpen()).toBe(true);
    expect(box()).toHaveValue("Why did Supplies rise 32%?");
    expect(post).not.toHaveBeenCalled();
  });

  it("shows one service notice with a retry and no rating controls when both providers are down", async () => {
    post.mockResolvedValueOnce({
      data: {
        conversation: conversation({ id: 99, title: "Anything" }),
        userMessage: message(101, "user", "Anything"),
        assistantMessage: {
          ...message(102, "assistant", "I can't answer right now."),
          metadata: { actions: [], references: [], pages: [], followUps: [], period: null, amountCheck: "passed" },
        },
        provider: "unavailable",
        detectedAmount: null,
      },
    });

    renderApp();
    await open();
    await userEvent.type(box(), "Anything");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("I can't answer right now.")).toHaveAttribute("role", "status");
    expect(screen.queryByText(/unreachable right now|placeholder rather/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /copy answer/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try another answer" })).toBeEnabled();
  });

  it("discloses the amount the server read out of a plainly-worded question", async () => {
    post.mockResolvedValueOnce({
      data: {
        conversation: conversation({ id: 99, title: "Fridge" }),
        userMessage: message(101, "user", "What if I spend 11,000 on a fridge?"),
        assistantMessage: message(102, "assistant", "That is 22% of your funds."),
        provider: "gemini",
        detectedAmount: 11000,
      },
    });

    renderApp();
    await open();
    await userEvent.type(box(), "What if I spend 11,000 on a fridge?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText(/read/i)).toHaveTextContent("₱11,000.00");
  });
});

describe("the composer holds a question longer than one line", () => {
  function answer() {
    post.mockResolvedValueOnce({
      data: {
        conversation: conversation({ id: 99, title: "Long one" }),
        userMessage: message(101, "user", "Line one\nLine two"),
        assistantMessage: message(102, "assistant", "Here is what I found."),
        provider: "gemini",
        detectedAmount: null,
      },
    });
  }

  it("keeps a line break instead of sending on Shift+Enter", async () => {
    renderApp();
    await open();
    await userEvent.type(box(), "Line one{Shift>}{Enter}{/Shift}Line two");

    expect(box()).toHaveValue("Line one\nLine two");
    expect(post).not.toHaveBeenCalled();
  });

  it("sends the whole question, line breaks and all, on Enter", async () => {
    answer();
    renderApp();
    await open();
    await userEvent.type(box(), "Line one{Shift>}{Enter}{/Shift}Line two{Enter}");

    await screen.findByText("Here is what I found.");
    expect(post).toHaveBeenCalledWith("/ai/conversations", {
      pageModule: "Dashboard",
      businessProfileId: 7,
      idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,100}$/),
      question: "Line one\nLine two",
      originModule: "Dashboard",
    });
  });
});

describe("the send button's two states", () => {
  /*
   * The button now sits INSIDE the composer box and carries its own off/on
   * colour, so its disabled state is the visible affordance rather than a
   * detail only a hover would reveal. The colour itself is a class and not
   * worth pinning; that it is genuinely off with nothing to send is.
   */
  it("is off with an empty box and on once something is typed", async () => {
    renderApp();
    await open();
    const send = () => screen.getByRole("button", { name: "Send" });

    expect(send()).toBeDisabled();

    await userEvent.type(box(), "Why did rent go up?");
    expect(send()).toBeEnabled();
  });

  it("stays off for a question that is only whitespace", async () => {
    renderApp();
    await open();

    await userEvent.type(box(), "   ");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
  });
});

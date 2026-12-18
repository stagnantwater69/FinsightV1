// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders } from "axios";
import { MemoryRouter } from "react-router-dom";
import { AiChatProvider } from "../../context/AiChatContext";
import { AskFinSightDrawer } from "../AskFinSightDrawer";
import { useAskFinSight } from "../AskFinSightButton";
import { ToastProvider } from "../Toast";
import type { ChatAnswerMetadata, ChatMessage, ChatMessageVersion } from "../../lib/types";
import { stubReducedMotion } from "../../test/reducedMotion";

/**
 * Answer versions in the drawer: "Try another answer" rewrites the latest
 * answer in place, ‹ n / N › moves between the stored answers and saves the
 * one on screen, and a newly arrived answer reveals word by word without
 * ever hiding text from a screen reader. Assertions are on settled states.
 */

Element.prototype.scrollTo = () => {};

vi.mock("../../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: { id: 7, name: "Kusina" } }),
}));
vi.mock("../ConfirmDialog", () => ({ useConfirm: () => async () => true }));

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
const put = vi.fn();
vi.mock("../../lib/api", () => ({
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
    patch: (...args: unknown[]) => patch(...args),
    put: (...args: unknown[]) => put(...args),
    delete: vi.fn(),
  },
}));

const QUESTION = "How did sales go?";
const CONVERSATION = { id: 9, title: "Sales check", originModule: "Dashboard" as const, createdAt: "", lastMessageAt: "" };
const meta = (period: string): ChatAnswerMetadata => ({ references: [], pages: [], actions: [], followUps: [], period, amountCheck: "passed" });

function version(id: number, content: string, extra: Partial<ChatMessageVersion> = {}): ChatMessageVersion {
  return { id, content, createdAt: "2026-12-01T00:00:00Z", metadata: meta(`period ${id}`), feedback: null, ...extra };
}

/** The thread's latest answer showing `activeId` among `versions`. */
function answer(versions: ChatMessageVersion[], activeId: number): ChatMessage {
  const index = versions.findIndex((v) => v.id === activeId);
  const shown = versions[index]!;
  return {
    ...shown,
    role: "assistant",
    replyToId: 40,
    versionIndex: index + 1,
    versionCount: versions.length,
    ...(versions.length > 1 ? { versions } : {}),
  };
}

const USER: ChatMessage = { id: 40, role: "user", content: QUESTION, createdAt: "2026-12-01T00:00:00Z", metadata: null, feedback: null, replyToId: null, versionIndex: 1, versionCount: 1 };
const THREE = [version(41, "Answer one", { feedback: "up" }), version(45, "Answer two"), version(46, "Answer three")];

function Opener() {
  const ask = useAskFinSight("Dashboard");
  return <button type="button" onClick={() => ask()}>Open chat</button>;
}

function renderApp() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <AiChatProvider>
          <Opener />
          <AskFinSightDrawer />
        </AiChatProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
}

function serveThread(latest: ChatMessage) {
  get.mockImplementation(async (url: string) => url === "/ai/conversations"
    ? { data: [CONVERSATION] }
    : { data: { ...CONVERSATION, messages: [USER, latest], nextCursor: null } });
}

async function openThread(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open chat" }));
  await user.click(screen.getByRole("button", { name: "Chat history" }));
  await user.click(await screen.findByRole("button", { name: "Sales check" }));
}

function rejected(status: number, data: Record<string, unknown>) {
  return new AxiosError("Rejected", "ERR_BAD_REQUEST", undefined, undefined, { status, statusText: "Rejected", headers: new AxiosHeaders(), data, config: { headers: new AxiosHeaders() } });
}

const userBubbles = () => screen.queryAllByText(QUESTION, { selector: "p" });
const dialog = () => screen.getByRole("dialog", { name: "Ask FinSight" });

beforeEach(() => {
  stubReducedMotion(true);
  get.mockReset();
  post.mockReset();
  patch.mockReset();
  put.mockReset();
  patch.mockResolvedValue({ data: {} });
  put.mockResolvedValue({ data: {} });
  serveThread(answer([version(45, "Answer two")], 45));
});

describe("Try another answer", () => {
  it("rewrites the latest answer in place, with no second question in the thread", async () => {
    const user = userEvent.setup();
    renderApp();
    await openThread(user);
    await within(dialog()).findByText("Answer two");
    let finish!: (value: unknown) => void;
    post.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));

    await user.click(screen.getByRole("button", { name: "Try another answer" }));
    expect(post).toHaveBeenCalledWith("/ai/conversations/9/messages/45/regenerate", { idempotencyKey: expect.any(String), businessProfileId: 7 });
    expect(await screen.findByText("Fin is writing another answer.")).toBeInTheDocument();
    expect(screen.queryByText("Answer two")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();

    const versions = [version(45, "Answer two"), version(47, "A fresh take")];
    finish({ data: { kind: "regenerate", conversation: CONVERSATION, replyToId: 40, assistantMessage: answer(versions, 47), provider: "gemini", detectedAmount: null } });

    // The switcher shows only once the new answer has settled; before that the
    // answer text sits in the reveal wrapper, which settling replaces.
    expect(await screen.findByText("Answer 2 of 2")).toBeInTheDocument();
    expect(within(dialog()).getByText("A fresh take")).toBeInTheDocument();
    expect(userBubbles()).toHaveLength(1);
    expect(screen.queryByText("Answer two")).not.toBeInTheDocument();
  });

  it("says the cap calmly when the server refuses a sixth answer", async () => {
    const user = userEvent.setup();
    renderApp();
    await openThread(user);
    post.mockRejectedValueOnce(rejected(409, { error: "Up to 5 answers per question.", code: "CHAT_VERSION_LIMIT" }));
    await user.click(await screen.findByRole("button", { name: "Try another answer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Up to 5 answers per question.");
    expect(within(dialog()).getByText("Answer two")).toBeInTheDocument();
  });

  it("is hidden at the cap, with a caption saying why", async () => {
    serveThread(answer([1, 2, 3, 4, 5].map((n) => version(60 + n, `Take ${n}`)), 65));
    const user = userEvent.setup();
    renderApp();
    await openThread(user);
    expect(await screen.findByText("Up to 5 answers per question")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try another answer" })).not.toBeInTheDocument();
  });
});

describe("the ‹ n / N › switcher", () => {
  it("is absent for a single answer", async () => {
    const user = userEvent.setup();
    renderApp();
    await openThread(user);
    await within(dialog()).findByText("Answer two");
    expect(screen.queryByRole("button", { name: "Previous answer" })).not.toBeInTheDocument();
  });

  it("moves between versions, stops at the ends, and saves the one on screen", async () => {
    serveThread(answer(THREE, 45));
    const user = userEvent.setup();
    renderApp();
    await openThread(user);
    expect(await screen.findByText("Answer 2 of 3")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next answer" }));
    expect(within(dialog()).getByText("Answer three")).toBeInTheDocument();
    expect(screen.getByText("Answer 3 of 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next answer" })).toBeDisabled();
    await waitFor(() => expect(patch).toHaveBeenLastCalledWith("/ai/conversations/9/messages/46/active", { businessProfileId: 7 }));

    await user.click(screen.getByRole("button", { name: "Previous answer" }));
    await user.click(screen.getByRole("button", { name: "Previous answer" }));
    expect(within(dialog()).getByText("Answer one")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous answer" })).toBeDisabled();
    await waitFor(() => expect(patch).toHaveBeenLastCalledWith("/ai/conversations/9/messages/41/active", { businessProfileId: 7 }));
  });

  it("goes back to the saved answer, with a short note, when saving the switch fails", async () => {
    serveThread(answer(THREE, 45));
    patch.mockRejectedValueOnce(new Error("Network down"));
    const user = userEvent.setup();
    renderApp();
    await openThread(user);
    await user.click(await screen.findByRole("button", { name: "Next answer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't switch answers.");
    expect(within(dialog()).getByText("Answer two")).toBeInTheDocument();
    expect(screen.getByText("Answer 2 of 3")).toBeInTheDocument();
  });

  it("carries thumbs and the answer's own details with the version on screen", async () => {
    serveThread(answer(THREE, 45));
    const user = userEvent.setup();
    renderApp();
    await openThread(user);
    expect(await screen.findByRole("button", { name: "Helpful" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Based on your records for period 45.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Previous answer" }));
    expect(screen.getByRole("button", { name: "Helpful" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Based on your records for period 41.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Not helpful" }));
    expect(put).toHaveBeenCalledWith("/ai/conversations/9/messages/41/feedback", { feedback: "down", businessProfileId: 7 });

    // The rating stays with its version after moving away and back.
    await user.click(screen.getByRole("button", { name: "Next answer" }));
    expect(screen.getByRole("button", { name: "Not helpful" })).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "Previous answer" }));
    expect(screen.getByRole("button", { name: "Not helpful" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("a new answer's reveal", () => {
  // Looks good (80+ words) that the reveal takes its full 1.5s, so the mid-reveal checks are not racing it.
  const LONG = `Sales rose **twelve percent** this week.\n- Weekday lunch did most of it\n- Weekends were flat\n\n${"Steady ".repeat(80).trim()} end.`;
  const isBold = (_: string, el: Element | null) => el?.tagName === "STRONG" && el.textContent === "twelve percent";
  function answerSend() {
    post.mockResolvedValueOnce({
      data: {
        conversation: CONVERSATION,
        userMessage: { ...USER, id: 101 },
        assistantMessage: { ...answer([version(102, LONG)], 102), replyToId: 101 },
        provider: "gemini",
        detectedAmount: null,
      },
    });
  }

  it("finishes at once when clicked, then shows the answer's extras", async () => {
    stubReducedMotion(false);
    get.mockResolvedValue({ data: [] });
    answerSend();
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Open chat" }));
    await user.type(screen.getByLabelText("Ask about your numbers"), `${QUESTION}{Enter}`);

    const bold = await within(dialog()).findByText(isBold);
    // Screen readers get the whole answer once, while the visible words are still arriving.
    expect(screen.getByText(`Fin answered: ${LONG.replace(/\s+/g, " ")}`)).toBeInTheDocument();
    expect(dialog().querySelector(".opacity-0")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Copy answer" })).not.toBeInTheDocument();

    await user.click(bold);
    expect(await screen.findByRole("button", { name: "Copy answer" })).toBeInTheDocument();
    const settled = within(dialog()).getByText("twelve percent", { selector: "strong" });
    expect(settled.closest("div")?.textContent).toContain("Sales rose twelve percent this week.Weekday lunch did most of itWeekends were flat");
    expect(settled.closest("div")?.textContent).toContain("Steady end.");
    expect(dialog().querySelector(".opacity-0")).toBeNull();
  });

  it("shows the whole answer immediately under reduced motion", async () => {
    get.mockResolvedValue({ data: [] });
    answerSend();
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Open chat" }));
    await user.type(screen.getByLabelText("Ask about your numbers"), `${QUESTION}{Enter}`);
    expect(await screen.findByRole("button", { name: "Copy answer" })).toBeInTheDocument();
    expect(dialog().querySelector(".opacity-0")).toBeNull();
    expect(within(dialog()).getByText("twelve percent", { selector: "strong" })).toBeInTheDocument();
  });

  it("does not replay on a conversation that is reopened", async () => {
    stubReducedMotion(false);
    const user = userEvent.setup();
    renderApp();
    await openThread(user);
    expect(await screen.findByRole("button", { name: "Copy answer" })).toBeInTheDocument();
    expect(dialog().querySelector(".opacity-0")).toBeNull();
  });
});

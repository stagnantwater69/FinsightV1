import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AI Chat conversations, end to end over HTTP.
 *
 * The P0 case here is ownership isolation on all six routes: another owner's
 * conversation id must come back as a 404 with no body, never a 403 — a 403
 * would confirm the row exists, which is exactly the probe the project's
 * first non-negotiable forbids.
 *
 * The model itself is mocked. Nothing in this suite should reach Gemini or
 * OpenRouter (there are no API keys in .env.test), and mocking it also lets
 * the tests assert on WHICH prior turns were replayed into the prompt.
 */

const { authUserId, askSpy } = vi.hoisted(() => ({
  authUserId: { value: "" },
  askSpy: vi.fn(),
}));

vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  return {
    ...actual,
    supabaseAdmin: {
      auth: {
        getUser: async (token: string) =>
          token === "valid-token"
            ? { data: { user: { id: authUserId.value } }, error: null }
            : { data: { user: null }, error: new Error("bad token") },
      },
    },
  };
});

vi.mock("../../src/services/ai.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/ai.service")>();
  return { ...actual, askFinSight: askSpy };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { addMonths } from "../../src/services/budget.service";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { businessDayString, disconnectDb, makeOwnerWithProfile, makeProfile, resetDb } from "../setup/testDb";

const AUTH = ["Authorization", "Bearer valid-token"] as const;
const BASE = "/api/v1/ai/conversations";
const SELECT = "/api/v1/ai/selection";

let alice: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
let mallory: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

/** Authenticates the next requests as this owner. */
function actAs(owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>) {
  authUserId.value = owner.user.authId;
}

async function startConversation(question = "Why were my expenses higher this month?") {
  const response = await request(app)
    .post(BASE)
    .set(...AUTH)
    .send({ businessProfileId: alice.profile.id, originModule: "Dashboard", question });
  expect(response.status).toBe(201);
  return response.body;
}

beforeEach(async () => {
  await resetDb();
  // The send routes share /ask's burst limiter, and ids restart with the
  // database — without this, buckets from earlier tests would 429 later ones.
  resetRateLimits();
  askSpy.mockReset();
  askSpy.mockResolvedValue({ answer: "Your Inventory spending rose.", provider: "gemini" });
  alice = await makeOwnerWithProfile({ name: "Alice's Store" }, ["Inventory"]);
  mallory = await makeOwnerWithProfile({ name: "Mallory's Store" }, ["Inventory"]);
  actAs(alice);
});

afterAll(disconnectDb);

describe("inline dashboard analysis", () => {
  async function expenseInput() {
    const businessProfileId = alice.profile.id;
    await prisma.expenseRecord.create({
      data: { businessProfileId, categoryId: alice.categories.Inventory!, amount: 600, reviewStatus: "Reviewed",
        date: new Date(businessDayString(alice.profile.timezone)), source: "MANUAL_ENTRY", description: "Private note" },
    });
    const { body } = await request(app).get("/api/v1/insights/expense-behavior").set(...AUTH)
      .query({ businessProfileId, period: "week" }).expect(200);
    return { section: "expense", businessProfileId, evidence: {
      selection: { kind: "week" }, period: body.period, totals: body.totals, categories: body.categoryTrends,
    } };
  }
  const analyze = (body: object) => request(app).post("/api/v1/ai/dashboard-analysis").set(...AUTH).send(body);

  it("forecasts from reviewed expenses without confirming a month or replacing the funds calculation", async () => {
    const businessProfileId = alice.profile.id;
    const path = `/api/v1/business-profiles/${businessProfileId}/financial-position`;
    const position = () => request(app).get(path).query({ forecast: "1" }).set(...AUTH);
    const today = businessDayString(alice.profile.timezone);
    const month = today.slice(0, 7);
    const row = { businessProfileId, source: "MANUAL_ENTRY" as const, categoryId: alice.categories.Inventory!,
      amount: 100, reviewStatus: "Reviewed", description: "Private order" };
    await prisma.expenseRecord.create({ data: { ...row, date: new Date(today) } });
    const sparse = (await position().expect(200)).body;
    expect(sparse.forecast).toMatchObject({ recorded: 100, amount: null });
    await prisma.expenseRecord.createMany({ data: [-3, -2, -1].flatMap(offset =>
      ["01","09","17","26"].map(day => ({ ...row, date: new Date(addMonths(month, offset) + "-" + day) }))) });
    if (today.slice(-2) !== "01") {
      await prisma.expenseRecord.create({ data: { ...row, date: new Date(month + "-01") } });
    }
    const ordinary = (await request(app).get(path).set(...AUTH).expect(200)).body;
    const { forecast, ...unchanged } = (await position().expect(200)).body;
    expect(unchanged).toEqual(ordinary);
    expect(forecast.months).toBe(3);
    expect(forecast.amount).toBeGreaterThanOrEqual(forecast.recorded);
    const input = { businessProfileId, section: "forecast", evidence: { version: forecast.version } };
    if (forecast.status === "ready") {
      askSpy.mockResolvedValueOnce({ answer: "expense|Check whether the last stock purchase covers the rest of this month.", provider: "gemini" });
      const response = await analyze(input).expect(200);
      expect(response.body.detail.check).toContain("stock purchase");
      expect(response.body.detail.scenario).toContain(today.slice(-2) === "01" ? "₱100.00" : "₱200.00");
      expect(JSON.stringify(askSpy.mock.calls)).not.toContain("Private order");
      expect((await analyze(input).expect(200)).body.cached).toBe(true);
    }
    await prisma.expenseRecord.create({ data: { ...row, reviewStatus: "Needs Review", date: new Date(today) } });
    expect((await position().expect(200)).body.forecast).toMatchObject({ status: "review", amount: null });
    await analyze(input).expect(409);
    actAs(mallory);
    await position().expect(404);
  });

  it("compares last month's share at this month's bills without changing the target", async () => {
    const owner = await makeOwnerWithProfile({}, ["Inventory", "Rent"]);
    actAs(owner);
    await prisma.expenseCategory.update({ where: { id: owner.categories.Rent! }, data: { costBehavior: "FIXED" } });
    const businessProfileId = owner.profile.id;
    const month = businessDayString(owner.profile.timezone).slice(0, 7);
    for (const [key, variable, fixed] of [[month, 20000, 25000], [addMonths(month, -1), 24000, 22000]] as const) {
      const common = { businessProfileId, date: new Date(key + "-01"), source: "MANUAL_ENTRY" as const, reviewStatus: "Reviewed" };
      await prisma.salesReferenceRecord.create({ data: { ...common, description: "Sales", amount: 40000 } });
      await prisma.expenseRecord.createMany({ data: [
        { ...common, description: "Rent", categoryId: owner.categories.Rent!, amount: fixed },
        { ...common, description: "Stock", categoryId: owner.categories.Inventory!, amount: variable },
      ] });
    }
    const targetPage = () => request(app).get("/api/v1/insights/recovery-target").set(...AUTH).query({ businessProfileId, months: 6 });
    const result = (await targetPage().expect(200)).body;
    expect(result).toMatchObject({ status: "below_target", sales: 40000, costs: { fixed: 25000, variable: 20000 }, target: 50000 });
    const { asOf, status, target, sales, remaining, marginPercent } = result;
    const input = { section: "recovery", businessProfileId, evidence: { asOf, status, target, sales, remaining, marginPercent } };
    askSpy.mockResolvedValueOnce({ answer: "margin|Check whether the supplies cover several months.", provider: "gemini" });
    const { detail } = (await analyze(input).expect(200)).body;
    expect(detail.finding).toContain("₱40.00 last month");
    expect(detail.scenario).toContain("₱62,500.00");
    expect((await targetPage().expect(200)).body).toMatchObject({ target: 50000, remaining: 10000 });
    expect(askSpy).toHaveBeenCalledTimes(1);
  });

  it("explains an increase from more entries even when the average entry fell", async () => {
    const businessProfileId = alice.profile.id;
    const categoryId = alice.categories.Inventory!;
    const rows = [["02-04", 500], ["02-12", 500], ["03-04", 400], ["03-08", 400], ["03-12", 400]] as const;
    await prisma.expenseRecord.createMany({ data: rows.map(([day, amount]) => ({
      businessProfileId, categoryId, amount, date: new Date("2025-" + day), description: "Private note",
      reviewStatus: "Reviewed", source: "MANUAL_ENTRY" as const,
    })) });
    const { body } = await request(app).get("/api/v1/insights/expense-behavior").set(...AUTH)
      .query({ businessProfileId, period: "month", month: "2025-03" }).expect(200);
    const input = { section: "expense", businessProfileId, evidence: {
      selection: { kind: "month", month: "2025-03" }, period: body.period, totals: body.totals, categories: body.categoryTrends,
    } };
    const check = "Check whether the extra entry was a separate delivery.";
    askSpy.mockResolvedValue({ answer: "pattern" + categoryId + "|" + check, provider: "gemini" });
    const result = (await analyze(input).expect(200)).body;
    expect(result.detail.finding).toContain("2 to 3");
    expect(result.detail.finding).toContain("₱500.00 to ₱400.00");
    expect(result.detail.check).toBe(check);
    expect(result.detail.scenario).toContain("₱1,500.00");
    expect((await analyze(input).expect(200)).body.detail).toEqual(result.detail);
    expect(askSpy).toHaveBeenCalledTimes(1);
    expect(askSpy.mock.calls[0]![0].context).not.toContain("Private note");
  });

  it("keeps the spending quote for a follow-up comparison in the same chat", async () => {
    const businessProfileId = alice.profile.id;
    const pageModule = "Spending Impact";
    const first = await request(app).post(BASE).set(...AUTH).send({
      businessProfileId, originModule: pageModule, pageModule,
      question: "Compare 6 and 12 months for ₱12,000.00 at 1% monthly flat interest.",
    }).expect(201);
    expect(first.body.assistantMessage.content).toContain("₱2,120.00");
    expect(first.body.assistantMessage.content).toContain("₱13,440.00");
    const next = await request(app).post(`${BASE}/${first.body.conversation.id}/messages`).set(...AUTH)
      .send({ businessProfileId, pageModule, question: "What about 3 and 9 months?" }).expect(201);
    expect(next.body.assistantMessage.content).toContain("₱4,120.00");
    expect(next.body.assistantMessage.content).toContain("₱13,080.00");
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("answers an expense shortcut and keeps the selected month for follow-ups", async () => {
    const businessProfileId = alice.profile.id;
    const month = "2025-03";
    await prisma.expenseRecord.createMany({ data: [600, 250].map((amount, i) => ({
      businessProfileId, categoryId: alice.categories.Inventory!, amount, reviewStatus: "Reviewed" as const,
      date: new Date(i ? "2025-02-10" : "2025-03-10"), source: "MANUAL_ENTRY" as const, description: "Stock",
    })) });
    const first = await request(app).post(BASE).set(...AUTH).send({
      businessProfileId, originModule: "Expense Insights", pageModule: "Expense Insights",
      pagePeriod: { period: "month", month }, question: "What’s included?",
    }).expect(201);
    expect(first.body.assistantMessage.content).toContain("₱600.00");
    const next = await request(app).post(`${BASE}/${first.body.conversation.id}/messages`).set(...AUTH)
      .send({ businessProfileId, pageModule: "Expense Insights", question: "What changed most?" }).expect(201);
    expect(next.body.assistantMessage.content).toContain("Inventory");
    expect(next.body.assistantMessage.content).toContain("₱350.00");
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("uses the returned installment schedule, rejects mismatches and accepts a non-prescriptive check", async () => {
    const businessProfileId = alice.profile.id;
    const quote = { purchaseAmount: 12000, monthlyRate: 1 };
    const { body } = await request(app).post("/api/v1/insights/spending-impact/payment-plans").set(...AUTH)
      .send({ businessProfileId, ...quote, includeInstallmentOptions: true, installmentTerm: 24 }).expect(200);
    const input = { businessProfileId, section: "spending", evidence: { ...quote, options: body.installmentOptions } };
    const answer = "Check whether the quote includes a separate processing fee.";
    askSpy.mockResolvedValue({ answer: "interest|" + answer, provider: "gemini" });
    expect((await analyze(input).expect(200)).body.insight).toContain(answer);
    await analyze({ ...input, evidence: { ...input.evidence, monthlyRate: 2 } }).expect(409);
    expect(askSpy).toHaveBeenCalledTimes(1);
  });

  it("does not generate an optimistic explanation for missing recovery data", async () => {
    const businessProfileId = alice.profile.id;
    const { body } = await request(app).get("/api/v1/insights/recovery-target").set(...AUTH)
      .query({ businessProfileId, months: 6 }).expect(200);
    const evidence = { asOf: body.asOf, status: "below_target", target: 1, sales: 0, remaining: 1, marginPercent: 50 };
    await analyze({ businessProfileId, section: "recovery", evidence }).expect(409);
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("checks the owner and displayed figures before calling AI and reuses verified answers without chat", async () => {
    const input = await expenseInput();
    await analyze({ ...input, businessProfileId: mallory.profile.id }).expect(404);
    await analyze({ ...input, evidence: { ...input.evidence, totals: { current: 1, previous: 0 } } }).expect(409);
    expect(askSpy).not.toHaveBeenCalled();
    const answer = "Check whether the inventory purchase covers more than this week.";
    askSpy.mockResolvedValue({ answer: "category" + alice.categories.Inventory + "|" + answer, provider: "gemini" });
    const expected = "One entry accounts for all ₱600.00 in Inventory. " + answer;
    expect((await analyze(input).expect(200)).body.insight).toBe(expected);
    expect((await analyze(input).expect(200)).body.insight).toBe(expected);
    expect(askSpy).toHaveBeenCalledTimes(1);
    expect(askSpy.mock.calls[0]![0].context).not.toContain("Private note");
    expect(await prisma.chatMessage.count()).toBe(0);
    expect(await prisma.usageReservation.count({ where: { status: "COMMITTED" } })).toBe(1);
  });

  it("refunds an invented amount and an unsupported recommendation", async () => {
    const input = await expenseInput();
    askSpy.mockResolvedValue({ answer: "category" + alice.categories.Inventory + "|Check whether you should cut inventory costs by 35%.", provider: "gemini" });
    expect((await analyze(input).expect(200)).body.insight).toBeNull();
    expect(await prisma.usageReservation.count({ where: { status: "REFUNDED" } })).toBe(1);
  });

  it("refuses an unsupported focus or generic advice even if the category exists", async () => {
    const input = await expenseInput();
    askSpy.mockResolvedValueOnce({ answer: "unusual|Check whether the receipt covers a restock.", provider: "gemini" })
      .mockResolvedValueOnce({ answer: "category" + alice.categories.Inventory + "|Check whether your expenses are correct.", provider: "gemini" });
    expect((await analyze(input).expect(200)).body.insight).toBeNull();
    expect((await analyze(input).expect(200)).body.insight).toBeNull();
    expect(await prisma.usageReservation.count({ where: { status: "REFUNDED" } })).toBe(2);
  });
});

describe("active business isolation", () => {
  const select = (clientKey: string, revision: number, businessProfileId: number | null) =>
    request(app).post(SELECT).set(...AUTH).send({ clientKey, revision, businessProfileId });

  it("requires selection with multiple businesses and rejects another owner's selection", async () => {
    const clientKey = randomUUID();
    const businessProfileId = alice.profile.id;
    await makeProfile(alice.user.id);
    await request(app).get(BASE).set(...AUTH).query({ businessProfileId }).expect(404);
    await select(clientKey, 1, mallory.profile.id).expect(404);
    await select(clientKey, 1, businessProfileId).expect(204);
    await request(app).get(BASE).set(...AUTH).query({ clientKey, revision: 1, businessProfileId }).expect(200);
    actAs(mallory);
    await request(app).get(BASE).set(...AUTH).query({ clientKey, revision: 1, businessProfileId }).expect(404);
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("rejects an inactive thread even if the caller owns it and supplies the selected business ID", async () => {
    const saved = await startConversation("What changed my private inventory costs?");
    const thread = `${BASE}/${saved.conversation.id}`;
    const message = `${thread}/messages/${saved.assistantMessage.id}`;
    const scope = { clientKey: randomUUID(), revision: 1 };
    const second = await makeProfile(alice.user.id, { name: "Second business" });
    const active = { businessProfileId: second.id };
    const inactive = { businessProfileId: alice.profile.id };
    await select(scope.clientKey, scope.revision, second.id).expect(204);
    askSpy.mockClear();

    const probes = [
      request(app).get(thread).query(active),
      request(app).get(thread).query(inactive),
      request(app).get(BASE).query(inactive),
      request(app).get("/api/v1/ai/history").query(inactive),
      request(app).get("/api/v1/ai/starters").query({ ...inactive, module: "Dashboard" }),
      request(app).post("/api/v1/ai/ask").send({ ...inactive, module: "Dashboard", question: "What changed?" }),
      request(app).post(BASE).send({ ...inactive, originModule: "Dashboard", question: "What changed?" }),
      request(app).post(`${thread}/messages`).send({ ...active, question: "What changed?" }),
      request(app).patch(thread).send({ ...active, title: "Changed" }),
      request(app).put(`${message}/feedback`).send({ ...active, feedback: "down" }),
      request(app).post(`${message}/regenerate`).send({ ...active, idempotencyKey: randomUUID() }),
      request(app).patch(`${message}/active`).send(active),
      request(app).delete(thread).query(active),
    ];
    for (const probe of probes) {
      const response = await probe.set(...AUTH).query(scope).expect(404);
      expect(response.text).not.toContain("private inventory");
    }
    expect(askSpy).not.toHaveBeenCalled();
    expect(await prisma.chatMessage.count()).toBe(2);
    expect(await prisma.conversation.findUniqueOrThrow({ where: { id: saved.conversation.id } }))
      .toMatchObject({ title: saved.conversation.title });
    expect(await prisma.chatMessage.findUniqueOrThrow({ where: { id: saved.assistantMessage.id } }))
      .toMatchObject({ feedback: null });
  });

  it("revokes old revisions, including replay keys, while another tab keeps its selection", async () => {
    const second = await makeProfile(alice.user.id);
    const clientKey = randomUUID();
    const businessProfileId = alice.profile.id;
    const original = { clientKey, revision: 1, businessProfileId };
    const otherTab = { ...original, clientKey: randomUUID() };
    await select(clientKey, 1, businessProfileId).expect(204);
    await select(otherTab.clientKey, 1, businessProfileId).expect(204);
    const key = randomUUID();
    const send = () => request(app).post(BASE).set(...AUTH).query({ clientKey, revision: 1 })
      .send({ businessProfileId, originModule: "Dashboard", question: "Why were my expenses higher?", idempotencyKey: key });
    const saved = await send().expect(201);
    const thread = `${BASE}/${saved.body.conversation.id}`;
    await select(clientKey, 2, second.id).expect(204);
    askSpy.mockClear();
    await request(app).get(thread).set(...AUTH).query(original).expect(404);
    await request(app).get(`/api/v1/ai/send-requests/${key}`).set(...AUTH).query(original).expect(404);
    await send().expect(404);
    await request(app).get(thread).set(...AUTH).query(otherTab).expect(200);
    await select(clientKey, 3, businessProfileId).expect(204);
    await request(app).get(thread).set(...AUTH).query(original).expect(404);
    await request(app).get(thread).set(...AUTH).query({ ...original, revision: 3 }).expect(200);
    await select(clientKey, 4, null).expect(204);
    await request(app).get(thread).set(...AUTH).query({ ...original, revision: 3 }).expect(404);
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("discards an in-flight reply after a switch, without persisting either message", async () => {
    const second = await makeProfile(alice.user.id);
    const clientKey = randomUUID();
    await select(clientKey, 1, alice.profile.id).expect(204);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    askSpy.mockImplementationOnce(async () => {
      await gate;
      return { answer: "Private inventory report.", provider: "gemini" };
    });
    const pending = request(app).post(BASE).set(...AUTH).query({ clientKey, revision: 1 })
      .send({ businessProfileId: alice.profile.id, originModule: "Dashboard", question: "Why were my expenses higher?" })
      .then((result) => result);
    try {
      await vi.waitFor(() => expect(askSpy).toHaveBeenCalledTimes(1), { timeout: 5000 });
      await select(clientKey, 2, second.id).expect(204);
    } finally {
      release();
    }
    const response = await pending;
    expect(response.status).toBe(404);
    expect(response.text).not.toContain("Private inventory report");
    expect(await prisma.conversation.count()).toBe(0);
    expect(await prisma.chatMessage.count()).toBe(0);
  });

  it("refreshes cached totals after edits and keeps identical requests in separate businesses apart", async () => {
    const clientKey = randomUUID();
    const second = await makeProfile(alice.user.id, { name: "Second business" });
    const sale = (businessProfileId: number, amount: number) => prisma.salesReferenceRecord.create({ data: {
      businessProfileId, amount, date: new Date(businessDayString("Asia/Manila")),
      source: "MANUAL_ENTRY", reviewStatus: "Reviewed", description: "Test sales",
    } });
    const original = await sale(alice.profile.id, 4312);
    await sale(second.id, 8765);
    await sale(mallory.profile.id, 9999);
    async function total(revision: number, businessProfileId: number) {
      const response = await request(app).post(BASE).set(...AUTH).query({ clientKey, revision })
        .send({ businessProfileId, originModule: "Dashboard", question: "How much did I sell today?" }).expect(201);
      expect(response.body.provider).toBe("local");
      return response.body.assistantMessage.content;
    }
    await select(clientKey, 1, alice.profile.id).expect(204);
    const first = await total(1, alice.profile.id);
    expect(first).toContain("4,312.00");
    expect(await total(1, alice.profile.id)).toBe(first);
    await prisma.salesReferenceRecord.update({ where: { id: original.id }, data: { amount: 4422 } });
    expect(await total(1, alice.profile.id)).toContain("4,422.00");
    await select(clientKey, 2, second.id).expect(204);
    expect(await total(2, second.id)).toContain("8,765.00");
    expect(askSpy).not.toHaveBeenCalled();
  });
});

describe("creating and continuing a conversation", () => {
  it("creates the conversation and both messages in one exchange", async () => {
    const body = await startConversation("Why were my expenses higher this month?");

    expect(body.conversation.title).toBe("Why were my expenses higher this month?");
    expect(body.conversation.originModule).toBe("Dashboard");
    expect(body.userMessage).toMatchObject({ role: "user", content: "Why were my expenses higher this month?" });
    expect(body.assistantMessage).toMatchObject({ role: "assistant", content: "Your Inventory spending rose." });
    expect(body.provider).toBe("gemini");
    expect(body.detectedAmount).toBeNull();

    expect(await prisma.chatMessage.count({ where: { conversationId: body.conversation.id } })).toBe(2);
  });

  it("derives a title from the question when the client sends none", async () => {
    const question = `${"spending ".repeat(40)}question?`;
    const body = await startConversation(question);
    expect(body.conversation.title.length).toBeLessThanOrEqual(120);
    expect(body.conversation.title.endsWith("spending")).toBe(true);
  });

  it("returns the conversation with its messages oldest first", async () => {
    const created = await startConversation();
    await request(app)
      .post(`${BASE}/${created.conversation.id}/messages`)
      .set(...AUTH)
      .send({ question: "Which category moved the most?" })
      .expect(201);

    const detail = await request(app)
      .get(`${BASE}/${created.conversation.id}`)
      .set(...AUTH);

    expect(detail.status).toBe(200);
    expect(detail.body.messages).toHaveLength(4);
    expect(detail.body.messages.map((m: { role: string }) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(detail.body.messages[2].content).toBe("Which category moved the most?");
  });

  it("advances lastMessageAt when a message is appended", async () => {
    const created = await startConversation();
    const before = new Date(created.conversation.lastMessageAt).getTime();

    // A conversation created and continued in the same millisecond would make
    // the assertion vacuous.
    await new Promise((resolve) => setTimeout(resolve, 10));

    const sent = await request(app)
      .post(`${BASE}/${created.conversation.id}/messages`)
      .set(...AUTH)
      .send({ question: "And what about utilities?" });

    expect(sent.status).toBe(201);
    expect(new Date(sent.body.conversation.lastMessageAt).getTime()).toBeGreaterThan(before);

    const list = await request(app)
      .get(BASE)
      .set(...AUTH)
      .query({ businessProfileId: alice.profile.id });
    expect(list.status).toBe(200);
    expect(list.body[0].id).toBe(created.conversation.id);
    // The list carries no messages — the sidebar only needs titles.
    expect(list.body[0].messages).toBeUndefined();
  });

  it("lists conversations newest activity first", async () => {
    const first = await startConversation("First thread");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await startConversation("Second thread");

    const list = await request(app)
      .get(BASE)
      .set(...AUTH)
      .query({ businessProfileId: alice.profile.id });

    expect(list.body.map((c: { id: number }) => c.id)).toEqual([second.conversation.id, first.conversation.id]);
  });

  it("threads THIS conversation's own turns, and not another thread's", async () => {
    const kept = await startConversation("Why were my expenses higher this month?");
    // A separate thread whose turns must never leak into the first one.
    await startConversation("Completely unrelated question about sales?");

    askSpy.mockClear();
    await request(app)
      .post(`${BASE}/${kept.conversation.id}/messages`)
      .set(...AUTH)
      .send({ question: "Which category moved the most?" })
      .expect(201);

    const input = askSpy.mock.calls[0]![0];
    expect(input.priorTurns).toEqual([
      { question: "Why were my expenses higher this month?", answer: "Your Inventory spending rose." },
    ]);
    expect(JSON.stringify(input.priorTurns)).not.toContain("unrelated question about sales");
    // Context is rebuilt fresh from the owner's data, never replayed from the
    // earlier turn — the newest message is the only one carrying figures.
    expect(input.context).toContain("BUSINESS PROFILE");
  });

  it("replays at most the last six turns", async () => {
    const created = await startConversation("Turn 0?");
    for (let i = 1; i <= 8; i += 1) {
      await request(app)
        .post(`${BASE}/${created.conversation.id}/messages`)
        .set(...AUTH)
        .send({ question: `Turn ${i}?` })
        .expect(201);
    }

    const lastCall = askSpy.mock.calls[askSpy.mock.calls.length - 1]![0];
    expect(lastCall.priorTurns).toHaveLength(6);
    expect(lastCall.priorTurns[5].question).toBe("Turn 7?");
  });
});

describe("rename and delete", () => {
  it("renames a conversation", async () => {
    const created = await startConversation();
    const renamed = await request(app)
      .patch(`${BASE}/${created.conversation.id}`)
      .set(...AUTH)
      .send({ title: "Utilities deep dive" });

    expect(renamed.status).toBe(200);
    expect(renamed.body.title).toBe("Utilities deep dive");
  });

  it("rejects an empty or whitespace-only title", async () => {
    const created = await startConversation();
    for (const title of ["", "   "]) {
      const response = await request(app)
        .patch(`${BASE}/${created.conversation.id}`)
        .set(...AUTH)
        .send({ title });
      expect(response.status).toBe(400);
    }

    const unchanged = await prisma.conversation.findUniqueOrThrow({ where: { id: created.conversation.id } });
    expect(unchanged.title).toBe(created.conversation.title);
  });

  it("rejects a title longer than the column allows", async () => {
    const created = await startConversation();
    const response = await request(app)
      .patch(`${BASE}/${created.conversation.id}`)
      .set(...AUTH)
      .send({ title: "x".repeat(121) });
    expect(response.status).toBe(400);
  });

  it("deletes the conversation and cascades to its messages", async () => {
    const created = await startConversation();
    await request(app)
      .post(`${BASE}/${created.conversation.id}/messages`)
      .set(...AUTH)
      .send({ question: "And utilities?" })
      .expect(201);

    const deleted = await request(app)
      .delete(`${BASE}/${created.conversation.id}`)
      .set(...AUTH);
    expect(deleted.status).toBe(204);

    expect(await prisma.conversation.count({ where: { id: created.conversation.id } })).toBe(0);
    expect(await prisma.chatMessage.count({ where: { conversationId: created.conversation.id } })).toBe(0);
  });
});

describe("ownership isolation", () => {
  /*
   * Every route, one case each. 404 rather than 403 throughout: the two are
   * indistinguishable to an attacker probing for ids, which is the point.
   */
  it("hides another owner's conversation from GET, PATCH, DELETE and send", async () => {
    const aliceThread = await startConversation("Alice's private question about her margins?");
    actAs(mallory);

    const read = await request(app)
      .get(`${BASE}/${aliceThread.conversation.id}`)
      .set(...AUTH);
    expect(read.status).toBe(404);
    expect(JSON.stringify(read.body)).not.toContain("Alice's private question");

    const renamed = await request(app)
      .patch(`${BASE}/${aliceThread.conversation.id}`)
      .set(...AUTH)
      .send({ title: "Mine now" });
    expect(renamed.status).toBe(404);

    const sent = await request(app)
      .post(`${BASE}/${aliceThread.conversation.id}/messages`)
      .set(...AUTH)
      .send({ question: "Tell me about this?" });
    expect(sent.status).toBe(404);

    const deleted = await request(app)
      .delete(`${BASE}/${aliceThread.conversation.id}`)
      .set(...AUTH);
    expect(deleted.status).toBe(404);

    // Nothing was read, renamed, appended to or destroyed.
    const untouched = await prisma.conversation.findUniqueOrThrow({
      where: { id: aliceThread.conversation.id },
    });
    expect(untouched.title).toBe(aliceThread.conversation.title);
    expect(await prisma.chatMessage.count({ where: { conversationId: untouched.id } })).toBe(2);
  });

  it("refuses to list or create against a business profile the caller does not own", async () => {
    await startConversation("Alice's thread");
    actAs(mallory);

    const list = await request(app)
      .get(BASE)
      .set(...AUTH)
      .query({ businessProfileId: alice.profile.id });
    expect(list.status).toBe(404);

    const created = await request(app)
      .post(BASE)
      .set(...AUTH)
      .send({ businessProfileId: alice.profile.id, originModule: "Dashboard", question: "Let me in?" });
    expect(created.status).toBe(404);

    expect(await prisma.conversation.count({ where: { businessProfileId: alice.profile.id } })).toBe(1);
  });

  it("keeps another owner's conversations out of a legitimate list", async () => {
    await startConversation("Alice's thread");
    actAs(mallory);

    const list = await request(app)
      .get(BASE)
      .set(...AUTH)
      .query({ businessProfileId: mallory.profile.id });

    expect(list.status).toBe(200);
    expect(list.body).toEqual([]);
  });

  it("requires authentication", async () => {
    const response = await request(app).get(BASE).query({ businessProfileId: alice.profile.id });
    expect(response.status).toBe(401);
  });
});

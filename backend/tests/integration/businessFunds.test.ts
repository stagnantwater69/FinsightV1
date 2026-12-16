import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { businessDayString, disconnectDb, makeOwnerWithProfile, makeProfile, resetDb } from "../setup/testDb";

const auth = vi.hoisted(() => ({ id: "" }));
vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  return {
    ...actual,
    supabaseAdmin: {
      auth: {
        getUser: async (token: string) => token === "valid-token"
          ? { data: { user: { id: auth.id } }, error: null }
          : { data: { user: null }, error: new Error("bad token") },
      },
    },
  };
});

const path = "/api/v1/records/funds";
const headers = { Authorization: "Bearer valid-token" };
let owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
let businessProfileId: number;
const post = (id: number, clientRequestId: string, amount = 125.35) =>
  request(app).post(path).set(headers).send({ businessProfileId: id, amount, clientRequestId });
const list = (id: number) => request(app).get(path).set(headers).query({ businessProfileId: id });
const position = () =>
  request(app).get(`/api/v1/business-profiles/${businessProfileId}/financial-position`).set(headers).expect(200);

beforeEach(async () => {
  await resetDb();
  owner = await makeOwnerWithProfile({ availableFunds: 500 });
  auth.id = owner.user.authId;
  businessProfileId = owner.profile.id;
});
afterAll(async () => { await disconnectDb(); });

describe("Business funds", () => {
  it("counts concurrent retries once in Records, History and the same-day balance", async () => {
    const date = businessDayString(owner.profile.timezone);
    const baselineAt = new Date();
    await prisma.businessProfile.update({
      where: { id: businessProfileId },
      data: { availableFundsBaselineDate: new Date(date), availableFundsBaselineAt: baselineAt },
    });
    const key = randomUUID();
    const [first, retry] = await Promise.all([post(businessProfileId, key), post(businessProfileId, key)]);
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ id: expect.any(Number), amount: 125.35, date, createdAt: expect.any(String) });
    expect(retry.status).toBe(201);
    expect(retry.body).toEqual(first.body);
    await post(businessProfileId, key, 555).expect(409);
    const records = await list(businessProfileId).expect(200);
    expect(records.body).toEqual({ items: [first.body], page: 1, pageSize: 10, totalCount: 1 });

    for (const tab of ["all", "records"]) {
      const history = await request(app).get("/api/v1/activity-history").set(headers).query({ businessProfileId, tab }).expect(200);
      expect(history.body.totalCount).toBe(1);
      expect(history.body.items[0]).toMatchObject({
        id: first.body.id, action: "FUNDS_ADDED", entityType: "FUND", amount: 125.35, source: "MANUAL_ENTRY", details: { date },
      });
      expect(history.text).not.toContain("clientRequestId");
      expect(history.text).not.toContain("baselineAt");
    }
    expect((await position()).body.availableFunds).toMatchObject({
      baselineAmount: 500, baselineAt: baselineAt.toISOString(), calculatedAmount: 625.35,
      confirmedSalesAdded: 0, confirmedExpensesDeducted: 0, ownerFundsAdded: 125.35,
    });
    const dashboard = await request(app).get("/api/v1/dashboard/summary").set(headers).query({ businessProfileId }).expect(200);
    expect(dashboard.body.overview).toMatchObject({
      availableFunds: 625.35, totalExpenses: 0, totalSalesReference: 0,
    });
    const recovery = await request(app).get("/api/v1/insights/recovery-target").set(headers)
      .query({ businessProfileId, months: 3 }).expect(200);
    expect(recovery.body).toMatchObject({ sales: 0, status: "insufficient_data" });
    expect(await prisma.salesReferenceRecord.count({ where: { businessProfileId } })).toBe(0);
    expect(await prisma.expenseRecord.count({ where: { businessProfileId } })).toBe(0);
  });

  it("keeps prior deposits in Records after replacing the balance and adds only later deposits", async () => {
    const key = randomUUID();
    const earlier = await post(businessProfileId, key).expect(201);
    await prisma.businessProfile.update({
      where: { id: businessProfileId },
      data: {
        availableFunds: 700, availableFundsBaselineAt: new Date(),
        availableFundsBaselineDate: new Date(businessDayString(owner.profile.timezone)),
      },
    });
    await post(businessProfileId, key).expect(201);
    const later = await post(businessProfileId, randomUUID(), 22.25).expect(201);
    expect((await position()).body.availableFunds.calculatedAmount).toBe(722.25);
    expect((await list(businessProfileId)).body.items).toEqual([later.body, earlier.body]);
  });

  it("scopes request IDs and balances to each active business, including for the same owner", async () => {
    const sibling = await makeProfile(owner.user.id, { name: "Other store" });
    const key = randomUUID();
    await post(sibling.id, key, 250).expect(201);
    expect((await list(businessProfileId)).body.items).toEqual([]);
    expect((await position()).body.availableFunds.calculatedAmount).toBe(500);
    await post(businessProfileId, key).expect(201);
    expect((await position()).body.availableFunds.calculatedAmount).toBe(625.35);
    expect((await list(sibling.id)).body.items).toMatchObject([{ amount: 250 }]);
  });

  it("rejects signed-out requests, another owner's profile and an archived business", async () => {
    await request(app).get(path).query({ businessProfileId }).expect(401);
    await request(app).post(path).send({ businessProfileId, clientRequestId: randomUUID(), amount: 20 }).expect(401);
    const other = await makeOwnerWithProfile();
    await prisma.businessProfile.update({ where: { id: businessProfileId }, data: { archivedAt: new Date() } });
    for (const id of [other.profile.id, businessProfileId]) {
      await list(id).expect(404);
      await post(id, randomUUID()).expect(404);
    }
    expect(await prisma.businessActivity.count({ where: { action: "FUNDS_ADDED" } })).toBe(0);
  });
});

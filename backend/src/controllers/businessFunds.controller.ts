import type { Request, Response } from "express";
import { z } from "zod";
import { moneyAmountSchema } from "../lib/money";
import * as businessFunds from "../services/businessFunds.service";

const addFundsBody = z.object({
  businessProfileId: z.number().int().positive().max(2147483647),
  amount: moneyAmountSchema,
  clientRequestId: z.string().uuid().toLowerCase(),
}).strict();

const listFundsQuery = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647),
  page: z.coerce.number().int().min(1).max(10_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
}).strict();

export async function addFunds(req: Request, res: Response) {
  const input = addFundsBody.parse(req.body);
  res.status(201).json(await businessFunds.addFunds(req.user!.id, input));
}

export async function listFunds(req: Request, res: Response) {
  const input = listFundsQuery.parse(req.query);
  res.status(200).json(await businessFunds.listFunds(req.user!.id, input));
}

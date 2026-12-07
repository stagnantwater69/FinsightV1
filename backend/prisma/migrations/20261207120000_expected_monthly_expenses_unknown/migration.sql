-- "I'm not sure yet": the owner's monthly expense estimate may be unknown (null), not 0.
ALTER TABLE "BusinessProfile" ALTER COLUMN "BusinessProfile_ExpectedMonthlyExpenses" DROP NOT NULL;

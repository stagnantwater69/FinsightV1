-- The month whose confirmed expenses the owner adopted as the monthly estimate; null when typed.
ALTER TABLE "BusinessProfile" ADD COLUMN "BusinessProfile_ExpectedMonthlyExpensesSourceMonth" DATE;

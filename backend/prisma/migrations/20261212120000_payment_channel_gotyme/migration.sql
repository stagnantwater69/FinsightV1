-- Plus payments are collected into GoTyme instead of GCash. Owners can still
-- send from GCash or any bank app through InstaPay. Only test rows used GCASH.
ALTER TYPE "PaymentChannel" RENAME VALUE 'GCASH' TO 'GOTYME';

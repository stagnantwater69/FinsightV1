-- CreateTable
CREATE TABLE "WorkerHeartbeat" (
    "WorkerHeartbeat_Name" VARCHAR(64) NOT NULL,
    "WorkerHeartbeat_StartedAt" TIMESTAMP(3) NOT NULL,
    "WorkerHeartbeat_BeatAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkerHeartbeat_pkey" PRIMARY KEY ("WorkerHeartbeat_Name")
);

-- CreateTable
CREATE TABLE "SecurityEventRecord" (
    "SecurityEventRecord_ID" SERIAL NOT NULL,
    "SecurityEventRecord_Event" VARCHAR(48) NOT NULL,
    "SecurityEventRecord_UserID" INTEGER,
    "SecurityEventRecord_CreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityEventRecord_pkey" PRIMARY KEY ("SecurityEventRecord_ID")
);

-- CreateIndex
CREATE INDEX "WorkerHeartbeat_WorkerHeartbeat_BeatAt_idx" ON "WorkerHeartbeat"("WorkerHeartbeat_BeatAt");

-- CreateIndex
CREATE INDEX "SecurityEventRecord_SecurityEventRecord_CreatedAt_idx" ON "SecurityEventRecord"("SecurityEventRecord_CreatedAt");

-- CreateIndex
CREATE INDEX "SecurityEventRecord_SecurityEventRecord_Event_SecurityEvent_idx" ON "SecurityEventRecord"("SecurityEventRecord_Event", "SecurityEventRecord_CreatedAt");


-- Application tables are accessible through Express/Prisma only; no client-role policies or grants.
ALTER TABLE public."WorkerHeartbeat" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."SecurityEventRecord" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."WorkerHeartbeat" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE public."SecurityEventRecord" FROM PUBLIC;
REVOKE ALL PRIVILEGES ON SEQUENCE public."SecurityEventRecord_SecurityEventRecord_ID_seq" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."WorkerHeartbeat" FROM %I', api_role);
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."SecurityEventRecord" FROM %I', api_role);
            EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE public."SecurityEventRecord_SecurityEventRecord_ID_seq" FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;

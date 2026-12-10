-- CreateTable
CREATE TABLE "PaymentQrCode" (
    "PaymentQrCode_Channel" "PaymentChannel" NOT NULL,
    "PaymentQrCode_MimeType" VARCHAR(16) NOT NULL,
    "PaymentQrCode_Image" BYTEA NOT NULL,
    "PaymentQrCode_UpdatedByID" INTEGER NOT NULL,
    "PaymentQrCode_UpdatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentQrCode_pkey" PRIMARY KEY ("PaymentQrCode_Channel")
);


ALTER TABLE "PaymentQrCode" ADD CONSTRAINT "PaymentQrCode_image_size"
    CHECK (octet_length("PaymentQrCode_Image") BETWEEN 1 AND 307200);
ALTER TABLE "PaymentQrCode" ADD CONSTRAINT "PaymentQrCode_mime_type"
    CHECK ("PaymentQrCode_MimeType" IN ('image/jpeg', 'image/png', 'image/webp'));

-- Application tables are accessible through Express/Prisma only; no client-role policies or grants.
ALTER TABLE public."PaymentQrCode" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."PaymentQrCode" FROM PUBLIC;

DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."PaymentQrCode" FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;

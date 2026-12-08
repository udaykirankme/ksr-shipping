-- CreateTable
CREATE TABLE IF NOT EXISTS "customers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(100) NOT NULL,
    "mobile" VARCHAR(20) NOT NULL,
    "city" VARCHAR(100),
    "email" VARCHAR(150),
    "address" VARCHAR(255),
    "pincode" VARCHAR(20),
    "notes" TEXT,
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "customers_mobile_key" ON "customers"("mobile");
CREATE INDEX IF NOT EXISTS "customers_mobile_idx" ON "customers"("mobile");
CREATE INDEX IF NOT EXISTS "customers_name_idx" ON "customers"("name");

-- AlterTable
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "customer_id" UUID;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "shipments_customer_id_idx" ON "shipments"("customer_id");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'shipments_customer_id_fkey'
    ) THEN
        ALTER TABLE "shipments"
            ADD CONSTRAINT "shipments_customer_id_fkey"
            FOREIGN KEY ("customer_id") REFERENCES "customers"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

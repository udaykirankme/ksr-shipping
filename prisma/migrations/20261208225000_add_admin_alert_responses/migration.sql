-- CreateTable
CREATE TABLE IF NOT EXISTS "admin_alert_responses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "alert_key" VARCHAR(255) NOT NULL,
    "alert_type" VARCHAR(60) NOT NULL,
    "action" VARCHAR(40) NOT NULL DEFAULT 'acknowledged',
    "note" TEXT,
    "responded_by" UUID,
    "responded_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_alert_responses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admin_alert_responses_alert_key_key" ON "admin_alert_responses"("alert_key");
CREATE INDEX IF NOT EXISTS "admin_alert_responses_alert_type_idx" ON "admin_alert_responses"("alert_type");
CREATE INDEX IF NOT EXISTS "admin_alert_responses_responded_at_idx" ON "admin_alert_responses"("responded_at");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'admin_alert_responses_responded_by_fkey'
    ) THEN
        ALTER TABLE "admin_alert_responses"
            ADD CONSTRAINT "admin_alert_responses_responded_by_fkey"
            FOREIGN KEY ("responded_by") REFERENCES "admin_users"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

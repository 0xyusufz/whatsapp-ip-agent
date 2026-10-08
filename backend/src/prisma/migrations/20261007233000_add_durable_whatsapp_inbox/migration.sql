-- Existing rows are deduplication markers for messages already processed.
-- Default them to COMPLETED so deployment never replays historical messages.
ALTER TABLE "processed_whatsapp_messages"
    ADD COLUMN "event" JSONB,
    ADD COLUMN "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "lease_expires_at" TIMESTAMP(3),
    ADD COLUMN "last_error" TEXT;

CREATE INDEX "processed_whatsapp_messages_status_next_attempt_at_idx"
    ON "processed_whatsapp_messages"("status", "next_attempt_at");

CREATE INDEX "processed_whatsapp_messages_status_lease_expires_at_idx"
    ON "processed_whatsapp_messages"("status", "lease_expires_at");

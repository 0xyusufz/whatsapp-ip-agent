BEGIN;

CREATE TYPE "session_end_reason" AS ENUM (
    'LOGOUT',
    'EXPIRED',
    'REPLACED',
    'ACCOUNT_DISABLED',
    'PASSWORD_RESET'
);

CREATE TYPE "session_activity_type" AS ENUM (
    'LOGIN',
    'LOGOUT',
    'EXPIRED',
    'REPLACED',
    'ACCOUNT_DISABLED',
    'PASSWORD_RESET'
);

ALTER TABLE "admin_sessions"
    ADD COLUMN "end_reason" "session_end_reason",
    ADD COLUMN "client_ip" VARCHAR(45),
    ADD COLUMN "browser" VARCHAR(128),
    ADD COLUMN "browser_version" VARCHAR(64),
    ADD COLUMN "operating_system" VARCHAR(128),
    ADD COLUMN "device_type" VARCHAR(16);

CREATE TABLE "admin_session_activities" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "session_id" TEXT,
    "event" "session_activity_type" NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_session_activities_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admin_session_activities_account_id_fkey"
        FOREIGN KEY ("account_id") REFERENCES "admin_accounts"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "admin_session_activities_session_id_fkey"
        FOREIGN KEY ("session_id") REFERENCES "admin_sessions"("id")
        ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "admin_session_activities_session_id_event_key"
    ON "admin_session_activities"("session_id", "event");
CREATE INDEX "admin_session_activities_account_id_occurred_at_idx"
    ON "admin_session_activities"("account_id", "occurred_at");
CREATE INDEX "admin_session_activities_occurred_at_idx"
    ON "admin_session_activities"("occurred_at");

-- Existing session rows predate activity tracking; record their known login time only.
INSERT INTO "admin_session_activities" ("id", "account_id", "session_id", "event", "occurred_at")
SELECT gen_random_uuid()::text, "account_id", "id", 'LOGIN', "created_at"
FROM "admin_sessions";

COMMIT;

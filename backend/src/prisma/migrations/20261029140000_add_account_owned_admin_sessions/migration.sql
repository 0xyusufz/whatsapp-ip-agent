BEGIN;

CREATE TYPE "account_role" AS ENUM ('ADMIN', 'CLIENT');

CREATE TABLE "admin_accounts" (
    "id" TEXT NOT NULL,
    "username" VARCHAR(128) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "account_role" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admin_accounts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "admin_accounts_username_idx" ON "admin_accounts"("username");
CREATE UNIQUE INDEX "admin_accounts_username_lower_key"
    ON "admin_accounts"(LOWER("username"));

-- Existing sessions have no trustworthy account owner; invalidate them rather than assign them.
DELETE FROM "admin_sessions";

ALTER TABLE "admin_sessions"
    ADD COLUMN "account_id" TEXT NOT NULL;

ALTER TABLE "admin_sessions"
    ADD CONSTRAINT "admin_sessions_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "admin_accounts"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "admin_sessions_account_id_idx" ON "admin_sessions"("account_id");

COMMIT;

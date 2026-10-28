ALTER TABLE "leads"
    ADD COLUMN "closed_at" TIMESTAMP(3);

ALTER TABLE "conversations"
    ADD COLUMN "retention_purged_at" TIMESTAMP(3);

CREATE TABLE "application_data_retention_runs" (
    "id" TEXT NOT NULL,
    "month_key" TEXT NOT NULL,
    "scheduled_at" TIMESTAMP(3) NOT NULL,
    "generated_at" TIMESTAMP(3) NOT NULL,
    "cutoff" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CLAIMED',
    "notification_status" TEXT NOT NULL DEFAULT 'NOT_READY',
    "notification_attempts" INTEGER NOT NULL DEFAULT 0,
    "report" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "application_data_retention_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "application_data_retention_runs_month_key_key"
    ON "application_data_retention_runs"("month_key");

CREATE TABLE "application_data_retention_group_outcomes" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "lead_count" INTEGER NOT NULL DEFAULT 0,
    "follow_up_count" INTEGER NOT NULL DEFAULT 0,
    "internal_note_count" INTEGER NOT NULL DEFAULT 0,
    "activity_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_data_retention_group_outcomes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "application_data_retention_group_outcomes_run_id_fkey"
        FOREIGN KEY ("run_id") REFERENCES "application_data_retention_runs"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "application_data_retention_group_outcomes_conversation_id_fkey"
        FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "application_data_retention_group_outcomes_run_id_conversation_id_key"
    ON "application_data_retention_group_outcomes"("run_id", "conversation_id");

CREATE INDEX "application_data_retention_group_outcomes_run_id_status_idx"
    ON "application_data_retention_group_outcomes"("run_id", "status");

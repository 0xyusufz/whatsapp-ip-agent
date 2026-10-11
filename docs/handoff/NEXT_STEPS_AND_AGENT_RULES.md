# Next steps and agent rules

## Exact next task

Continue the read-only security/regression inspection of the Incomplete Conversation detail redesign. The current agent already supplied an audit report in the preceding conversation. A new agent must review that report first, especially the reproduced low-severity malformed-answer exception, then check only for evidence gaps. Do not restart the complete audit blindly or fix anything.

## Prioritized checklist

1. Verify live Git state and full diff before any action; current state is a snapshot.
2. Review the existing audit report and [checklist](SECURITY_AND_REGRESSION_INSPECTION.md).
3. If the user authorizes implementation separately, address the malformed JSON-like answer exception with a pure unit test and safe scalar/fallback handling; otherwise leave code untouched.
4. Review API raw `data` compatibility as a caveat; do not remove/change API fields without explicit authorization.
5. Re-run only safe static/pure checks if evidence is stale. Prove test DB isolation before any DB-backed test.
6. Report findings with path, function/line, severity, confidence/evidence, impact, and minimal remedy.

## Operating boundaries

- Inspect the actual working tree; do not rely on stale snapshots or infer facts from filenames.
- No application edits, fixes, refactors, source/test/config/Docker/dependency changes, or data changes without explicit authorization.
- No migrations, `prisma db push`, database resets, destructive or database-writing tests, seed scripts, cleanup jobs, or production queries.
- No Compose/container lifecycle operations or deploys; read-only status checks only where explicitly allowed.
- Do not send WhatsApp messages or invoke APIs that create/change records.
- Never print secrets, tokens, passwords, full production records, or customer personal data. Record environment-variable names only.
- Do not commit, push, stage, reset, amend, rebase, stash, or discard changes.
- Preserve both local commits `b9e0a6e` and `db80e21`; do not alter commit history.
- Do not implement Conversation Continuity, modify questionnaire behavior, or change unrelated service paths.
- If database status, runtime causality, or deployment behavior cannot be verified safely, mark it **UNKNOWN/UNVERIFIED**.
- Do not claim comprehensive security, full regression coverage, manual testing, or deployment verification based on type/lint/build checks.

## Reporting

For each finding state severity, confidence, exact file/function/line if verified, observed behavior, evidence, security or regression impact, and minimal proposed remedy. Separate confirmed issues from theoretical concerns, and disclose which tests were skipped and why. Do not apply a proposed fix before findings are reported and the user authorizes the separate change.

## Documentation and snapshot policy

This directory is a dated snapshot. Update only these requested Markdown artifacts if the user asks for documentation updates; do not alter source or existing commits. `PROJECT_HANDOFF.md` is an older 2026-10-09 snapshot and should not override fresh checks.

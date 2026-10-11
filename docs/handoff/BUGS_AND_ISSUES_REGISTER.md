# Bugs and issues register

**Purpose:** Central index of defects, risks, caveats, and verification work discovered in repository reviews. This is a record, not authorization to fix or operate production.

**Last checked:** 2026-10-11 11:38 (+05:30). **Scope:** Current working tree and repository evidence for the Incomplete Conversation detail redesign, plus unresolved items in the existing project audit and operations documentation. **Supporting evidence:** [Technical details](BUGS_AND_ISSUES_DETAILS.md). **Continuation rules:** [Next steps and agent rules](NEXT_STEPS_AND_AGENT_RULES.md).

## Repository snapshot captured

- Branch `main`, `HEAD` `db80e21`; local `origin/main` is `b0baf7d`; `git rev-list --left-right --count origin/main...HEAD` returned `0 2`.
- Before creating this register, Git showed seven modified, unstaged application/test files and ten untracked `docs/handoff/*.md` files. No staged changes. The new register and technical-details file bring the untracked handoff document count to twelve.
- `git diff --check` passed before documentation edits. No commit/history operation was run.
- This is a dated local snapshot, not a live remote freshness claim. Recheck before later work; preserve all pre-existing changes.

## Status and provenance meanings

- **CONFIRMED** — the behavior or state was directly reproduced or established from current source/configuration.
- **NEEDS VERIFICATION** — there is a known question or limitation, but evidence needed to answer it safely is missing.
- **HISTORICAL** — a prior dated observation or report; it must not be presented as current behavior without a fresh check.
- **REPORTED** — supplied by the user or prior handoff and not independently established.
- **RESOLVED / HISTORICAL** — a former concern is superseded by later implementation or evidence; retained to prevent it being mistaken for a current issue.

Severity reflects demonstrated impact, not merely uncertainty. Confidence applies to the stated evidence, not to unverified root cause.

## Issue index

| ID | Title | Category | Severity / confidence | Status | Evidence label | Current disposition |
|---|---|---|---|---|---|---|
| BUG-001 | Malformed recognized answer can throw during detail decoding | bug / robustness | LOW / high | CONFIRMED | CURRENTLY VERIFIED | Synthetic JSON-shaped answer reproduced `TypeError`; normal-flow reachability unknown |
| COMP-001 | Detail endpoint retains raw conversation data | compatibility / privacy | Informational / high | CONFIRMED | CURRENTLY VERIFIED | Pre-existing response field; UI renders `decodedAnswers`, but authorized API clients still receive raw data |
| SEC-001 | Conversation access is admin-wide, not record-owner scoped | security / authorization | Informational / high | CURRENTLY VERIFIED | CURRENTLY VERIFIED | Protected admin route has no per-customer ownership check; consistent with inspected admin CRM model, but tenant isolation is not provided |
| TEST-001 | Admin integration suite can reset a database | testing / database safety | High operational risk / high | NEEDS VERIFICATION | UNKNOWN | Reset utility checks DB name, but current host isolation from production is unverified; do not run |
| OPS-001 | Production n8n container observed exited | deployment / operations | Unknown / high for snapshot | HISTORICAL | HISTORICAL | Read-only snapshot showed exit 0; cause and current task relevance unknown |
| OPS-002 | Production migration one-shot observed exited nonzero | deployment / database | Unknown / high for snapshot | HISTORICAL | HISTORICAL / UNKNOWN | Snapshot showed `backend-migrate` exit 1; actual applied migrations and cause unknown |
| OPS-003 | Deployed application revision not identified | deployment / verification | Unknown | NEEDS VERIFICATION | UNKNOWN / REPORTED | Docker status does not establish deployed image source revision |
| OPS-004 | Backup, schedule, restore, RPO/RTO not operationally verified | backup/recovery | Unknown | NEEDS VERIFICATION | UNKNOWN | Scripts/docs exist; no current successful production run or drill evidence |
| OPS-005 | n8n notification is best-effort and checked-in workflow ends in No-Op | integration / operational limitation | Informational / high | CONFIRMED in source; deployment unknown | CURRENTLY VERIFIED / UNKNOWN | Product decision accepts best-effort; workflow activation/effect is unverified |
| VERIFY-001 | Detail page responsive/browser behavior not independently verified | verification / regression | Unknown | NEEDS VERIFICATION | REPORTED / UNKNOWN | Prior user report is not fresh independent browser evidence |
| VERIFY-002 | Build, type-check, and lint results are historical | testing | Unknown | HISTORICAL | HISTORICAL | Prior implementation reports exist; not rerun for current audit |
| VERIFY-003 | No repository CI workflow evidence found | testing / verification | Informational / high | CONFIRMED for checked tree | CURRENTLY VERIFIED | No `.github/workflows/` files found; external CI configuration not checked |
| VERIFY-004 | Active provider and production environment values unknown | configuration / deployment | Unknown | NEEDS VERIFICATION | UNKNOWN | Variable names are documented; secret values intentionally not read |
| OPS-006 | AUD-010 production backup/recovery audit remains open | backup/recovery | Unknown | NEEDS VERIFICATION | HISTORICAL / UNKNOWN | Existing tracker defers actual VPS verification pending confirmed access |
| VERIFY-005 | AUD-014 phone-normalization review remains open | verification / compatibility | Unknown | NEEDS VERIFICATION | HISTORICAL / UNKNOWN | Historical simulator Lead data and edge cases have not been inspected |
| DOC-001 | Existing handoff snapshots contain stale Git/runtime state | documentation | Informational / high | CONFIRMED | CURRENTLY VERIFIED | New handoff files are dated snapshots; actual state must be rechecked |
| HIST-001 | 2026-09 continuity audit includes superseded architecture assumptions | documentation / historical | Informational / high | RESOLVED / HISTORICAL | HISTORICAL | Audit itself warns that one-Lead-per-Conversation guidance is obsolete |

## Priority order

1. Preserve all existing edits and local commits; make no Git-history changes.
2. If the user separately authorizes a code fix, address **BUG-001** with a pure decoder regression test and safe fallback behavior.
3. Keep **COMP-001** visible during any future API contract discussion; do not silently remove `data`.
4. Establish an explicitly isolated test database before any DB-backed test (**TEST-001**).
5. Resolve deployment/migration/backup questions only through specifically authorized, safe procedures (**OPS-001–OPS-004, OPS-006**).
6. Recheck UI, CI, provider configuration, phone normalization, and stale documentation only when relevant and permitted (**VERIFY-001–005, DOC-001**).

## Safety boundary

This register does not authorize code edits, test database operations, migrations, production reads, secret/log/customer-data inspection, container lifecycle commands, deployment, staging, commits, or pushes. See [details and safe investigation notes](BUGS_AND_ISSUES_DETAILS.md).

## Evidence access note

The supplied `DEFERRED_FIXES_AND_VERIFICATION_HANDOFF.md` was not present in the repository file search and was not otherwise accessible as a separate document in this workspace. Its absence is not evidence that its contents are empty; any unique findings in it remain unverified. Existing project handoff, audit tracker, `.github/copilot-instructions.md`, the ten prior `docs/handoff/` files, and relevant source/tests were cross-checked. The older Conversation Continuity audit is explicitly historical and superseded.

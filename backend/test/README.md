# Backend database tests

Database-backed tests and `npm test` require an explicit disposable test
database configuration. Set these values in `backend/.env.test` or explicitly
in the test process environment:

- `NODE_ENV=test`
- `TEST_DATABASE_TARGET_ENVIRONMENT=test` — required; the guard rejects a
  target declared as `production` or any other value
- `TEST_DATABASE_URL` — a PostgreSQL URL whose database name is
  `whatsapp_agent_test`
- `TEST_DATABASE_ALLOWED_HOSTS` — a comma-separated list of exact hostnames
  allowed for that URL; no wildcards are accepted
- `TEST_DATABASE_ALLOWED_PORT` — the explicit PostgreSQL port approved for that
  URL; the URL must include this port
- `TEST_DATABASE_ALLOWED_USER` — the exact database role in the URL
- `TEST_DATABASE_AUTHORIZED=true`
- `TEST_DATABASE_RESET_AUTHORIZED=true` before using the aggregate runner, which
  resets test tables before each test file and attempts a final reset afterward

The aggregate runner attempts final cleanup in a `finally` block after the test
loop, including when a test/reset fails or unexpected control flow throws. A
non-zero test/reset exit code is preserved if final cleanup also fails; cleanup
failure is reported separately. If tests pass but final cleanup fails, the
runner exits unsuccessfully. An unexpected runner exception also produces a
non-zero exit, while still attempting final cleanup.

The URL hostname, port, and role must match the explicitly configured
allowlists. PostgreSQL URL query parameters and fragments are rejected; configure
needed connection options outside the URL only if the guard is explicitly
extended to validate them.
For a local Docker database, list only the hostname used to reach the test
database from the test process (for example, a loopback host for a host-run test
or the configured database service name for a test container). For another
isolated test environment, configure its exact hostname and dedicated test role.
Do not copy production hostnames, roles, or URLs into this configuration.

The runner reads `TEST_DATABASE_URL`, never falls back to `DATABASE_URL`, and
passes the same validated URL to both the reset process and test subprocesses.
Database-backed test files also load the shared guard so direct test-file runs
validate the same configuration before their Prisma client is used.

These checks are defense in depth, not proof of physical isolation. A hostname
or role explicitly allowlisted here could still be misconfigured or point to a
shared/production server. Use a disposable database on an independently
verified isolated host and a role that cannot access production data. No
database-backed test should be run until those operational facts are confirmed.
`TEST_DATABASE_TARGET_ENVIRONMENT` is a configuration declaration, not
independent evidence of the server's actual environment or production access.

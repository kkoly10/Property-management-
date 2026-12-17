# Operator rental agreement queue

Workspace closure readiness links to `/app/agreements?view=open`. Open contains signing requests whose status is `open` and whose expiry is after the database check time. History contains closed and expired requests. The totals reflect the operator’s current property permissions across the selected workspace.

The queue orders by issue time descending and agreement ID ascending. Each page shows up to 20 exact agreement summaries. An operator can continue from an authorized agreement ID after that agreement moves to History. If the cursor is unavailable, the route links to the first page of the same view. Each row opens the existing agreement detail.

Apply migration `20261204022320` before serving the new queue where possible. During rollout, a missing paged RPC shows the authorized recent list with a notice that it can contain up to 100 requests. Exact totals appear after the paged RPC is available. The named signer inbox continues to use the existing participant query.

Run `node scripts/validate-operator-rental-agreement-queue-postgres.mjs` with PostgreSQL 17 binaries available. The test exercises the backlog, timestamp ties, expiry during pagination, closure count, and exact property and workspace scopes. Set `CRECY_TEST_POSTGRES_BIN` if the binaries are outside `PATH`.

For the browser test, build the connected application with `NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3241` and a disposable local Supabase stack with TOTP enabled. Set `CRECY_E2E_SUPABASE_ORIGIN` to its loopback API origin and `CRECY_AGREEMENT_QUEUE_E2E_DB_URL` to its loopback PostgreSQL connection. Run `pnpm exec playwright test --config=playwright.operator-agreement-queue-local.config.ts`. The test uses synthetic records and real local owner MFA and participant sign-in. [Native test](../../scripts/validate-operator-rental-agreement-queue-postgres.mjs) [Browser test](../../e2e-local/operator-agreement-queue.spec.ts)

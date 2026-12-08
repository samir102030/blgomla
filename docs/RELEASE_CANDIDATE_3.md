# Belgmla RC3 release gates

RC3 builds on RC2 at `b0c36224e5326dba85657e8be725fc19a8e22e6f`. Keep the
commits separated when preparing a production branch. RC3 Git deployments are
disabled in the linked Vercel projects.

| Release | Content | Gate |
| --- | --- | --- |
| Stability and dependencies | Mongo client lifecycle and readiness, rate limit window, Excel and GeoIP runtime packages, store comments | Verify Node 24, the unique rate-limit index, and the Atlas connection budget. Deploy on a branch with a comparable prior readiness baseline. Compare 503 rate and latency across the same traffic pattern. |
| SEO | Strict sitemap generation, two release guards for sitemap source and frontend API origin | Test against the equivalent staged catalogue before running the canonical production build. Check published URL count, robots, canonical tags and deleted or hidden products. Product document HTTP 404 remains open. |
| Catalogue search | Bounded references, nonbreaking spaces, long technical product titles | Compare IDs, counts and facets on the same dataset. MongoDB stays the default. The Meilisearch flag remains optional. |
| Payments | Signed raw requests, exact EGP amount and store-order binding | Hold provider rollout pending Sandbox. Reconcile existing Paymob orders with payment sessions opened before RC3. |
| AI and data proposals | Social model opt-in and existing staged enrichment workflow | Keep LLM providers disabled until paid evaluation is approved. Approve catalogue drafts in isolated review mode before considering any production write. |

## Staging

The three existing Vercel projects have Vercel Authentication enabled with
custom domains exempted. Existing preview scopes share sensitive production
configuration. Use branch-scoped Preview settings with verified isolation or new
protected projects under the current plan if project limits allow. Keep all
custom domains detached from staging. The same Git SHA must be used for both
deployments. Do not edit the production projects' shared values.

1. In Atlas, create an isolated test database named `belgmla_staging_rc3` on an
   authorized test cluster. Create a credential with access to that database
   only and configure network access for the staging backend. Use synthetic
   fixtures or the public catalogue snapshot. Verify the effective database
   name and authorization scope before any of the write tests.
2. Set `BELGMLA_DEPLOYMENT_ENV=staging`,
   `BELGMLA_STAGING_DB_NAME=belgmla_staging_rc3` and
   `STAGING_MONGO_URI` in the backend's isolated scope. The URI's database
   pathname must match. Use independently generated JWT access/refresh
   secrets. Set `BELGMLA_STAGING_FRONTEND_ORIGIN` to exactly the frontend HTTPS
   origin. Leave email, shipping, analytics providers, cron secrets, provider
   payments and LLM keys unset for the default rehearsal.
3. Set `BELGMLA_DEPLOYMENT_ENV=staging` and
   `BELGMLA_STAGING_API_ORIGIN` to the staging backend HTTPS origin in the
   frontend scope. Set `VITE_API_URL` to that origin followed by `/api`. If
   supplied, `SITEMAP_API_URL` must target the same staging API. Authorize the
   strict build to read only that protected backend. If protection requires a
   bypass mechanism, scope it to the trusted build and keep it out of browser
   bundles. Validate access to both frontend and API in the same browser
   session. Auth cookies are host-only and shared environment JWT keys are
   prohibited for staging.
4. Confirm Vercel deployment protection on both deployments, check the SHA
   from Vercel and the backend readiness payload, confirm staging robots
   disallows indexing, and verify that staging cannot proxy `/api` to
   production. Verify frontend CORS from the exact staging host and reject
   attempts from the public storefront.
5. Run the two fixture suites with Node 24 and a loopback Mongo replica set.
   Launch from a directory without a `.env` file. The tests create unique
   disposable databases.

   ```sh
   env -i PATH="$PATH" NODE_ENV=test node backend/test/mongoWarmRecovery.mjs 27039
   env -i PATH="$PATH" NODE_ENV=test node backend/test/localReleaseContracts.mjs 27039
   node --test backend/test/*.test.js frontend/scripts/*.test.mjs
   node backend/scripts/verifyTemplate.mjs
   ```

## Production observation and rollback

Vercel backend log events carry a per-process random ID, uptime and bounded
error categories. A warm network interruption should report readiness 503 and
liveness 200. Compare heartbeat failure, pool clearing and checkout timeouts
with Atlas connection usage, election events and network timestamps. Check
instance concurrency and max duration before changing pool size or timeouts.
Production's historical incident remains undiagnosed.

Take a read-only readiness sample, confirm database index and environment
checks, and validate the exact production build in staging first. Publish only
the approved package. If 503 or payment reconciliation errors regress, stop the
rollout and select the previous verified deployment for that project. Preserve
orders and catalogue records. Payment sessions in flight may need a manual
reconciliation report before failover or release.

## Google OAuth

Create a separate OAuth 2.0 **Web application** client in the staging Google
Cloud project. Configure the OAuth consent screen and any Test users. Under
Authorized JavaScript origins enter the exact staging frontend HTTPS origin,
without a path. The current GIS button returns an ID token to the application
popup callback and uses no redirect URI. Set the same staging client ID as
`VITE_GOOGLE_CLIENT_ID` in the staging frontend build and `GOOGLE_CLIENT_ID`
in the staging backend. A browser sign-in must return the verified ID token
with that audience, create or map only the staging account, and issue staging
cookies. Omit the frontend build variable to hide the unavailable button when
the owner approves that configuration change on the affected deployment.

## Payments and providers

Stripe test mode needs both the test API key and the test signing secret.
Paymob requires the matching sandbox account's credentials and HMAC secret.
Check a callback for every enabled integration with the provider's Sandbox.
Stripe and Paymob replays change the paid state once in the local tests. Paymob
callbacks must match a signed gateway order reference recorded when checkout
was started. RC2 Paymob sessions without a saved reference require assisted
reconciliation. Cancelled orders must go to reconciliation if the provider
reports a capture after cancellation. Tabby and Tamara still need independent
Sandbox verification of receipts and settlement amounts. Keep these methods
and live shipping off in the staging scope until verified.

A concurrent COD checkout test confirms that only one order can reserve the
last unit and that repeated cancellation restores it once. A dedicated checkout
request idempotency contract for duplicate submissions with enough stock
remains open, as does provider-led refund verification.

## AI and catalogue

The website consultant requires `SUPPORT_WEB_ENABLED=1` on the API and the
existing frontend flag. Social model providers additionally require
`SUPPORT_SOCIAL_MODEL_ENABLED=1`. For the zero-cost setup, omit these flags and
all LLM credentials. The deterministic support paths and human handoff remain
available. Mock tests exercise tool contracts and privacy boundaries and do
not measure provider answer quality.

The enrichment review remains draft-only. Compare the original value against
the live product in staging before approving. The existing application can
apply and revert groups with revision and conflict checks. Never upload the
whole snapshot to production in one action.

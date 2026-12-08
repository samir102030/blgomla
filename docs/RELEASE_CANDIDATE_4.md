# Belgmla RC4 controlled release

RC4 starts at RC3 `835f847e1ae0b3fe7b899c9db9c65ec67c527a53`. Review it against
`codex/belgmla-rc3`. The earlier draft PRs are #23 (RC1 → main) and #24 (RC2 →
RC1). RC3 is the parent branch of RC4. A production release branch should
contain only the approved commits in ancestry order. Do not merge successive
drafts into main and then cherry-pick those same changes again.

## Owner actions for hosted staging

The existing Vercel projects use Vercel Authentication, with exceptions for
custom domains. The current team reports a limit of zero custom environments.
Use branch-scoped built-in Preview settings. Keep the current production
values and domains. Git deployments for RC4 are deliberately disabled in all
three projects. Use an explicitly scoped Preview deployment only after the
settings and its protected origins have been verified.

1. [MongoDB Atlas](https://cloud.mongodb.com/) → staging project → **Database
   & Network Access** → **Database Users**. Create a user granted
   `readWrite` on `belgmla_staging_rc4` only. Configure **Network Access**
   for the approved staging runtime and check the DB pathname in the URI.
   Seed with public catalogue and synthetic accounts/orders only. Save
   credentials directly in the staging environment's secrets.
2. [Backend Preview environment variables](https://vercel.com/samirelhalafawy15-4109s-projects/blgomla-api/settings/environment-variables)
   → select Preview and branch `codex/belgmla-rc4`. Set
   `BELGMLA_DEPLOYMENT_ENV=staging`, `BELGMLA_STAGING_DB_NAME`,
   `STAGING_MONGO_URI`, `BELGMLA_STAGING_FRONTEND_ORIGIN` and optionally
   `BELGMLA_STAGING_INBOX_ORIGIN` to the exact protected HTTPS origins.
   Create unique `JWT_SECRET`, `JWT_REFRESH_SECRET` and, if applicable,
   `INBOX_SESSION_SECRET` for this scope. Keep LLM, production payment,
   shipping, mail and cron credentials out of the default staging run.
3. [Storefront Preview environment variables](https://vercel.com/samirelhalafawy15-4109s-projects/blgomla/settings/environment-variables)
   → set the staging flag, `BELGMLA_STAGING_API_ORIGIN`, `VITE_API_URL`
   and `SITEMAP_API_URL`. API URL variables end in `/api`. The server
   document check and sitemap build can consume a protected staging backend
   with `BELGMLA_STAGING_API_BYPASS` scoped only to trusted server/build
   requests. Keep it out of all `VITE_*` variables. Add
   `VITE_CATALOGUE_ENRICHMENT=1` only for a protected review rehearsal.
4. [Inbox Preview settings](https://vercel.com/samirelhalafawy15-4109s-projects/blgomla-op3l/settings/environment-variables):
   keep production rewrites disabled on Preview hosts. If testing the full
   Inbox browser, arrange an isolated same-origin staging proxy to
   `/api/social-inbox` on the staged backend. The Inbox authentication cookie
   is secure, host-only and SameSite=Strict. Give it a synthetic owner and
   allowed staging origin. Confirm the deployment is protected and has no
   public domain alias.
5. Verify that the frontend and backend publish the same RC4 SHA, that
   `/api/v1/ready` returns real Mongo readiness, that the effective name and
   database user permission scope match staging, and that requests from
   production origins are rejected. Check read/write paths under synthetic
   identities only. The local HTTPS rehearsal and provider mocks are not a
   substitute for this hosted gate.

## Checkout and payment migration

- Provision the `checkout_attempts` collection on the target MongoDB
  deployment during the rehearsal. The default unique `_id` index is the
  claim. A bound attempt and its order commit in the same transaction.
  Keep claims through fallbacks and rollbacks; do not delete them while
  customers may retry. Release the API before the new frontend and exercise
  both the old headerless and new keyed request contracts.
- A browser keeps an unresolved attempt per tab and per account in session
  storage. A replay shows the existing order. If its payment status is
  unresolved, confirm the provider session before requesting a new one.
- Before any online payment rollout, export minimal order records and
  provider sessions/events as a redacted JSON snapshot. Run
  `node backend/scripts/paymentReconciliationDryRun.mjs snapshot.json`.
  The command reads JSON and writes its findings to stdout. Reconcile
  captures pending in the shop, expired or cancelled orders, duplicate
  notifications and Paymob sessions started before RC3 with no saved
  provider order reference. There is no live data import or automatic change.
- Stripe Sandbox needs `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
  Paymob Sandbox needs distinct test `PAYMOB_API_KEY`, `PAYMOB_HMAC_SECRET`,
  `PAYMOB_INTEGRATION_ID`, `PAYMOB_IFRAME_ID` and any separately tested
  installment integration. Verify each provider's pending and cancelled
  order behavior with official sandbox credentials.
- Tabby needs `TABBY_SECRET_KEY`, `TABBY_MERCHANT_CODE`, designated test
  `TABBY_BASE_URL` and the configured sandbox callback signing secret.
  Tamara needs `TAMARA_API_TOKEN`, `TAMARA_NOTIFICATION_TOKEN` and its
  correct Sandbox `TAMARA_BASE_URL`. Accurate needs `ACCURATE_API_URL`,
  `ACCURATE_USERNAME`, `ACCURATE_PASSWORD`, mappings and a test service ID.
  Keep these integrations out of the controlled launch until verified.
- Google OAuth needs a dedicated Web application client with the exact
  test JavaScript origin and matching `VITE_GOOGLE_CLIENT_ID` /
  `GOOGLE_CLIENT_ID`. Keep the setting off until the Google consent and
  callback have been tested with a designated account.

## Release and rollback

| Group | Gate | Rollback |
| --- | --- | --- |
| A · Mongo, security, rate limit | Conditional GO after hosted readiness soak, Atlas capacity check and expiry/index verification | Restore the previous verified backend deployment. Preserve transactional checkout attempts. Review Atlas connection and topology events against the per-instance logs. |
| B · Storefront and SEO | Conditional GO after verified function packaging, complete sitemap and all document status checks in hosted Preview | Revert this frontend revision to the last verified sitemap and routing. Preserve the previous sitemap in release artifacts. |
| C · Search | NO GO for shipping the index prototype | No production migration. MongoDB remains the default. Keep the current regex path and measure an equivalent full-search plan before switching. |
| D · Admin, Vendor and API | Conditional GO after hosted permission and provider-free functional checks | Restore the previous backend dispatch/configuration and retain legitimate records created by users. |
| E · Checkout and payment | Conditional GO for keyed checkout and COD after staging; NO GO for unverified providers | Revert the frontend first and keep the idempotent backend available to resolve in-flight attempts. Reconcile pending captures before changing any gateway wiring. |
| F · Catalogue data | NO GO for bulk apply | Review deliberately small cohorts, and keep the stored pre-values and batch revision needed for rollback. |
| G · Social and AI | Conditional GO only for the isolated Inbox after origin/cookie confirmation; NO GO for paid or live provider rollout | Disable channel flags and restore the previous Inbox deployment before changing webhook credentials. Preserve the message ledger. |

Use the existing stable traffic baseline. Stop rollout on a new sustained 503
increase, a false 404 for a published product, a checkout/stock mismatch, a
duplicate capture or shipment, or a cross-origin/authorization regression.
Compare the same routes and observation window. Escalate to the owner before
changing production pool size, raising a platform limit, enabling chargeable
features or merging anything into main. An approved resource envelope is
required before any sustained staging load test.

# Belgmla RC2 deployment, security and rollback

The branch consolidates the storefront facet/performance work, exact product references in price and availability questions, Arabic CSV enrichment as review drafts with revision conflicts and rollback, a redacted status page, staging isolation guards and Stripe/Paymob reconciliation checks.

## Staging and configuration

Use dedicated staging front and back projects. RC2 disables automatic Vercel deployment for its branch; use a manually scoped Preview deployment in the isolated projects. RC1 automatic previews shared some environment variable scopes with Production, so they are not validated staging. Replace the inherited production API rewrite in the staging project. Use dedicated origins, credentials and test accounts.

For API Preview use `BELGMLA_DEPLOYMENT_ENV=staging`, `BELGMLA_STAGING_DB_NAME=belgmla_staging` and `STAGING_MONGO_URI` pointing to that replica-set database. Its user may access only that database. Set `CLIENT_URL` to the exact staging frontend origin and verify credentialed CORS and session cookies using the staged domains.

Set `BELGMLA_DEPLOYMENT_ENV=staging`, `BELGMLA_STAGING_API_ORIGIN=https://api.staging.example.com` and `VITE_API_URL=https://api.staging.example.com/api` for the staging frontend. Provide `VITE_RELEASE_VERSION`, `VITE_GIT_SHA` and `BELGMLA_DEPLOYED_AT` for status metadata. All credentials go into secret settings; leave real messaging and billing disabled.

No destructive data migration is required. Existing drafts are revision 1. CSV imports accept up to 1,000 entries and 512 KiB in UTF-8 with headers `productId,field,value,source`. The import forms review drafts of up to 30 entries. Supported edit fields are Arabic names, SEO titles and descriptions. Additional queues identify missing data; product specifications require trusted source documents.

If enabled, the runtime log flag emits only request time, status, duration and cold-start indicator. Run `node backend/scripts/aggregateRuntimeMetrics.mjs instance-1.log instance-2.log` on collected logs. Persistent central collection requires staging and production log access.

## Release and rollback

Before writes, prove the staged SHAs and isolated database and provider credentials. Validate browser Google sign-in/account linking, Stripe and Paymob sandbox settlements, retries and refunds, and Accurate shipping sandbox. Verify prices, order ownership, sitemap/metadata and the real HTTP status of deleted/unknown products. Confirm readiness across cold/warm starts and repeat provider-level backup restoration.

After resource limits are approved run sustained Staging load, starting at 10 concurrent sessions. Stop escalation on 1% 5xx over 30 seconds, p95 over two seconds for 60 seconds, database pool exhaustion or an agreed CPU/RAM threshold. Test 25, 50 and 100 only after the previous level stabilizes. Do not load test Production.

Roll back frontend and API together to the last verified deployment if there is a release regression. MongoDB remains the default; keep Meilisearch and the assistant disabled until approved. A production data restore requires separate approval; reconcile affected payment orders before operator actions.

Still awaiting business decisions: commission basis, payout interval/hold, refund and return shipping responsibilities, single customer order versus vendor sub-orders, promotion funding/stacking, and which customer fields vendors may access. The current checkout creates separate vendor orders.

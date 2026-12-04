# Release handoff: AI replies and inquiry protection

This is the handoff for the AI replies and inquiry protection release. For a new installation or the latest deployment steps, use the [deployment guide](README.md).

This change combines the tested AI reply and intake-protection work with the latest main, including Reece's KPI updates. Reece owns the next Sydney deployment; no AWS or RDS changes were performed while preparing this push.

## Apply these two new migrations before deploying the new application

Run as the database owner against the intended Sydney database, after confirming a current backup and the existing application-role grants:

1. `database/ai-replies.sql`
2. `database/inquiry-submission-protection.sql`

Both are additive and safe to rerun. They create `public.ai_reply_context` and `public.inquiry_submission`. The new code needs these tables: do not deploy it before the migrations succeed. Existing prerequisites are `site-integration.sql`, `admin-visits.sql`, `admin-crm.sql`, and `ai-triage.sql`; the current team code also uses `university-inquiries.sql`. Verify existing migrations; do not rerun `schema.sql` on the live database.

## Deployment settings and packaging

- Preserve the existing Gemini secret references, `SRCA_AI_ENABLED`, and remaining `SRCA_AI_BUDGET_USD` allowance. Replies and classification share the same durable budget and hourly allowance. No new key, secret, or budget reset is needed.
- Preserve the existing database, session, Cognito, SES, and canonical-origin settings. No new AWS resource is required by these changes.
- Package from a fresh pull of main. Keep `server.js`, `package.json`, `.ebextensions/https.config`, and
  `.platform/nginx/conf.d/srca-upload-limit.conf` at the ZIP root. Apply
  `database/staff-record-management.sql` as the database owner before deploying the staff management features. Exclude `.git`, local `.env` files, and `node_modules`; install from the committed lockfile. Validate the ZIP before uploading.
- Deploy one agreed application version. Do not overlap another environment update.

## What is implemented

- CRM inquiry → **AI draft replies for staff review**. Staff prepare anonymized instructions, edit and approve/reject a first reply, then copy or open the approved text in their email application. The app does not send the reply or mark it answered. Changed inquiries/recipients invalidate stale drafts.
- Both public inquiry forms use mail-independent IP/email limits and durable submission receipts. Concurrent retries do not duplicate inquiries or notifications. Identical new-form requests are matched for ten minutes. Different follow-up messages remain separate inquiries under the same normalized contact email.
- Rate-limit cleanup runs independently of the mail worker.

## Classification review and CRM assignment fix

The production classification page now uses a responsive, readable comparison of
current CRM values and staff-reviewed choices. Approval applies type, pillars and
owner atomically, preserving unrelated source details, status and review history.
Existing approvals offer an explicit apply action without another AI call; they
are never bulk-applied. Owner changes use the existing assignment-notification
outbox. The app records fit/spam as review assessments only. Empty-pillar choices
retain existing CRM pillars, and incompatible type changes fail without clearing
giving-range or university data. No new migration, credential, AWS resource or
permission grant is needed. Keep the existing CRM/triage tables and grants.

`docs/prototypes/ai-classification-review/` remains the earlier fictional concept;
the registered production page is `ai-triage-pages.js` with `public/ai-triage.css`.
The cancelled automatic-redaction work is still excluded.

## Validation and acceptance

Local regressions, real restricted-role PostgreSQL transactions, concurrent public submissions, complete local HTTP-to-database intake, shared AI limits, human approval, stale drafts, and absence of automatic reply sending were tested. Re-run the suite after any further main changes. Local tests use fictional data and mocked Gemini; they make no live provider-quality or Sydney-acceptance claim.

After deployment, check Ready/Green, the active version, HTTPS and HTTP redirection. Using fictional data and an authorized staff session, verify intake/retry behavior, owner notification behavior, classification availability, reply generation, approval and manual email handoff. Live Gemini tests must stay within the remaining approved budget. Do not send test email to real donors.

Keep submission receipt handling if rolling back other features: older code cannot recognize alias form keys. Retain additive tables/history; pause public intake if a compatible rollback is not ready.

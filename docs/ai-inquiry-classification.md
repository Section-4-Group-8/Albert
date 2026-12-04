# AI inquiry classification

The staff CRM now links each inquiry to `/admin/inquiries/:id/triage`.
Administrators can generate a suggestion, correct it, approve it, or reject it.
The existing `crm.manage` policy remains admin-only. Other roles and anonymous
users cannot access the page or submit its write routes. All writes require CSRF.

## Behavior and scope

Suggestions cover inquiry type (donor, funder, university, business,
volunteer_mentor, other), applicable SRCA pillars (none for spam/uncategorized requests), potential program fit
(high/medium/low/unknown), suspected spam, and an eligible staff owner.
Program fit is about the proposed contribution, not personal worth or wealth.
Owner selection is informed only by role and open-record workload, not expertise.

The first release is **staff initiated**, not automatic raw-inquiry processing.
Staff prepare an anonymized summary, then explicitly confirm that it has no
personal or beneficiary information. Email addresses, URLs, and obvious phone
numbers are rejected. This is a screening aid, not a complete PII detector:
names, locations, private circumstances, or indirect identifiers must be removed
by the reviewer. No photos, attachments, contact records, staff names/emails, or
raw inquiry text are automatically sent to Google. Gemini receives only that
summary and neutral owner IDs, roles, and open-record counts. Free-tier Google
API content may be used for product improvement; see provider terms before use.

The provider response is validated against fixed choices. No response text is
executed or rendered as HTML. External text is explicitly treated as untrusted
in the prompt. Pending suggestions never change an inquiry or send anything.
**Approve & update CRM** saves the human’s accepted classification and applies
its type, selected pillars and owner in the same transaction. It preserves message,
contact details, support types, status and university/giving-range details. If a
new type conflicts with those existing details, approval fails safely and explains
how to resolve it in CRM; no field is silently cleared. With no selected pillar,
the existing CRM pillars are retained to satisfy its minimum-pillar rule, while
history records the no-pillar assessment. Program fit and spam stay review-only;
classification does not archive, delete, close or publish anything.

Owner assignment updates `crm_record.owner_id`, so all linked inquiries show the
same owner. An actual owner change cancels obsolete pending assignment notices
and queues the existing standard owner notification. It never sends a donor reply.
History shows staff email labels, readable classifications, the original model
suggestion and the actual applied choices. Application receipts include the human
actor, before/after fields and whether existing pillars were retained.

Previously approved reviews are **not applied automatically**. They show “Review
saved · CRM not updated” and an explicit **Apply reviewed choices to CRM** action.
This uses the existing suggestion without another Gemini call or quota reservation.
It preserves the original review and records a separate application receipt.
Applications use the same admin-only permission, CSRF, active-owner validation,
source check and record locks as new approvals. A duplicate or stale application
fails safely. No database migration or additional permission grant is required;
existing base, CRM and triage grants are sufficient.

History shows the original suggestion and the accepted result. Source hashes
reject a generation/review if inquiry text, relevant labels, owner, or CRM status
changed. Inquiry/CRM row locks plus a draft lock serialize concurrent review and
application. Rejected suggestions never change CRM fields or ownership.
A deactivated suggested owner can be replaced with another currently eligible
owner during review. Rejection remains available when a draft is stale.

## Provider, secrets, limits, and outages

Provider: Google Gemini API, pinned `gemini-3.5-flash-lite`, `generateContent`.

Required server-only settings:

- `GEMINI_API_KEY`: use the team's approved secret mechanism; never Git/browser JS.
- `SRCA_AI_ENABLED=true`: omitted/false disables calls.
- `SRCA_AI_BUDGET_USD` is a legacy setting and is no longer enforced.
  On December 4, Luke approved removing the application spending cap and
  five-attempts-per-hour restriction, accepting ongoing Gemini charges.

Per request: summary <=1600 characters, encoded provider request <=20000 bytes,
output <=700 tokens, minimal thinking, 15-second timeout, no tools, grounding,
images, cached content, automatic retries, or redirect following.
Each call still records an attempt, including failures, in the existing database
history. Classification, reply drafts and newsletters no longer have an app-level
hourly or cumulative spending cap. Google project quotas and billing still apply.
Use provider billing controls to manage costs; set `SRCA_AI_ENABLED=false` to
stop app AI calls. Existing attempt history is retained without deletion/reset.

Standard text prices checked December 2, 2026: $0.30 per million input tokens and
$2.50 per million output/thinking tokens. Recheck pricing before production use
or model changes. The separate evaluation runner retains its own request cap;
this change removes runtime limits only. Actual token estimates are in
the evaluation report; free quota can reduce actual billed cost. Tax and unrelated
account activity are not included. No AWS resources are created by this feature.

If disabled, rate limited, refused, malformed, timed out, or unavailable, a safe
message directs staff to manual CRM classification. The prepared summary is
preserved in the response; the privacy checkbox must be reviewed again. No
provider error body, key, raw summary, or personal data is written to app logs.

## Database and deployment

Apply as database owner, first in an isolated test database:

1. For a new database only, `schema.sql`, `site-integration.sql`, `admin-visits.sql`.
2. `admin-crm.sql` (existing CRM prerequisites), reference `seed.sql`.
3. `ai-triage.sql` (two additive tables, indexes, and explicit app-role grants).

Do not rerun the base schema on an existing RDS database. The new migration was
not applied to RDS in this work. Review actual existing grants and membership
before using a restricted login. Tests exercise a NOLOGIN role with only the
migration grants plus existing inquiry read/sequence grants.

Keep AI disabled until migration, secrets, privacy review, and billing approval
are verified. Use existing authorized admin sessions for HTTPS acceptance. No
security access or AWS settings were changed by this implementation.

Rollback: disable `SRCA_AI_ENABLED`, then redeploy the prior reviewed bundle.
Retain additive tables and review/audit history. There is no destructive down
migration. Confirm a usable database backup before any production migration.

## Validation and evaluation

`node --test` runs provider-contract/privacy/XSS tests and actual signed-session,
role and CSRF guards using isolated fake feature data. Local database tests run
with `SRCA_LOCAL_DB_TEST=1 node --test test/local-ai-triage.test.js`; they use only
`/tmp` port 5431, a new temporary database, and a temporary NOLOGIN role, and clean
up both. They test real migrations/grants, persisted drafts, exact approvals,
overrides, concurrent reviewers, stale source, quotas, and failure isolation.

`evaluation/triage-inquiries.json` contains 30 fictional inquiries with labels
fixed before inference, five per inquiry type, including multi-pillar and spam
examples. These are developer-created labels, not independent client labels.
`evaluation/run-triage.js` makes 30 initial requests, stops on first error, and
refuses to overwrite existing results. Explicit resume can retry failed/missing
cases, with a durable maximum of 40 total requests ($0.40 reserved). Previous
failed attempts remain in the report; completed cases are never rerun. Approval and a private key-file path
outside the repository are required. The key file must be removed by its caller.
No RDS connection is made. Reports include per-case predictions, token counts,
exact type/pillar/spam scores, and failures. Owner/value are qualitative and
require staff judgment, so they are not presented as validated accuracy metrics.
A small balanced synthetic set does not establish production accuracy.

References:
- Brief pages 4–5: human-reviewed triage, privacy, service/cost/outage disclosure,
  logged overrides, and at least 30 real/realistic inquiry evaluations.
- https://aistudio.google.com/docs/models/gemini-3.5-flash-lite
- https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite
- https://aistudio.google.com/docs/api-key


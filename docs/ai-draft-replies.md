# AI draft replies for staff review

Implements the brief's first-reply drafting workflow (page 4). This work was built
and tested locally. Deployment and all AWS changes are on hold while Reece deploys.
The cancelled redacted-inquiry draft work is not included.

## Staff workflow

1. In CRM, open an inquiry and choose **AI draft replies for staff review**.
2. Provide a 15–1,600-character anonymized request and reply instructions. Review
   the instructions for personal and beneficiary details and explicitly check
   the privacy confirmation. Raw inquiries, contact records and attachments are
   not automatically sent to Gemini.
3. Generate a draft. Review the subject and message for accuracy, tone, personal
   details and commitments. Edit and approve it, or reject it. Approval records
   the actual staff-approved text and any edits alongside the original output.
4. Choose **Prepare approved email**. Copy the reviewed text or choose **Open
   email draft** to open the staff member's email application with the current
   inquiry recipient and approved subject/body. Verify and send it there.
5. After actual sending, update CRM using its existing response tracking.

There is no automatic sending, SES call, email outbox entry, delivery claim or
automatic answered status. Opening an email application cannot prove delivery.
An email application must be configured; copyable approved text is also provided.
The email link can contain the contact address and approved reply; it is offered
only to authorized staff after approval. That link is not sent to the AI service.

This uses the existing admin-only CRM permission, live staff-role checks and
signed staff sessions. Other roles and anonymous users cannot read drafts,
generate, review or prepare an email. Every write requires CSRF. Pages are
non-cacheable through the existing staff middleware.

## Privacy, provider and limits

The current classification privacy workflow is retained. Staff must anonymize
instructions, including names, informal locations and private circumstances that
simple screening cannot identify. Common emails, links and phone numbers are
rejected before any provider call. The privacy checkbox is never preselected,
and must be reconfirmed after a generation error.

Gemini receives only the reviewed brief and fixed SRCA organization facts.
Contact addresses are read only for recipient validation/email handoff. No
photos, attachments or beneficiary records are included. As disclosed on the
screen, free-tier provider content may be used for model improvement.

The provider is the existing server-side Gemini integration, pinned to
gemini-3.5-flash-lite. Instructions explicitly prohibit invented facts, promises
of funding/acceptance, donation instructions, personal details, links and tools.
These are model instructions, not a factual guarantee; human review is required.
The subject/body are validated for structure, bounds, control characters and HTML.
Provider contact details/links are rejected. Text is always HTML-escaped.

Replies use the existing GEMINI_API_KEY and SRCA_AI_ENABLED. Luke approved ongoing
charges on December 4: the app's five-attempt hourly limit and cumulative spending
cap are removed for classification, reply drafts and newsletters. The legacy
SRCA_AI_BUDGET_USD setting is ignored. Attempts, including failures, remain in
ai_triage_attempt for history. Provider quotas/billing still apply; disabling the
AI feature flag stops new app AI requests.
There are no automatic retries. Requests are limited to 20,000 encoded bytes,
1,000 output tokens, minimal thinking and a 15-second timeout; redirects are refused.

Disabled, refused, malformed, unavailable and timed-out requests show a safe
manual-reply fallback. No draft is stored for a failed generation. No key,
provider error body, brief, recipient or reply content is written to app logs.
Edited form text is retained after validation errors.

## Database, audit and deployment handoff

Apply database/ai-replies.sql as the database owner after the current
database/ai-triage.sql migration. It creates one additive context table containing
the source fingerprint and structured subject/body, and grants SELECT/INSERT
on that table to the existing app group. It is safe to run again. It does not
change inquiries or create a login, secret or AWS resource.

The existing ai_draft table stores reply drafts. ai_draft_review stores original
and accepted versions, reviewer identity, decision and approved body. Events
ai.reply.generated/approved/edited/rejected record the actor and draft ID.
Generation and approval compare the inquiry/CRM source and recipient fingerprint.
Changed or archived inquiries cannot silently receive an old draft; changed
recipients block both pending approval and already approved email handoff.
Draft locking and the existing inquiry lock serialize concurrent reviewers.
Reply/triage routes cannot review each other's draft kinds.

Before a later release: confirm Reece is finished, inspect the latest main and
running Sydney version, merge/retest any teammate changes, confirm a usable
database backup, apply the additive migration, and deploy a validated bundle with
.ebextensions included. Reuse existing secret references and the remaining
approved budget. Then verify with an authorized staff session and fictional data.
No live service quality or Sydney acceptance is claimed by the local tests.

Rollback: deploy the previous reviewed application bundle. Retain the additive
context table and review history. The existing AI feature flag can disable
provider calls for both classification and replies; approved drafts remain
available for staff review. No destructive down migration is provided.

## Local validation

node --test covers provider request boundaries, validation, error handling, page
escaping, form behavior, current-role enforcement, CSRF and approved email handoff
using fictional fixtures and mocked Gemini responses.

SRCA_LOCAL_DB_TEST=1 node --test test/local-ai-replies.test.js
test/local-ai-triage.test.js exercises real migrations and restricted-role SQL
against disposable databases on the existing local PostgreSQL /tmp port 5431.
It verifies approval/edits/rejection, stale recipient protection, concurrent
review, shared classification/reply limits, audit history and absence of mail or
response-tracking writes. Only those test databases and roles are removed.

Local tests incur no Gemini usage. The existing classification evaluation of
30 inquiries is separate; it is not an accuracy evaluation of generated replies.


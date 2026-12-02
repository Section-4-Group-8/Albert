# Inquiry spam and duplicate submission protection

Implements the brief's page 3 requirements for spam protection, rate limiting and
matching repeat submitters to one contact by email. This work is local only.
No AWS setting, RDS data, secret, Gemini allowance or deployment has been changed.

## Behavior

- A nonempty hidden website field quietly suppresses a bot submission, without
  starting a database transaction or queueing email. The public handler retains
  its normal received redirect so the trap does not reveal itself.
- The existing same-origin and Sec-Fetch-Site checks reject unrelated websites
  before any database work. Requests without an Origin header remain supported
  for clients that omit it; these checks alone are not complete bot prevention.
- Valid intake is limited to 20 requests/hour/IP and 5/hour/normalized email.
  These limits now work even when CRM_MAIL_FROM is unset. Expired limit cleanup
  is started independently of the mail worker.
- A form has a UUID submission key. New accepted submissions have an immutable
  server-computed SHA-256 request fingerprint and a receipt pointing to the saved
  inquiry. Concurrent retries and uppercase/lowercase UUID variants resolve to
  the same receipt. An exact replay succeeds without consuming another limit
  slot, inserting data or queueing another email.
- Reusing a recorded key with edited details returns a clear 409 conflict,
  asking the visitor to reload the form. It does not silently discard the edits.
- Identical submissions from freshly loaded forms within ten minutes resolve to
  one non-archived inquiry. Each new key gets its own receipt for durable later
  retries; it consumes one intake limit slot, but sends no new notification.
  The ten-minute window is based on the original inquiry's submission time.
- A new form with a different message can create a follow-up inquiry. Repeat
  email addresses are trimmed/lowercased and matched to one contact; concurrent
  follow-ups also share the current CRM record through the existing contact lock.
  Provider-specific aliases, such as plus-addresses, are not guessed or merged.
- After ten minutes an identical request on a new form may be a legitimate new
  inquiry. Archived inquiries are not silently revived by duplicate matching.

Fingerprint fields are the validated request fields and source path. Email case,
selection order, duplicate checkbox values and line-ending differences are
canonicalized. Different names, instructions, project choices or messages remain
distinct. The fingerprint is not logged and is not a claim of anonymization.
The receipts add no plaintext contact fields.

Older form keys without a receipt retain safe retry handling using the original
email, source path and message. Full fingerprint validation is available only
for submissions recorded after this release; existing inquiries are not rewritten.

Limits count requests that commit successfully, including duplicate requests with
new form keys. Filled bot traps and basic validation failures do not count.
A failed transaction rolls back its limit changes. A 429 includes Retry-After,
and error responses do not echo submitted data. Shared networks can encounter
the existing per-IP cap; review real traffic before changing these limits.

No AI call is needed for these protections. The separate, staff-reviewed AI spam
suggestion remains a suggestion; it does not automatically delete inquiries.

## Database and notification integrity

Apply database/inquiry-submission-protection.sql as owner after
site-integration.sql and admin-crm.sql. The current team code also uses the
existing university-inquiries.sql migration for project inquiries and receipt
text; verify that prerequisite before the eventual release.

The additive inquiry_submission table has a UUID primary key, request hash,
inquiry foreign key and creation timestamp, with a fingerprint index. Only
SELECT/INSERT is granted to the existing application group. No login or secret
is created. The migration is safe to rerun. Receipts follow the inquiry lifecycle
and cascade only if an inquiry is actually deleted; normal CRM archiving retains
them and their retry protection.

Submission keys and fingerprints are serialized with transaction-scoped advisory
locks. Rate counters, contact/CRM lookup, inquiry, checkbox selections, receipt
and notification queue entries commit together. A late error rolls back all of
them. Identical retries do not queue duplicate acknowledgments or owner notices.
Notification delivery and SES configuration are separate from intake protection.

## Local evidence and deployment hold

The full Node test suite exercises the real HTTP handler's hidden trap, origin
rejections, email-disabled limiter, safe 409/429 handling, Retry-After and rollback.
The isolated PostgreSQL tests apply migrations twice, use a restricted NOLOGIN
application role, and exercise concurrent requests with real transactions.
They include the complete local GET-form → POST → restricted database flow,
fresh-form duplicates, expired windows, per-email/IP caps, repeat-contact
matching, university receipts, archived records and notification deduplication.
Existing AI classification and reply PostgreSQL suites are also run.

Tests use fictional data on local PostgreSQL /tmp port 5431. Their own disposable
databases/roles are removed afterward. No mail worker, SES API or Gemini request
is started. Results are recorded in the project evidence directory.

Deployment remains on hold until Reece is confirmed finished. Then reconcile
latest main, inspect Sydney's active version, confirm backup/grants, apply the
additive migrations and deploy one validated combined release. Test an authorized
staff workflow and fictional public submissions over HTTPS after deployment.

Rollback requires care: intake accepted by this release can have multiple keys
pointing to one inquiry, which older code cannot recognize. Keep the new receipt
check when rolling back other features, or temporarily disable public intake
while preparing a compatible rollback. Retain receipt data and review history;
no destructive down migration is supplied.

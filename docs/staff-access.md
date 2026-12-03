# Staff access handoff

## Current implementation

Staff sign in through Cognito. The app matches the signed identity and verified
email to an active database account on each request. Access and role changes
apply to existing online sessions. Password recovery also invalidates earlier
authentication times. The field app has a separate session and retains users'
own locally cached records for offline work.

## Enforced permissions

| Action | Admin | Editor | Viewer | Field Staff |
| --- | --- | --- | --- | --- |
| Admin portal and CRM | Full | Read and edit | Read only | Denied |
| Field app visits | All visits | Denied | Denied | Own visit history and editing |
| Visit approval | Yes | Yes | Denied | Denied |
| Visit photos | Yes | Yes | Yes | Own visit uploads |
| Contact details and consent records | Yes | Yes | Denied | Own consent capture in the field |
| Merge or restore CRM records | Yes | Yes | Denied | Denied |
| Delete or archive server records, withdraw photos, or unpublish content | Yes | Denied | Denied | Denied |
| Edit and publish website content | Yes | Yes | Denied | Denied |
| Score applications and enter progress reports | Yes | Yes | Denied | Denied |
| Edit posted problems or rubrics, decide applications, and manage funding | Yes | Denied | Denied | Denied |
| Manage users, export CSV, or use AI-assisted CRM actions | Yes | Denied | Denied | Denied |

The server checks permissions even when a request bypasses the interface.
Protected writes require a CSRF token from the active session. Field staff
can edit eligible versions of their own visits. Archived visits remain visible
as read-only history.

## Related work and limits

- Anders's [secure staff login card](https://trello.com/c/J3M5bDtF) was still in
  Sprint Backlog, with no completion evidence on the card, when checked on
  December 1. Sign-in code exists in main, but that does not prove a successful
  deployed Cognito login or MFA challenge. No open pull requests were returned
  by the repository check. Local/unpushed work cannot be assessed.
- [Luke's RBAC card](https://trello.com/c/piSfL53W) covers this shared permission
  policy and enforcement. Keep it in review until merged, deployed, and tested
  with real authorized accounts.
- The CRM uses the existing staff session and active `public` database schema.
  `crm.manage` gates full CRM editing, and `crm.export` gates CSV downloads.
  `records.manage` gates record selection and merge, and `content.edit` gates PDF uploads.
  See [CRM setup](../CRM-setup.md) for the database migration.
- The staff home page lists open inquiries after five complete weekdays in
  Solomon Islands time without a recorded staff reply. Editors see only inquiries
  assigned to them. Apply
  [admin-inquiry-followup.sql](../database/admin-inquiry-followup.sql) as the
  database owner to grant the restricted app role read access to reply records.
- MFA must be required and tested in the staff Cognito pool. The account workflow requires the Cognito and SES permissions documented in the README.
- The separate restricted application database login remains deferred. This
  application policy does not make the current database connection least privilege.

## Validation and review

Run `npm ci --ignore-scripts` and `npm test` with Node 22+ (verified on Node 24).
Tests use the actual Express route, signed-cookie, session, and authentication
middleware with isolated fake PostgreSQL/session storage and feature data. They
cover admin/editor/viewer/field-staff reads and writes, direct POST attempts,
CSRF denial, invalid signatures, unknown roles, expired/malformed session expiry,
role demotion, inactive accounts, email mismatch, field ownership scope, and
read-only page controls. They do not authenticate against Cognito or connect to RDS.

Before marking the card fully done:

1. Review the editor/field-staff distinction and university financial restrictions
   with the team; merge this branch after review.
2. Apply the inquiry follow-up grant, then deploy the reviewed commit to Sydney
   with the existing Cognito/session settings.
3. Use existing authorized test accounts for each role. Complete staff MFA and
   repeat the route matrix over HTTPS. Test deactivation and demotion while a
   session is open. Do not share passwords or signed cookies in evidence.
4. Verify actual field-account ownership with two different recorders and confirm
   denied writes leave the database unchanged. Record the version and results.
5. Coordinate CMS/CRM/export guards as those separate features are integrated.

Related cards: [Anders's dashboard](https://trello.com/c/5ZHGn3bh),
[visit review](https://trello.com/c/BYNAukr3),
[admin-only CSV exports](https://trello.com/c/KrqzQxRN),
[Isaac's CRM](https://trello.com/c/oSoDucg9),
[Luke's CMS](https://trello.com/c/Pjh0Zgta).

References:
- INTEX brief, admin site and security requirements (pages 3 and 5).
- [Express middleware](https://expressjs.com/en/guide/using-middleware/).
- [Cognito MFA](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-mfa.html).

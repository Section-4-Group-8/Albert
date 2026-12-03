# Staff access handoff

## Current implementation

Based on `main` commit `e42fde1` (Created admin dashboard). Reviewed December 1,
2026 against the project brief: page 3 requires admin/editor/viewer staff roles,
admin-only CRM CSV exports, and publishing by editor/admin; page 5 requires
role-based access and MFA. The existing fourth role, `field_staff`, is retained
as a separate restricted role so existing field accounts are not silently
converted into office editors.

The shared policy is `staff-permissions.js`. Authentication remains in
`project-auth.js`: staff Cognito sign-in, signature/issuer/audience/nonce/expiry
verification, separate staff sessions, and an active `public.staff_user` lookup
matching both the verified email and identity-provider subject on every request.
This change adds a recognized-role check before staff access is allowed.
Account deactivation or role changes apply to the next request, including
existing sessions. Roles in request bodies, query strings, or cached session
properties are not trusted.

## Enforced route matrix

| Existing route / action | Admin | Editor | Viewer | Field staff |
| --- | --- | --- | --- | --- |
| `/admin`, visit list/details/photos | All visits | All visits | All visits, read only | Own visits/photos only |
| New visit form and `POST /admin/visits` | Yes | Yes | Denied | Yes |
| `POST /admin/visits/:id/review` | Yes | Yes | Denied | Denied |
| `POST /admin/visits/:id/photos/:photo/withdraw` | Yes | Yes | Denied | Denied |
| `/admin/kpis` | Yes | Yes | Read only | Denied |
| `/admin` overdue inquiries | Up to 100 overdue inquiries | Up to 100 assigned overdue inquiries | Denied | Denied |
| Full CRM and CSV export (including overdue status filter) | Yes | Denied | Denied | Denied |
| CRM record selection and Documents | Yes | Yes | Denied | Denied |
| `/admin/university-projects` and application details | Read | Read | Read | Denied |
| University rubric scoring and progress report entry | Yes | Yes | Denied | Denied |
| Publish open problems, import earlier inquiries, decide applications, accept reports, and record funding | Yes | Denied | Denied | Denied |

Editors can review visits and withdraw photos. They can see consent records
needed for that review, as admins do. Viewers cannot view those consent records
through the visit detail page. University approvals include budgets and remain
admin-only; this is a conservative project policy, not an explicit assignment
mandate. No existing staff row or AWS permission has been changed.

Permission checks run on direct server requests as well as controlling links and
forms. Anonymous reads redirect to `/admin/login`; anonymous writes return 401;
an authenticated but unauthorized role receives 403. A field account requesting
another recorder's visit/photo receives 404. All protected writes still require
the server session's CSRF token, even for admins. A missing field-staff identifier
fails closed instead of becoming an unrestricted SQL filter.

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
- MFA must be required and tested in the staff Cognito pool. No pool settings,
  invitations, credentials, Secrets Manager resources, or RDS grants were changed.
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

# Albert

Express site for Solomon Rise & Care Association. Run `npm start` and open
`http://localhost:8080`. RDS is accessed only by Express.

## Deployment ZIP

From the repository root, run `git archive --format=zip -o ../srca-deploy.zip HEAD`
after committing the release. The ZIP includes the Elastic Beanstalk configuration
directories and the npm manifests. Elastic Beanstalk installs dependencies on deploy.

For new site photos, use web-sized WebP or JPEG files and archive full-resolution originals
outside the deployment bundle. The full-resolution PNGs that previously shipped in
`public/assets` are preserved in Git history. Their existing `/assets/*.png` URLs
serve the JPEG copies in `public/assets/photos`; field app icons are still PNGs.

## Database setup

Run the SQL as the database owner. For a new database, apply `database/schema.sql`
first. Then apply `database/site-integration.sql`, `database/admin-visits.sql`,
`database/staff-invitations.sql`, `database/admin-crm.sql`, `database/university-inquiries.sql`,
`database/visit-photo-names.sql`, `database/inquiry-submission-protection.sql`,
`database/university-project-workflow.sql`, `database/audit-logging.sql`,
`database/university-milestone-editing.sql`, `database/field-offline.sql`,
`database/field-edit-delete.sql`, `database/cms-grants.sql`, `database/crm-businesses.sql`,
`database/crm-projects.sql`, `database/staff-record-management.sql`,
`database/staff-user-management.sql`, and `database/seed.sql`
in that order. On an existing database, apply the missing migrations before deploying
the updated app. Use a login with membership in `srca_app_role` for the web server.

Configure these environment variables on the server or in an untracked local
`.env`.

| Variable | Value |
| --- | --- |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | RDS connection settings. The usual PostgreSQL port is 5432. Supply the password through your deployment secrets. |
| `SRCA_DB_CA_FILE` | Path to the RDS CA bundle. This repo includes `certs/ap-southeast-2-bundle.pem` for the Sydney region. |
| `SRCA_DB_TLS_SERVERNAME` | RDS hostname when connecting through a local SSM tunnel. Leave unset for a direct RDS connection. |
| `SRCA_SITE_ORIGIN` | The canonical site origin without a trailing slash. Use HTTPS in production and `http://localhost:8080` for local sign-in. |
| `SRCA_MEDIA_BASE_URL` | HTTPS directory for published media, such as an approved CloudFront prefix. Each `publication_item.storage_key` is a path relative to this directory. |
| `SRCA_TRUST_PROXY_HOPS` | Set the number of trusted proxy hops if TLS terminates before Express. Only enable it when requests reach Express through the configured proxy path. |

Test the database settings with `node db.js`. Without RDS, informational pages
still render the current site copy. Database-driven listings and forms show an
unavailable message until they can connect. Empty database results have their
own page states.

See [CRM setup](CRM-setup.md) for the protected CRM tab and optional email delivery.

## Staff record and upload management

In the CRM, use **Manage records** on the Inquiries, Businesses, Projects, or
Field visits tab. Select two rows and choose **Merge selected**, then choose the
record to keep. **Delete selected** archives the checked records. Switch to
**Archived and merged** to restore archived records or view merge history. Editors
can use these record tools and the Documents tab. Full CRM editing and exports
remain administrator-only.

In **CRM → Documents**, admins and editors can upload or replace annual reports and
governance PDFs. The upload is saved in an Accountability draft. Review and publish
the relevant section to make the document public. In **Website content → Manage CRM
photos**, admins and editors can replace or withdraw a photo across its attachments.

## University projects

Apply `database/university-project-workflow.sql` as the database owner before
deploying code with the new University Projects tab. It depends on
`site-integration.sql`, `admin-crm.sql`, `university-inquiries.sql`, and
`inquiry-submission-protection.sql`. Apply `database/audit-logging.sql` and then
`database/university-milestone-editing.sql` before deploying editable milestones.

Teams choose an open problem and submit an application without signing in at
`/university-projects/apply`. Applications appear in **Admin → University Projects**
and queue an email copy of the answers. See [CRM email delivery](CRM-setup.md#email-delivery)
for the sender setup. **Earlier university inquiries** lets an admin link an
existing submission to a problem and carry its proposal into the application queue.

The admin **University Projects** page lists each problem with its applications.
The **Manage** button beside each problem lets admins edit the description and
application deadline, close or reopen applications,
and add, edit, or remove scoring criteria. Existing reviews retain the criteria used
when they were scored. The default rubric scores community need, feasibility,
sustainability, and measuring results equally on a 0–5 scale. Existing configured
rubrics are preserved. Editors and admins can save scores and enter reports.
An admin approves the application with one funded milestone. Admins can edit its
plan, add milestones as the project progresses, accept reports, and record money paid.
Editors and team leads can file reports as each milestone becomes available.
The CRM **University Projects** tab lists the same applications alongside inquiries and visits. A project appears in **Open problems** under
**Funded university projects** when a milestone report is accepted and a payment is recorded for that milestone.
The public card shows the approved project name, open problem, university, and
latest funded milestone. Staff record completed payments in the
portal after paying the team.

## Existing university team accounts

Use a Cognito user pool with a managed login domain and an app client configured
for the authorization code grant with `openid` and `email` scopes. Register
`<SRCA_SITE_ORIGIN>/auth/callback` as an allowed callback URL and
`<SRCA_SITE_ORIGIN>/university-projects` as an allowed sign-out URL. For local
Cognito callbacks use `http://localhost`, with the same port as `SRCA_SITE_ORIGIN`.

| Variable | Value |
| --- | --- |
| `COGNITO_DOMAIN` | HTTPS managed login origin without a trailing slash. |
| `COGNITO_ISSUER` | User-pool token issuer, such as `https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_EXAMPLE`. |
| `COGNITO_CLIENT_ID` | App client ID. |
| `COGNITO_CLIENT_SECRET` | Set only if the app client has a secret. |
| `SRCA_SESSION_SECRET` | A shared random secret of at least 32 characters. Use the same value across app instances. |

Team leads sign in with the verified email they used on the application. The app
links the verified account to the team in `student_team_identity` so its lead can
submit milestone reports. Existing team account links are preserved. University
project administration uses the staff login.
Admins, editors, and viewers can read applications and reports; decisions,
budget approvals, report acceptance, and funding records require `admin`.

Load an open `opportunity` and its `rubric_criterion` rows before taking
applications. Reviewers enter the approved budget and milestone plan when
approving an application. Staff accept each progress report and record the amount
already paid. The site records releases in PostgreSQL and leaves payment
processing to the organization.

## Staff portal and field visits

Share `<SRCA_SITE_ORIGIN>/admin/login` directly with staff. Use a separate Cognito
user pool with **Managed login**, the Essentials or Plus feature plan, and a
verified Amazon SES sender. Set password as the primary sign-in method, require
MFA with email as the only factor, disable self-registration and federation, and
use administrator-only account recovery. Register the site origin plus
`/admin/auth/callback` as the callback URL and `/admin/login` as the sign-out URL.
Use the authorization code grant with `openid` and `email` scopes. Apply the SRCA
logo and Pacific Blue (`#124B78`) accent in the Managed login branding editor.
See the [Cognito email MFA setup](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-mfa.html).

| Variable | Value |
| --- | --- |
| `STAFF_COGNITO_DOMAIN` | Staff Managed login HTTPS origin without a trailing slash. |
| `STAFF_COGNITO_ISSUER` | Token issuer for the staff pool, distinct from the university pool. |
| `STAFF_COGNITO_CLIENT_ID` | Staff app client ID. |
| `STAFF_COGNITO_CLIENT_SECRET` | Set if the staff app client has a secret. |

In Cognito, create the invited user with an email and send the temporary
password invitation. Leave the email unverified so Cognito verifies ownership
with a code. In PostgreSQL, create the matching `staff_user` row with the
Cognito `sub` as `identity_provider_subject`, the invited email as
`email_display`, its trimmed lowercase value as `email_normalized`, and the
assigned role. For existing staff moving to this pool, update the subject on
their existing row to preserve their visit history. To revoke access, set
`active = false` and disable the user in Cognito. The portal checks both the
verified email and the active role on each request.

| Role | Visit access |
| --- | --- |
| `admin` | Create and view all visits, change review status, withdraw photos; manage university decisions and funding records. |
| `editor` | Create and view all visits, change review status, withdraw photos; read university applications/reports. |
| `viewer` | View all visits, with read-only access. |
| `field_staff` | Create visits and view only their own visits/photos; no office or university access. |

The server permission policy is in `staff-permissions.js`. Route guards and
displayed controls use the same policy. Every staff request loads the active
role from PostgreSQL; an unknown role is denied. Roles supplied in forms or
sessions do not grant permissions. See [staff access handoff](docs/staff-access.md)
for the route matrix, test coverage, and remaining deployment checks.

Before sharing the portal, use a test invitation to confirm initial setup with
the email verification code, then sign out and confirm that a new sign-in
requires both the password and another email code.

### Manage staff accounts

Open **Admin → Users** to see each account’s email, role, creation date and access
status. Use **Invite user** to choose Admin, Editor, Field Staff, or Viewer. SES
emails the assigned role, the sign-in link for that role, and a temporary password.
**Password recovery** creates and emails a new temporary password through SES.
Cognito requires a password change during sign-in. Role changes and revocation
apply to existing online sessions. Deleting a user removes staff access and
disables the linked Cognito profile while retaining their work and audit history.

1. Apply `database/staff-user-management.sql` to RDS before deploying. It requires
   `database/staff-invitations.sql` and `database/audit-logging.sql`. The roster uses
   the original invitation audit date or a matching Cognito creation date for
   older accounts. Where both are unavailable, it shows **Unknown**.
2. Ensure the AWS CLI is available on the Beanstalk instances. Grant these actions
   to the **EC2 instance profile role** on the staff Cognito user pool ARN only:
   `cognito-idp:AdminCreateUser`, `cognito-idp:AdminGetUser`,
   `cognito-idp:AdminSetUserPassword`, `cognito-idp:AdminUpdateUserAttributes`,
   `cognito-idp:AdminUserGlobalSignOut`, and `cognito-idp:AdminDisableUser`.
3. Give the same role `ses:SendEmail` on the verified SES sender identity.
   Set `STAFF_MAIL_FROM` to the sender address, or use the existing `CRM_MAIL_FROM`.
   Set `STAFF_INVITATIONS_ENABLED=true` to enable invitations. The app uses the
   existing `STAFF_COGNITO_ISSUER` and `SRCA_SITE_ORIGIN`.
4. Test invitations and recovery with an authorized test address. Sign in using
   the temporary password, complete the password change and configured MFA,
   and check that the account can access only its assigned app and actions.

Visits start as pending. Approval makes the selected visit revision eligible
for public site views. Rejecting it or returning it to pending removes that
revision from public views. Visit notes and consent records stay private. The
online form accepts up to three photos, compresses them on the device, and
requires consent details for each identifiable person. Images are saved in RDS
and use a public media route only while the visit is published and consent
remains valid. Admins can withdraw a photo from the visit details screen.

The KPIs tab shows all-time inquiry submissions and visits recorded under the
`field_staff` or `editor` role. For older entries without a saved role, the
count uses the recorder’s current role. Admins, editors, and viewers can access
the KPIs and the CRM placeholder.

### Field app sign-in

Share **/field** with field staff and admins. It uses the staff Cognito managed
login and returns authorized users to `/field/` after sign-in.

In the existing staff Cognito app client, add
`<SRCA_SITE_ORIGIN>/field/auth/callback` to **Allowed callback URLs** and
`<SRCA_SITE_ORIGIN>/field/signed-out` to **Allowed sign-out URLs**. Keep the
admin URLs and the staff pool's required email MFA. Use the exact origin,
including the port for local testing (`http://localhost:8080` by default).

Admins, editors, and field staff can use Field with a verified email on an
active staff account. The Field session is stored separately in
`public.site_session`. Sign-in needs connectivity.

### Offline visit submission and sync status

The visit form saves a submitted entry to this browser's IndexedDB and does not
send it until staff taps **Sync now** on the field dashboard. Staff can request a
sync while offline; requested entries retry when connectivity returns and when
the field app becomes active again. Entries that have not been explicitly
requested remain on the phone. The queue is scoped to the signed-in staff account;
the server reuses the entry UUID as an idempotency key, so retrying a submission
does not create a duplicate visit. The form shows visits waiting on this device
and receipts confirmed by SRCA. Unsent photos, notes, and consent details remain
in local browser storage until the server confirms receipt; use a screen-locked
device and do not clear its browser data before syncing. If the page was closed
while offline, reopen it when online to resume syncing. Conflict resolution for
edits to an existing entry is a separate feature.

## Published content

The staff CMS is available at `/admin/content`. Admins/editors can save drafts,
preview, publish, unpublish, and restore prior versions; viewers have read-only
access. See [CMS workflow and local tests](docs/website-cms.md) for media consent,
concurrent-edit safeguards, scope, and deployment checks. It reuses the existing
schema; optional restricted-login grants are in `database/cms-grants.sql`.

The map reads `public_impact_locations` and draws its locally bundled coastline.
It publishes only field revisions selected for public display. A business profile
is visible once it has a published field revision or a published `profile`
section under the slug `business-<initiative_id>`. Its URL uses the initiative
ID. Add an optional `people` section for the team blurb. Attach approved photos
to the `gallery` section for the listing and profile. Employee figures come from
the latest published record with a reported headcount per business.

For page copy, create a `site_page` for the slug and a `page_section` with the
matching key. The templates mark available keys with `<!--cms:section-key-->`.
Publish a `section_version` with approved plain text, using blank lines between
paragraphs. Story and photo attachments come from the published asset view.
The relevant slugs are `home`, `work`, `education`, `basic-human-needs`,
`job-creation`, `about`, `contact`, and `accountability`.

- For Accountability, attach approved documents to `annual-reports` or
  `governance`. Use the asset's `alt_text` as the link title.
- For shared About and Contact details, use the `public-contact` section on
  `contact` with JSON keys `email`, `phones`, `officeAddress`, and
  `postalAddress`. The last three are arrays of strings. About and Contact
  both show the published addresses.
- Public headline results are calculated from approved field reports and show
  their reporting date. A multi-pillar service event counts once in the overall
  total and once under each associated pillar.
- Store only approved public objects at the media delivery prefix. If consent
  is withdrawn, the site stops rendering that asset. Remove or invalidate its
  public URL at the media origin as part of the withdrawal.

Get involved uses the seeded pillar and support options, and displays optional
donor giving ranges after approved active rows are loaded into `giving_range`.
Inquiries are saved to RDS for follow-up.

## AI inquiry classification

Administrators can open an inquiry's **AI classification and staff review** link
in CRM. It uses a staff-approved anonymized summary and records suggestions and
human overrides. **Approve & update CRM** applies the reviewed type, pillars and
owner together; the original message, contact details and status are preserved.
Older reviews have a separate **Apply reviewed choices to CRM** action. Gemini
calls are disabled until a server-side key and an approved budget are configured.
See [classification setup, privacy, limits and evaluation](docs/ai-inquiry-classification.md).

## AI reply drafts

From a CRM inquiry, choose **AI draft replies for staff review**. An administrator
provides privacy-reviewed, anonymized instructions; Gemini suggests a first
reply. Staff can edit the subject/message and approve or reject it. Only an
approved, current draft can be prepared for the staff member's email application.
Sending happens there; the website does not send the reply or mark it answered.
The existing classification workflow is unchanged.

Status: implemented and tested locally; **not deployed**. Before deployment, apply
the additive [reply migration](database/ai-replies.sql) after the existing triage
migration. Replies share the existing Gemini key, feature flag, total allowance,
and hourly request limit. See [reply workflow and handoff](docs/ai-draft-replies.md).

## Public inquiry spam and duplicate protection

Status: implemented and tested locally; **not deployed**. Before releasing this
code, apply database/inquiry-submission-protection.sql after site-integration.sql
and admin-crm.sql. It adds submission receipts without changing existing records.

Get Involved and university inquiries use hidden bot traps, origin checks,
20 valid submissions/hour/IP and 5/hour/email independently of notification
email settings. Retries of an accepted form do not create a second inquiry.
Identical requests from new forms are matched for ten minutes. New follow-up
messages remain separate inquiries, sharing one contact by normalized email.
See [behavior, limits, testing and release handoff](docs/inquiry-submission-protection.md).

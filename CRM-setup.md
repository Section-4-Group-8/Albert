# SRCA CRM

Copy the supplied files into the Albert project using the paths shown in the package. Replace the three existing files listed below and place the new files alongside them. Keep the repository’s existing `db.js`, `package.json`, `certs` and website assets.

| Replace | Add |
| --- | --- |
| `server.js` | `crm/index.js`, `crm/auth.js`, `crm/inquiries.js`, `crm/field.js`, `crm/rules.js` and `crm/mail.js` |
| `views/get-involved.html` | `views/crm.html` |
| `public/get-involved.js` | `public/crm.js`, `public/crm.css`, `public/inquiry-fields.js` and `public/inquiry-fields.css` |
| | `database/03-crm.sql` |

The original header, footer, site styles, and public routes are shared with the CRM. Open `/crm` to sign in. `/get-involved` submits directly to PostgreSQL.

## Set up the Sydney database

1. In the `srca` database, check whether the `srca` schema already exists. Use the repository's `database/01-schema.sql` if this is a new, empty database. Then run `database/03-crm.sql` as the database owner. The CRM migration can be rerun.
2. Use a dedicated database application role for Beanstalk. It needs access to the `srca` schema and the feature’s tables/sequences. Keep schema ownership with the migration account. The `02-seed-demo.sql` fixtures are for a separate development database.
3. Add real staff accounts to your Cognito user pool and provision their matching roles in PostgreSQL. Use a unique verified email for each user. Enter the exact approved type, `admin` or `editor`. Run this example with a real authorized staff email and the intended role.

```sql
INSERT INTO srca.staff_user (identity_provider_subject, email, role)
VALUES ('pending:staff@example.org', 'staff@example.org', 'admin');
```

The first verified sign-in binds that staff entry to the Cognito identity. Verified accounts without a staff entry get Viewer access and see inquiries attached to their own email. Disable a staff account with `active = false` to remove access for existing sessions. Donor organizations use the email that submitted the inquiry.

## Set up sign-in and delivery

Create an Amazon Cognito user pool and a public app client with no client secret. Enable email sign-in and email verification. Enable self-registration if donors and organizations should create their own viewer accounts. Require MFA on the pool for the staff MFA requirement. If using a single pool, that MFA setting applies to all users. Enable the Authorization Code grant with the `openid` and `email` scopes and use Cognito managed login. Add `https://YOUR-SITE/crm/callback` as a callback URL and `https://YOUR-SITE/crm` as a sign-out URL.

Set the following Runtime environment variables in the Sydney Beanstalk environment.

| Name | Value |
| --- | --- |
| `CRM_ORIGIN` | Published HTTPS site origin, for example `https://example.org` |
| `CRM_COGNITO_DOMAIN` | HTTPS Cognito managed login domain, for example `https://example.auth.ap-southeast-2.amazoncognito.com` |
| `CRM_COGNITO_CLIENT_ID` | Public Cognito app client ID |
| `CRM_SESSION_SECRET` | A random secret of at least 32 characters, stored in Secrets Manager |
| `CRM_TRUST_PROXY` | Trusted proxy count. Use `1` for a single reverse proxy, or `2` for a verified load balancer plus Nginx path. |
| `SRCA_DB_CA_FILE` | `certs/ap-southeast-2-bundle.pem` |
| `CRM_MAIL_FROM` | A verified SRCA sender address in Amazon SES, once configured |
| `AWS_REGION` | `ap-southeast-2` for SES in Sydney |

Keep the existing `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` and Secrets Manager `PGPASSWORD` settings. Commit the updated app files and public certificate bundle. Keep `.env` outside the deployment.

For email delivery, run `npm install @aws-sdk/client-sesv2` in Albert and commit the updated package manifests before deployment. Verify the sending domain in SES, configure its DNS authentication, and grant the Beanstalk instance role `ses:SendEmail` for that identity. SES needs production access for delivery to regular outside addresses. The app queues acknowledgments and assignment notices in PostgreSQL and retries failed sends. Delivery begins when the worker is configured. Assignment notifications contain no inquiry details, so assigning a field editor does not grant CRM access.

After deploying, look for `Connected to PostgreSQL database: srca` in Beanstalk logs. Then test sign-in with a real account for each role on the published HTTPS domain. Keep RDS private. Beanstalk reaches it directly.

## Role checks

| Admin | Field editor | Viewer |
| --- | --- | --- |
| All inquiries, field visits and photos. Filter lists, export inquiries to CSV, assign owners, edit records, record replies, and manage contacts and notes. | Their own visits and their own photo uploads. Add visits and photos, and edit their visits. | Read-only view of inquiries submitted under their verified email. |

Record an actual staff reply using the checkbox on an inquiry. It records the response locally. The website does not send that staff reply. The response flag uses five Monday–Friday business days in Honiara, starting after the submission day. Public holidays are not applied. Assignments and statuses apply to the shared contact record, while each inquiry retains its own message and response history.

Admin deletes remove inquiries and visits from active lists while retaining their history. Deleting a visit withdraws its photos from access. Uploaded photos are private, resized in the browser, and stored in PostgreSQL at up to 2 MiB each. Store consent for each recognizable person in a photo. Use a guardian’s consent for children. This workspace manages private field photos and does not publish them to the public site. Earlier photo rows without an uploaded file show their available metadata.

## First vertical slice to verify

1. Submit an inquiry on Get involved. Submit again with the same email.
2. As Admin, verify both inquiries appear under one contact. Assign an owner, change the status, add a note, and reload.
3. Sign in as the submitter. Confirm their inquiries and statuses are visible.
4. As a field editor, record a visit and attach a photo. Check that Admin can see it and another editor cannot access it.


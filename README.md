# Albert · SRCA website

Albert runs the Solomon Rise & Care Association public website, staff portal, and offline-capable field app. Express serves all three from one Elastic Beanstalk environment and connects to PostgreSQL on Amazon RDS.

- **Public site** at `/` includes the Impact Map at `/impact`, Businesses and Projects at `/businesses`, the three pillar pages under `/work`, Accountability, the University Projects board at `/university-projects`, and the Get Involved form at `/get-involved`.
- **Staff portal** at `/admin` provides visit review, KPIs, CRM, website content, university project management, and newsletters. Administrators also manage staff accounts and review the audit log.
- **Field app** at `/field/` lets administrators and field staff capture visits, photos, and consent offline after signing in and opening the workspace online. Field staff see their own visit history. Reconnect to sync and check that the entry reached Admin before clearing browser storage.

- **Updating SRCA’s existing site?** Follow [Deploy an update](#deploy-an-update) first.
- **Setting up a new environment?** Start with [Set up AWS](#set-up-aws), then follow the database, sign-in, and deployment steps in order.
- **Running locally?** See [Run locally](#run-locally).

## Deploy an update

1. Identify the intended Elastic Beanstalk environment, RDS database, and release commit. The committed HTTPS configuration targets **`https://srca.4-08.is404.net`** in **Sydney (`ap-southeast-2`)**. Record the running application version and confirm a current RDS backup or snapshot.
2. Compare the release against the environment’s migration history and [apply only the missing migrations](#initialize-or-upgrade-postgresql). If the release needs the editorial photos, follow the [website photo import](#import-website-photos). Keep the existing environment properties, secret references, DNS, and Cognito app clients unless the release requires a change.
3. [Build and upload the release ZIP](#build-and-upload-the-release-zip). Wait for the update to finish and confirm the expected version is active.
4. Run the [post-deployment checks](#verify-the-deployment). If a rollback is needed, redeploy the previous compatible Beanstalk application version and keep the additive database migrations. In particular, older intake code can fail to recognize submission keys recorded by the newer receipt workflow. Confirm compatibility before rolling back intake or pause the affected forms.

## Set up AWS

Before provisioning, choose the canonical HTTPS origin, such as `https://srca.example.org`. Use the same origin in DNS, the Beanstalk redirect, environment properties, and Cognito URLs.

1. Create a **load-balanced Elastic Beanstalk web server environment** on **Node.js 24 on Amazon Linux 2023** with the default nginx proxy and a dedicated Application Load Balancer. The app starts with `npm start` and uses the `PORT` supplied by Beanstalk. You can start with the sample application while setting up AWS. [Supported platforms](https://docs.aws.amazon.com/elasticbeanstalk/latest/platforms/platforms-supported.html)
2. Create or select a **separate RDS PostgreSQL instance** accessible from the Beanstalk instances in the VPC. Keep RDS private. In the RDS security group, allow the database port (normally 5432) from the Beanstalk **EC2 instance security group**. The load balancer reaches the app instances, and the instances reach RDS. Run migrations from an authorized host with private database access, such as a host reached through Systems Manager. [RDS outside the Beanstalk environment](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/AWSHowTo.RDS.html)
3. Request or select an **ACM certificate** for the site hostname in the load balancer’s region. Point DNS at the Beanstalk environment and allow inbound HTTP and HTTPS on the load balancer. **For a new hostname or AWS account**, edit `.ebextensions/https.config` before packaging. Replace `SSLCertificateArns` and `RedirectConfig.Host` with the new certificate ARN and hostname. The committed values are for the current SRCA site. The config creates the HTTPS listener and redirects HTTP to HTTPS. Keep `.platform/nginx/conf.d/srca-upload-limit.conf` in the bundle so permitted PDF uploads reach Express. [HTTPS termination at the load balancer](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/configuring-https-elb.html)
4. Attach an EC2 instance profile to the environment. Allow outbound access to the services the app uses, including Cognito endpoints, SES, and the npm registry. Secret-backed properties also require access to Secrets Manager. Add Secrets Manager access for the exact environment secrets and `kms:Decrypt` if they use a customer-managed key. Give the profile the staff account and SES permissions described below if those features are enabled. [Secrets in Beanstalk environment properties](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/AWSHowTo.secrets.html)

## Initialize or upgrade PostgreSQL

### Fresh database

Create an empty `srca` database, or choose another name and use it consistently. Connect with `psql` as the database/schema owner using an account that can create the `srca_app_role` group role. For a direct RDS connection, use the RDS DNS hostname, `PGSSLMODE=verify-full`, and `PGSSLROOTCERT` pointing to the CA bundle for the instance’s region. If you use an SSM tunnel, point `PGHOSTADDR` at `127.0.0.1`, retain the RDS DNS name in `PGHOST` for certificate verification, and set `PGPORT` to the forwarded local port. [RDS certificate bundles](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html)

From the repository root, set `PGHOST`, `PGPORT`, `PGDATABASE`, and `PGUSER` for the owner connection and use your approved password mechanism. Run the following in PowerShell. On macOS or Linux, run the same `psql -X -v ON_ERROR_STOP=1 -f database/<file>` command for each file in the listed order. Stop and investigate if any file fails.

```powershell
$migrations = @(
  'schema.sql',
  'site-integration.sql',
  'admin-visits.sql',
  'staff-invitations.sql',
  'admin-crm.sql',
  'university-inquiries.sql',
  'visit-photo-names.sql',
  'inquiry-submission-protection.sql',
  'university-project-workflow.sql',
  'audit-logging.sql',
  'university-milestone-editing.sql',
  'field-offline.sql',
  'field-edit-delete.sql',
  'cms-grants.sql',
  'crm-businesses.sql',
  'crm-projects.sql',
  'staff-record-management.sql',
  'staff-user-management.sql',
  'ai-triage.sql',
  'ai-replies.sql',
  'newsletter.sql',
  'seed.sql'
)
foreach ($migration in $migrations) {
  psql -X -v ON_ERROR_STOP=1 -f "database/$migration"
  if ($LASTEXITCODE -ne 0) { throw "Migration failed: $migration" }
}
```

The final file, [`seed.sql`](database/seed.sql), loads the required pillar and support choices. Load approved visit sites and active donor giving ranges from SRCA's reference data. Add businesses and projects in **CRM**, post open problems in **University Projects**, and publish updates to bundled copy in **Website content**.

Use the list above as the install manifest. `03-crm.sql` targets a legacy schema, and `admin-inquiry-followup.sql` grants access already covered by `admin-crm.sql`. For a disposable demo database, [`seed_demo.sql`](database/seed_demo.sql) previews SAMPLE records by default. Its opt-in switch replaces SAMPLE initiatives and their associated records, so use it only in a demo environment. `relocate-sample-visits.sql` also targets demonstration data.

Create a separate **application login**. In `psql`, while connected to the application database as an authorized role administrator, run the following once. Use `\password` to set the generated password interactively and store it in Secrets Manager. The application connects as `srca_web` in this example. Database migrations continue to use the owner account.

```sql
CREATE ROLE srca_web LOGIN;
GRANT srca_app_role TO srca_web;
\password srca_web
```

### Existing database

Check the environment's deployment records and confirm a backup. Skip `schema.sql` and apply only missing files from the list in order, as the database owner, before uploading code that depends on them. The app has no automatic migration runner. Record the database, commit, and filenames applied for each release.

### Import website photos

On a new database or an existing environment that still needs the photo import, run the following as the database owner from the checkout's `database/` directory. The import creates the website photo tables, grants the app read access, and loads the approved photos and placements from the adjacent `site-photo-assets.csv` file.

```sh
psql -X -v ON_ERROR_STOP=1 -f site-photo-assets-copy.sql
```

## Configure sign-in and email

### Cognito managed login

Create **two Cognito user pools**, one for staff and one for university team leads. Give each pool its own Managed login domain and app client. Configure the clients for the **authorization code grant** with `openid` and `email`, and allow the client to read the email attributes. Register the exact URLs by prepending your canonical HTTPS origin to each path. [Cognito app client settings](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-client-apps.html)

| App client | Allowed callback paths | Allowed sign-out paths |
| --- | --- | --- |
| Staff portal and field app (shared client) | `/admin/auth/callback`, `/field/auth/callback` | `/admin/login`, `/field/signed-out` |
| University team workspace | `/auth/callback` | `/university-projects` |

- **Staff pool.** Use email as the sign-in identifier, disable self-registration, and use administrator-only account recovery. For SRCA’s email MFA setup, choose Essentials or Plus, configure a verified SES sender in Cognito, and require email MFA with password sign-in. The staff portal and field app both require a verified email and an active matching PostgreSQL staff account. Keep refresh tokens available for Field. [Cognito email MFA requirements](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-mfa.html)
- **University pool.** Ensure applicants can obtain an account and verify the email used on the application. Public applications can be submitted without an account. Team leads use the verified matching address to sign in and access milestone reporting.

### SES and staff account actions

Verify your sender in Amazon SES and request production access in the sender’s region so email can reach regular recipients. Set `AWS_REGION` to that region. Set `CRM_MAIL_FROM` for acknowledgments, assignment notifications, and university receipts. Configure `STAFF_MAIL_FROM` or reuse `CRM_MAIL_FROM` for staff invitations and recovery. Cognito’s MFA sender is configured in the user pool separately. [SES production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)

Grant `ses:SendEmail` on the verified sender identity to the Beanstalk **EC2 instance profile**. For invitations, recovery, and account management, verify that `aws --version` works on the app instances and grant these actions on the **staff user pool ARN** to that same instance profile.

- `cognito-idp:AdminCreateUser`
- `cognito-idp:AdminGetUser`
- `cognito-idp:AdminSetUserPassword`
- `cognito-idp:AdminUpdateUserAttributes`
- `cognito-idp:AdminUserGlobalSignOut`
- `cognito-idp:AdminDisableUser`

### Newsletter

Apply `database/newsletter.sql` before deploying. It imports active CRM inquiries with an explicit newsletter opt-in. Imported subscribers do not receive a new welcome email.

Visitors can subscribe from the homepage or opt in on **Get Involved**. PostgreSQL deduplicates normalized email addresses. Each new active subscription queues one welcome email, and every newsletter issue includes an unsubscribe link. Gemini requires outbound HTTPS access to `generativelanguage.googleapis.com`.

The newsletter uses `NEWSLETTER_MAIL_FROM` when set and falls back to `CRM_MAIL_FROM`. Verify that sender in SES and include it in the instance profile's `ses:SendEmail` permission. Set `SRCA_SITE_ORIGIN` to the public HTTPS origin so recipients can load newsletter photos and unsubscribe.

Admins and editors can open **Newsletter**, choose an inclusive visit date range, and review published visit facts and excerpts before sending them to Gemini. Staff notes are shown separately so editors can copy only details suitable for public use. The existing Gemini API key and staff AI switch apply. App-level hourly/spending caps were removed with approval; provider quotas and charges still apply. The model uses photo captions, and selected consent-cleared photos load from the public site when the email is opened. A period can include up to 25 visits and an issue can include up to four photos.

Review the saved preview before choosing **Send newsletter**. Delivery runs in the background and the draft shows counts for SES acceptance, opt-outs, failures, and uncertain outcomes. If acceptance is uncertain, check SES delivery telemetry before resending. Test with a controlled address in staging before sending to your live list.

### Create the first administrator

An existing administrator can invite subsequent users from **Admin → Users → Invite user** after setting `STAFF_INVITATIONS_ENABLED=true`. To bootstrap a new environment, create the first administrator in the **staff Cognito pool** and deliver their temporary credentials securely. Confirm the inbox belongs to the intended administrator and the Cognito account’s `email_verified` attribute is `true`. Copy the account’s `sub` from Cognito. With the database owner connection, insert the initial role through `psql`, replacing the two example values before running it.

```sql
INSERT INTO public.staff_user
  (identity_provider_subject, email_display, email_normalized, role)
VALUES
  ('COGNITO_SUB', 'admin@example.org', lower(trim('admin@example.org')), 'admin');
```

If this is an existing database or account, look up its existing staff row first so you preserve its identity and history. The first administrator can sign in at `/admin/login`, change their temporary password, and complete MFA.

## Set environment properties

In the Beanstalk environment, set application environment properties and attach secret references. Each secret-backed property needs its own value. For a JSON database secret, select the password key if your Beanstalk platform supports JSON key references, or use a separate plaintext-value secret for the password.

| Properties | Values |
| --- | --- |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | RDS endpoint, port (usually `5432`), database name, and application login credentials. Set `PGPASSWORD` from a secret. |
| `SRCA_DB_CA_FILE` | Path to the regional RDS CA bundle. Sydney’s bundle is included at `certs/ap-southeast-2-bundle.pem`. Include the correct bundle for other regions. |
| `SRCA_DB_TLS_SERVERNAME` | Set to the RDS DNS name when running the app through a local tunnel. Leave unset on Beanstalk when it connects directly to RDS. |
| `SRCA_SITE_ORIGIN` | Public HTTPS origin with no path or trailing slash. For local Cognito testing use `http://localhost:8080` and register the corresponding localhost URLs. |
| `SRCA_TRUST_PROXY_HOPS` | Keep the working value on existing deployments. On new deployments, count the trusted proxy hops from Express toward the client. For example, use `2` when nginx appends the ALB address and the ALB appends the client address. Route production traffic through the load balancer only, preserve its `X-Forwarded-Proto: https` for HTTPS requests, and verify client IP handling before opening public intake. Leave unset when running Express directly on localhost. |
| `SRCA_SESSION_SECRET` | Random secret of at least 32 characters, shared by all app instances. |
| `STAFF_COGNITO_DOMAIN`, `COGNITO_DOMAIN` | The respective HTTPS Managed login origins, without a trailing slash. |
| `STAFF_COGNITO_ISSUER`, `COGNITO_ISSUER` | The respective token issuers, such as `https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_EXAMPLE`. These are distinct from the Managed login origins. |
| `STAFF_COGNITO_CLIENT_ID`, `COGNITO_CLIENT_ID` | The respective app client IDs. |
| `STAFF_COGNITO_CLIENT_SECRET`, `COGNITO_CLIENT_SECRET` | Set from secrets only for clients that were created with a client secret. |
| `AWS_REGION`, `CRM_MAIL_FROM`, `STAFF_MAIL_FROM`, `STAFF_INVITATIONS_ENABLED` | SES region and authorized sender addresses. Use `true` to turn on staff invitations. See [email setup](#ses-and-staff-account-actions). |
| `NEWSLETTER_MAIL_FROM` | Optional verified newsletter sender. Defaults to `CRM_MAIL_FROM`. |
| `SRCA_MEDIA_BASE_URL` | Optional HTTPS directory for externally hosted, approved public media. Built-in assets and app-served database uploads use local routes. |
| `SRCA_AI_ENABLED`, `GEMINI_API_KEY` | Optional classification, reply drafts, and newsletter drafts. Set the flag to `true` and supply a server-side key. Ongoing charges are approved; no app-level hourly/spending cap is enforced. The legacy `SRCA_AI_BUDGET_USD` setting is ignored. Provider quotas/billing still apply. [AI setup and limits](docs/ai-inquiry-classification.md#provider-secrets-limits-and-outages) |

## Build and upload the release ZIP

Package the **committed** version you intend to deploy. For a new environment, that includes your HTTPS config edits. The archive rules exclude local secrets, dependencies, tests, project documentation, previous ZIPs, and the `database/` folder. Run database migrations and photo imports separately from the checkout for the same release. Elastic Beanstalk installs packages from the committed npm manifests. [Source bundle requirements](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/applications-sourcebundle.html) · [Node.js dependencies](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/nodejs-platform-dependencies.html)

```powershell
git status --short
$commit = git rev-parse HEAD
if ($LASTEXITCODE -ne 0) { throw 'Could not identify the release commit.' }
$shortCommit = git rev-parse --short $commit
$releaseDirectory = Join-Path (Split-Path -Parent (Get-Location).Path) 'packaged launches'
New-Item -ItemType Directory -Path $releaseDirectory -Force | Out-Null
$releaseZip = Join-Path $releaseDirectory "srca-deploy-$shortCommit.zip"
git archive --format=zip -o "$releaseZip" $commit
if ($LASTEXITCODE -ne 0) { throw 'Release ZIP creation failed.' }
tar -tf "$releaseZip"
```

Run the commands from the repository root. The ZIP goes to the sibling `packaged launches` folder. Review anything listed by `git status --short` and commit any intended release changes before packaging.

Confirm `server.js`, `package.json`, `package-lock.json`, `.ebextensions/https.config`, and `.platform/nginx/conf.d/srca-upload-limit.conf` are at the expected ZIP paths without a wrapping directory. Check that the archive excludes `.env`, `.git`, `node_modules`, `database/`, and any nested ZIPs. In Elastic Beanstalk, open the target environment and select **Upload and deploy**. Give the version a label containing the commit ID for traceability. Wait for deployment to finish before starting another update.

## Verify the deployment

| Check | Expected result |
| --- | --- |
| Beanstalk and HTTPS | Environment is **Ready** and healthy, the expected version is active, and HTTP redirects to the intended HTTPS hostname. |
| Database-backed public pages | `/api/impact-locations` returns JSON with a `locations` array. Select a listed initiative on `/impact` and check its pin, stats, and profile link. Verify that published businesses and projects appear in `/businesses` and on their associated pillar pages. `/get-involved` shows pillar and support choices. An empty map can be valid before approved data is available. |
| Inquiry and email | Submit a fictional inquiry with an address you control. Confirm it appears in CRM and the configured acknowledgment arrives. |
| Staff sign-in and invitations | Sign in and out at `/admin/login`. Invite a test staff account, complete the temporary password change and configured MFA, then sign back in and confirm the assigned role. |
| Field to public site | Open `/field/` as an admin or field staff member while online. Save a test visit with a photo offline, reconnect, and choose **Sync now**. Confirm a single pending visit in Admin. In staging, approve it and check the expected public stats, pin, and consent-cleared photo. |
| CMS | Preview a draft in **Website content**. In staging, publish a test update and verify it on the public page. If using PDFs, upload one through **CRM → Documents** and publish its Accountability section. If you imported website photos, check a hero or gallery on a pillar page. |
| University projects | In staging, post an open problem, submit an application, confirm receipt and staff review, then verify team lead sign-in and reporting on a test milestone. |
| Optional Gemini features | As an admin, use a fictional anonymized inquiry to verify classification and reply drafting within the approved budget. Confirm a reply opens in the staff email client only after approval. |
| Newsletter | In staging with a controlled subscriber list, sign up from the homepage and repeat with the same address. Confirm one welcome email. Check the inquiry-form opt-in. With Gemini enabled, draft and preview an issue, send it, then verify the delivery count and unsubscribe link. |

### Troubleshooting

| Symptom | First checks |
| --- | --- |
| Beanstalk reports 5xx or unhealthy instances | Read Beanstalk Events and instance logs. Check the ZIP root, dependency installation, Node platform, and whether the app started. For listener deployment errors, check the certificate region, hostname, and dedicated ALB configuration. |
| Homepage opens but forms or data fail | The homepage can show bundled copy during a database outage. Check RDS connectivity, CA file, application credentials and privileges, and migration history. |
| Cognito rejects the redirect or sign-in fails | Compare callback and sign-out URLs character for character. Check `SRCA_SITE_ORIGIN`, the app client’s pool, verified email, and the active staff row’s `sub` and normalized email. For loops behind HTTPS, check forwarded protocol handling. |
| Email fails or account actions fail | Check SES sender verification, region, production access, instance profile permissions, and the AWS CLI on Beanstalk for account actions. |
| PDF upload returns HTTP 413 | Confirm the nginx upload config was included at the expected archive path and the PDF is within the 10 MiB app limit. |

## Run locally

Use Node.js 24 and a development PostgreSQL database. Install dependencies from the repository root.

```powershell
npm ci
```

Create a local `.env` at the repository root with `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, and `SRCA_SITE_ORIGIN=http://localhost:8080`. Use a development database initialized as described above. Include the CA and TLS hostname settings when connecting to RDS. Add the Cognito and session settings only if testing sign-in, and leave live SES and Gemini credentials out of local testing unless you intend to use those services.

```text
node --env-file=.env db.js
npm start
```

Open `http://localhost:8080`. Run `npm test` from a source checkout with dependencies installed. HTTP tests need local loopback access. The opt-in PostgreSQL integration tests use a separate Unix-socket setup and are skipped by default. See the [CMS test setup](docs/website-cms.md#local-tests) for the database test command.

## University projects

Admins post open problems and manage rubrics under **Admin → University Projects**. Applicants choose a problem at `/university-projects/apply`. Staff save rubric scores before deciding an application. Approval starts a funded milestone, and staff can add later milestones. Team leads can log in to submit progress reports. Staff accept reports and record payments already made so eligible projects appear on the public board. See [CRM email delivery](CRM-setup.md#email-delivery) for application receipts.

## Maintain public data and content

- Use **Visits** to review field submissions. Only published visit data feeds the public visit-based pins and metrics. Public visit photos require publication consent.
- Use **CRM** to update businesses and project profiles. The Impact Map can also display a project pin configured directly in CRM. Public initiative links open the relevant business or project profile. See [CRM setup](CRM-setup.md).
- Use **Website content** to preview and publish editorial updates. Use **CRM → Documents** to upload Accountability PDFs, then publish the corresponding section. See [Website content, previews, and media consent](docs/website-cms.md).

## Maintainer guides

- [Staff roles and access](docs/staff-access.md)
- [CRM inquiries, business and project profiles, and email](CRM-setup.md)
- [Website content, previews, and media consent](docs/website-cms.md)
- [Public inquiry protection](docs/inquiry-submission-protection.md)
- [AI classification](docs/ai-inquiry-classification.md) and [AI email drafts](docs/ai-draft-replies.md)


# Albert

Express site for Solomon Rise & Care Association. Run `npm start` and open
`http://localhost:8080`. RDS is accessed only by Express.

## Database setup

Run the SQL as the database owner. For a new database, apply `database/schema.sql`
first. Then apply `database/site-integration.sql` and `database/seed.sql` in that
order. Both integration and reference seed can be rerun. Use a login with
membership in `srca_app_role` for the web server.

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

## University project sign-in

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

Applicants sign in with a verified email. Each new team is linked to its lead's
Cognito subject in `student_team_identity`. For existing teams, an operator must
associate the verified Cognito subject with the correct team ID before the lead
can see the team's records. Provision staff in `staff_user` using the Cognito
subject in `identity_provider_subject`. Active `admin` and `editor` roles can use
`/admin/university-projects`. Reviewer accounts are assigned in PostgreSQL.

Load an open `opportunity` and its `rubric_criterion` rows before taking
applications. Reviewers enter the approved budget and milestone plan when
approving an application. Staff accept each progress report and record the amount
already paid. The site records releases in PostgreSQL and leaves payment
processing to the organization.

## Published content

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
- Use `briefing-results` for an approved update to the dated briefing figures.
  Field report totals appear separately once published report data exists.
  A multi-pillar service event counts once in the overall total and once under
  each associated pillar.
- Store only approved public objects at the media delivery prefix. If consent
  is withdrawn, the site stops rendering that asset. Remove or invalidate its
  public URL at the media origin as part of the withdrawal.

Get involved uses the seeded pillar and support options, and displays optional
donor giving ranges after approved active rows are loaded into `giving_range`.
Inquiries are saved to RDS for follow-up.

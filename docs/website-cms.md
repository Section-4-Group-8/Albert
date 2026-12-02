# Website content management

## Staff workflow

Open `/admin/content` after staff sign-in. Admins and editors can choose a page
and section, edit text (blank lines create paragraphs), save a draft, review its
private preview, and publish it. Viewers can read previews/history; field staff
have no CMS access. Public visitors cannot read drafts.

Saving creates a new version without changing the live site. Publishing archives
the prior live version and publishes the latest draft in one transaction. History
keeps the author, timestamp, text, and attached media for every version. Restore
copies an older version into a new draft; publish it separately after review.
Unpublish archives the live version and returns that section to the template's
original website content. These actions are recorded in `audit_event`.

Shared contact details use labeled fields for email, phones, and addresses. They
update the existing Contact/About shared-content renderer. Other page sections
accept plain text, not HTML. Published business descriptions appear on business
cards and detail pages; sustainability progress and people copy are editable too.
Approved field-result totals still come from field data, independently of the
editable historical briefing-results copy.

## Media and scope

The CMS can attach up to 20 existing photos, stories, or documents from the
reviewed media library. Business galleries accept photos only. Annual-report and
governance document links use the existing approved-media renderer. A withdrawn
or unreviewed attachment blocks publishing; withdrawn media is also filtered out
of public views after publication. Consent details and uploads remain with their
separate project tasks. This change does not create media-upload or consent-review
workflows or alter anyone's consent.

Publishing replaces the selected template section. Its original photos and rich
formatting are not automatically copied into a draft; the editor is warned to
choose reviewed replacement media. Preview shows the section's content, not a
pixel-identical simulation of the whole public page. Existing templates remain
unchanged until a section is published. New arbitrary pages/sections, navigation,
business names, and database-derived field metrics are outside this CMS.

## Safety and deployment

- Existing staff authentication, per-request active-role lookup, permission
  guards, CSRF tokens, no-store headers, and safe error rendering are reused.
- The database role is rechecked inside each write transaction. CMS operations
  serialize with a section-scoped advisory lock. Expected latest/published IDs
  reject stale saves/publishes; stale form tokens are retained on validation errors.
- Draft text is immutable: subsequent edits insert a new version. Only publication
  status/timestamp change on existing rows. No delete endpoint is provided.
- Schema tables and public consent-filtered views already exist. No new tables
  or AWS services are needed. `database/cms-grants.sql` documents optional scoped
  grants for the future restricted application login. It was tested with a
  temporary local NOLOGIN role; it has not been applied to RDS. The current
  administrator connection remains unchanged.
- The public website reads only published versions. After review/merge/deploy,
  test real Cognito/MFA accounts with Reece before marking the CMS accepted.
  This work does not complete his login card or integrate the separate CRM module.

## Local tests

Run `npm test` for HTTP permission/CSRF/escaping and existing regressions. Run
`SRCA_LOCAL_DB_TEST=1 node --test test/local-cms.test.js` for the actual PostgreSQL
workflow. The latter uses only the existing local `/tmp` socket on port 5431,
creates an isolated disposable database and a temporary NOLOGIN role, then removes
both. It applies the project's actual schema/views and the CMS grants, without
altering existing application databases, roles, or AWS resources.

The database tests cover draft isolation, publishing, one live version per
section, immutable history, restoration, unpublishing, concurrent/stale edits,
consent blocking/withdrawal, inactive/viewer write denial, restricted-role grants,
contact validation, cross-section version rejection, audit records, and public
business rendering. HTTP tests exercise the real signed-cookie/session/auth stack
with fictional database/feature data for every role, including anonymous/unknown
roles and direct POST bypass attempts. These do not replace deployed Cognito/MFA
or actual staff acceptance testing.

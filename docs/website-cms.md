# Website content management

## Staff workflow

Open `/admin/content` after staff sign-in and choose a page. Use the **Edit**
controls in the page preview or the section selector to change content. You can
switch sections while keeping your unsaved changes. **Save draft** saves all
changed sections in one transaction. **Publish drafts** publishes that page’s
saved drafts together. Viewers can review the preview and version history;
field staff have no CMS access. Public visitors cannot read drafts.

Saving creates a new version without changing the live site. Publishing archives
the prior live version and publishes the latest draft in one transaction. Each section’s version history keeps the author, timestamp, text, and attached
media. **Load version** brings earlier content into the current editor. Save it
as a new draft, then publish after review.
Unpublish archives the live version and returns that section to the template's
original website content. These actions are recorded in `audit_event`.

Shared contact details use labeled fields for email, phones, and addresses. They
update the existing Contact/About shared-content renderer. Other page sections
accept plain text, not HTML. Published business descriptions appear on business
cards and detail pages; sustainability progress and people copy are editable too.
Public headline results are rendered from approved field data and are not
editable as page copy. Their reporting dates appear beside each result.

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
choose reviewed replacement media. The preview uses the real page template and includes draft content and editable
area markers. Shared contact details are edited on the Contact page. Existing templates remain
unchanged until a section is published. New arbitrary pages/sections, navigation,
business names, and database-derived field metrics are outside this CMS.

## Safety and deployment

- Existing staff authentication, per-request active-role lookup, permission
  guards, CSRF tokens, no-store headers, and safe error rendering are reused.
- The database role is rechecked inside each write transaction. CMS operations
  serialize with section-scoped advisory locks. Page saves and publishing changes
  commit as a batch. Expected version IDs reject stale writes without overwriting
  another editor’s draft.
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

-- Run after schema.sql and site-integration.sql as the database owner.
BEGIN;
SET search_path TO public;

ALTER TABLE field_entry ADD COLUMN IF NOT EXISTS recorder_role_at_visit text
    CHECK (recorder_role_at_visit IN ('admin', 'editor', 'field_staff'));

-- An explicit Pending decision returns a previously reviewed visit to the queue.
ALTER TABLE entry_review DROP CONSTRAINT IF EXISTS entry_review_decision_check;
ALTER TABLE entry_review ADD CONSTRAINT entry_review_decision_check
    CHECK (decision IN ('pending', 'approved', 'rejected'));

CREATE TABLE IF NOT EXISTS visit_photo (
    item_id uuid PRIMARY KEY REFERENCES publication_item(item_id) ON DELETE CASCADE,
    jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 4 AND 250000)
);

CREATE OR REPLACE VIEW public_visit_photo AS
SELECT vp.item_id, vp.jpeg
FROM visit_photo vp JOIN publication_item p USING (item_id)
JOIN field_entry f ON f.public_revision_id = p.revision_id
WHERE f.entry_type = 'visit' AND publication_item_is_clear(p.item_id);

GRANT SELECT (email_normalized, email_display) ON staff_user TO srca_app_role;
GRANT SELECT ON initiative, site, field_entry, entry_revision, entry_revision_pillar,
    entry_review, publication_item, visit_photo, public_visit_photo TO srca_app_role;
GRANT INSERT ON field_entry, entry_revision, entry_revision_pillar, entry_review,
    publication_item, consent_subject, item_consent, visit_photo, audit_event TO srca_app_role;
GRANT SELECT (subject_id, private_name, requires_guardian) ON consent_subject TO srca_app_role;
GRANT SELECT (consent_id, item_id, subject_id, consent_giver_name, consent_giver_role, granted_at, withdrawn_at)
    ON item_consent TO srca_app_role;
GRANT UPDATE (public_revision_id) ON field_entry TO srca_app_role;
GRANT UPDATE (withdrawn_at) ON publication_item TO srca_app_role;

COMMIT;

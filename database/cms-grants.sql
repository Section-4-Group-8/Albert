-- Optional application-role grants for CMS. Apply as the owner after schema.sql.
-- No credentials or role membership changes. The current administrator login
-- already has these permissions; do not treat this as a restricted-login cutover.
BEGIN;
SET LOCAL search_path TO public;
GRANT SELECT, INSERT ON site_page, page_section, section_asset TO srca_app_role;
GRANT SELECT, INSERT ON section_version TO srca_app_role;
GRANT UPDATE (status, published_at) ON section_version TO srca_app_role;
GRANT SELECT ON publication_item, business_profile, initiative TO srca_app_role;
-- Required by the existing SECURITY INVOKER consent predicate; no private names.
GRANT SELECT (item_id, withdrawn_at, subject_id, consent_giver_role) ON item_consent TO srca_app_role;
GRANT SELECT (subject_id, requires_guardian) ON consent_subject TO srca_app_role;
GRANT SELECT (staff_id, email_display, role, active) ON staff_user TO srca_app_role;
GRANT INSERT ON audit_event TO srca_app_role;
GRANT USAGE, SELECT ON SEQUENCE site_page_page_id_seq, page_section_section_id_seq,
    section_version_version_id_seq, audit_event_event_id_seq TO srca_app_role;
COMMIT;

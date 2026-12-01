-- Fictional fixtures for development and demonstrations. Run after 01-schema.sql.
-- Reserved negative identity IDs and fixed UUIDs let you rerun this script.
BEGIN;
SET LOCAL search_path TO srca, pg_catalog;

INSERT INTO pillar (pillar_code, label) VALUES
    ('job_creation', 'Job Creation'), ('education', 'Education'),
    ('basic_human_needs', 'Basic Human Needs')
ON CONFLICT (pillar_code) DO NOTHING;

INSERT INTO support_type (support_code, label) VALUES
    ('funding', 'Funding'), ('student_projects', 'Student projects'),
    ('mentoring', 'Mentoring'), ('expertise', 'Expertise'), ('in_kind', 'In-kind')
ON CONFLICT (support_code) DO NOTHING;

INSERT INTO staff_user (staff_id, identity_provider_subject, email, role) VALUES
    (-1, 'demo-admin', 'admin@example.test', 'admin'),
    (-2, 'demo-editor', 'editor@example.test', 'editor'),
    (-3, 'demo-viewer', 'viewer@example.test', 'viewer')
ON CONFLICT (staff_id) DO NOTHING;

INSERT INTO contact (contact_id, email, name) VALUES
    (-1, 'donor@example.test', 'Demo Donor'),
    (-2, 'student@example.test', 'Demo Student'),
    (-3, 'faculty@example.test', 'Demo Faculty Advisor')
ON CONFLICT (contact_id) DO NOTHING;

INSERT INTO crm_record (crm_record_id, organization_name, status, owner_id) VALUES
    (-1, NULL, 'contacted', -2), (-2, 'Example University', 'new', -1)
ON CONFLICT (crm_record_id) DO NOTHING;

INSERT INTO crm_contact (crm_record_id, contact_id, organization_role) VALUES
    (-1, -1, NULL), (-2, -2, 'Team lead'), (-2, -3, 'Faculty advisor')
ON CONFLICT DO NOTHING;

INSERT INTO crm_note (note_id, crm_record_id, author_id, body, created_at) VALUES
    (-1, -1, -2, 'Asked about supporting school supplies.', '2026-11-19 22:00+00')
ON CONFLICT (note_id) DO NOTHING;

INSERT INTO inquiry (
    inquiry_id, contact_id, crm_record_id, inquiry_type, country_code,
    giving_range, university_name, program_name, message, newsletter_opt_in,
    contact_consent_at, source_path, submitted_at
) VALUES
    (-1, -1, -1, 'donor', 'US', '100-499', NULL, NULL, 'How can I support a school?', true,
     '2026-11-18 20:00+00', '/get-involved', '2026-11-18 20:00+00'),
    (-2, -2, -2, 'university', 'US', NULL, 'Example University', 'Engineering',
     'Our team is interested in water monitoring.', false,
     '2026-11-20 20:00+00', '/university-projects', '2026-11-20 20:00+00'),
    (-3, -1, -1, 'donor', 'US', '100-499', NULL, NULL, 'Can I also support clean water?', true,
     '2026-11-23 20:00+00', '/get-involved', '2026-11-23 20:00+00')
ON CONFLICT (inquiry_id) DO NOTHING;

INSERT INTO inquiry_pillar (inquiry_id, pillar_code) VALUES
    (-1, 'education'), (-2, 'education'), (-2, 'basic_human_needs'), (-3, 'basic_human_needs')
ON CONFLICT DO NOTHING;

INSERT INTO inquiry_support (inquiry_id, support_code) VALUES
    (-1, 'funding'), (-2, 'student_projects'), (-2, 'expertise'), (-3, 'funding')
ON CONFLICT DO NOTHING;

INSERT INTO inquiry_response (response_id, inquiry_id, sender_id, response_kind, sent_at) VALUES
    (-1, -1, NULL, 'acknowledgment', '2026-11-18 20:01+00'),
    (-2, -1, -2, 'staff_reply', '2026-11-19 21:00+00'),
    (-3, -2, NULL, 'acknowledgment', '2026-11-20 20:01+00')
ON CONFLICT (response_id) DO NOTHING;

INSERT INTO initiative (initiative_id, initiative_kind, name) VALUES
    (-1, 'project', 'Demo Community Water Workshop'),
    (-2, 'business', 'Demo Island Produce Cooperative')
ON CONFLICT (initiative_id) DO NOTHING;

INSERT INTO business_profile (initiative_id, started_on, description, sustainability_progress) VALUES
    (-2, '2026-08-01', 'Fictional cooperative selling locally grown produce.',
     'Testing weekly orders to cover recurring operating costs.')
ON CONFLICT (initiative_id) DO NOTHING;

INSERT INTO field_entry (entry_id, initiative_id, recorder_id, entry_type) VALUES
    ('10000000-0000-4000-8000-000000000001', -1, -2, 'people_served'),
    ('10000000-0000-4000-8000-000000000002', -2, -2, 'business_metrics'),
    ('10000000-0000-4000-8000-000000000003', -1, -2, 'visit')
ON CONFLICT (entry_id) DO NOTHING;

INSERT INTO entry_revision (
    revision_id, entry_id, base_revision_id, author_id, observed_on, latitude, longitude, note, received_at
) VALUES
    ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
     NULL, -2, '2026-11-16', -9.43, 159.95, 'Workshop attendance recorded.', '2026-11-17 01:00+00'),
    ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002',
     NULL, -2, '2026-11-16', -8.10, 156.84, 'Monthly operating figures.', '2026-11-17 01:00+00'),
    ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003',
     NULL, -2, '2026-11-17', -9.44, 159.96, 'Initial site visit draft.', '2026-11-17 02:00+00')
ON CONFLICT (revision_id) DO NOTHING;

-- Two offline edits branching from the same base revision.
INSERT INTO entry_revision (
    revision_id, entry_id, base_revision_id, author_id, observed_on, latitude, longitude, note, received_at
) VALUES
    ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000003',
     '20000000-0000-4000-8000-000000000003', -2, '2026-11-17', -9.44, 159.96,
     'Added workshop follow-up notes.', '2026-11-18 02:00+00'),
    ('20000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000003',
     '20000000-0000-4000-8000-000000000003', -1, '2026-11-17', -9.45, 159.96,
     'Adjusted the location after field verification.', '2026-11-18 02:05+00')
ON CONFLICT (revision_id) DO NOTHING;

INSERT INTO entry_revision_pillar (revision_id, pillar_code) VALUES
    ('20000000-0000-4000-8000-000000000001', 'basic_human_needs'),
    ('20000000-0000-4000-8000-000000000001', 'education'),
    ('20000000-0000-4000-8000-000000000002', 'job_creation'),
    ('20000000-0000-4000-8000-000000000003', 'basic_human_needs'),
    ('20000000-0000-4000-8000-000000000004', 'basic_human_needs'),
    ('20000000-0000-4000-8000-000000000004', 'education'),
    ('20000000-0000-4000-8000-000000000005', 'basic_human_needs')
ON CONFLICT DO NOTHING;

INSERT INTO entry_review (review_id, revision_id, reviewer_id, decision, reviewed_at) VALUES
    (-1, '20000000-0000-4000-8000-000000000001', -1, 'approved', '2026-11-18 10:00+00'),
    (-2, '20000000-0000-4000-8000-000000000002', -1, 'approved', '2026-11-18 10:00+00')
ON CONFLICT (review_id) DO NOTHING;

INSERT INTO service_metrics (revision_id, people_served)
VALUES ('20000000-0000-4000-8000-000000000001', 32)
ON CONFLICT (revision_id) DO NOTHING;

INSERT INTO business_metrics (revision_id, employees, hours, monthly_revenue, currency_code)
VALUES ('20000000-0000-4000-8000-000000000002', 7, 280, 12500, 'SBD')
ON CONFLICT (revision_id) DO NOTHING;

UPDATE field_entry AS entry
SET public_revision_id = demo.revision_id
FROM (VALUES
    ('10000000-0000-4000-8000-000000000001'::uuid, '20000000-0000-4000-8000-000000000001'::uuid),
    ('10000000-0000-4000-8000-000000000002'::uuid, '20000000-0000-4000-8000-000000000002'::uuid)
) AS demo(entry_id, revision_id)
WHERE entry.entry_id = demo.entry_id AND entry.public_revision_id IS NULL;

-- The photo storage key is a placeholder for a development object.
INSERT INTO publication_item (
    item_id, revision_id, item_type, storage_key, story_text, alt_text, consent_review_complete
) VALUES
    ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
     'photo', 'demo/water-workshop.jpg', NULL, 'Demo water workshop materials', true),
    ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001',
     'story', NULL, 'A fictional participant practiced testing water quality.', NULL, true)
ON CONFLICT (item_id) DO NOTHING;

INSERT INTO consent_subject (subject_id, private_name) VALUES (-1, 'Demo Participant')
ON CONFLICT (subject_id) DO NOTHING;

INSERT INTO item_consent (
    consent_id, item_id, subject_id, consent_giver_name, consent_giver_role, guardian_required, granted_at
) VALUES
    (-1, '30000000-0000-4000-8000-000000000002', -1, 'Demo Guardian', 'guardian', true, '2026-11-16 04:00+00')
ON CONFLICT (consent_id) DO NOTHING;

INSERT INTO site_page (page_id, slug, title) VALUES (-1, 'education', 'Education')
ON CONFLICT (page_id) DO NOTHING;

INSERT INTO page_section (section_id, page_id, section_key, display_order)
VALUES (-1, -1, 'featured-story', 1)
ON CONFLICT (section_id) DO NOTHING;

INSERT INTO section_version (
    version_id, section_id, editor_id, version_number, content, status, created_at, published_at
) VALUES
    (-1, -1, -2, 1, 'Community workshop update.', 'published', '2026-11-18 09:00+00', '2026-11-18 11:00+00'),
    (-2, -1, -2, 2, 'Draft follow-up about workshop materials.', 'draft', '2026-11-20 11:00+00', NULL)
ON CONFLICT (version_id) DO NOTHING;

INSERT INTO section_asset (version_id, item_id) VALUES
    (-1, '30000000-0000-4000-8000-000000000001'),
    (-1, '30000000-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;

INSERT INTO opportunity (opportunity_id, initiative_id, title, problem, closes_on, status) VALUES
    (-1, -1, 'Demo Water Monitoring Pilot', 'Design a low-cost offline water monitoring workflow.', '2026-10-31', 'closed'),
    (-2, -1, 'Demo Workshop Toolkit', 'Create printable water testing lessons.', '2026-12-20', 'open')
ON CONFLICT (opportunity_id) DO NOTHING;

INSERT INTO student_team (team_id, team_name, university_name, lead_contact_id)
VALUES (-1, 'Demo Water Team', 'Example University', -2)
ON CONFLICT (team_id) DO NOTHING;

INSERT INTO application (application_id, opportunity_id, team_id, proposal, status, submitted_at, decided_by, decided_at)
VALUES (-1, -1, -1, 'Pilot a paper-first workflow with offline data capture.', 'approved',
        '2026-10-28 18:00+00', -1, '2026-11-04 18:00+00')
ON CONFLICT (application_id) DO NOTHING;

INSERT INTO rubric_criterion (criterion_id, opportunity_id, label, weight, maximum_score) VALUES
    (-1, -1, 'Feasibility', 0.6, 5), (-2, -1, 'Community fit', 0.4, 5),
    (-3, -2, 'Ease of use', 1.0, 5)
ON CONFLICT (criterion_id) DO NOTHING;

INSERT INTO application_review (application_review_id, application_id, reviewer_id, reviewed_at)
VALUES (-1, -1, -2, '2026-11-03 18:00+00')
ON CONFLICT (application_review_id) DO NOTHING;

INSERT INTO criterion_score (application_review_id, criterion_id, score, note) VALUES
    (-1, -1, 4, 'Pilot scope is realistic.'), (-1, -2, 5, 'Works without continuous internet.')
ON CONFLICT DO NOTHING;

INSERT INTO milestone (milestone_id, application_id, milestone_number, deliverable, due_on, planned_amount, currency_code)
VALUES (-1, -1, 1, 'Submit pilot prototype and field notes.', '2026-11-25', 2500, 'SBD')
ON CONFLICT (milestone_id) DO NOTHING;

INSERT INTO progress_report (report_id, milestone_id, body, submitted_at, accepted_by, accepted_at)
VALUES (-1, -1, 'Prototype tested using simulated field notes.', '2026-11-23 08:00+00', -1, '2026-11-24 08:00+00')
ON CONFLICT (report_id) DO NOTHING;

INSERT INTO funding_release (release_id, milestone_id, released_by, amount, released_at)
VALUES (-1, -1, -1, 1500, '2026-11-25 08:00+00')
ON CONFLICT (release_id) DO NOTHING;

INSERT INTO audit_event (event_id, actor_id, action, resource_type, resource_key, occurred_at, change_detail)
VALUES (-1, -1, 'approve', 'application', '-1', '2026-11-04 18:00+00', '{"status":"approved"}')
ON CONFLICT (event_id) DO NOTHING;

INSERT INTO ai_draft (
    draft_id, inquiry_id, suggested_owner_id, suggested_pillar_code, draft_kind, model_identifier,
    suggested_inquiry_type, suggested_value, flagged_spam, body, created_at
) VALUES
    (-1, -2, -2, 'basic_human_needs', 'triage', 'demo-model',
     'university', 'medium', false, NULL, '2026-11-20 20:05+00'),
    (-2, -1, NULL, NULL, 'reply', 'demo-model',
     NULL, NULL, NULL, 'Thank you for asking about school supplies.', '2026-11-18 20:08+00'),
    (-3, NULL, NULL, NULL, 'donor_update', 'demo-model',
     NULL, NULL, NULL, 'The demo workshop recorded 32 attendees.', '2026-11-27 08:00+00')
ON CONFLICT (draft_id) DO NOTHING;

INSERT INTO ai_draft_review (draft_review_id, draft_id, reviewer_id, decision, override_detail, approved_body, reviewed_at) VALUES
    (-1, -1, -1, 'approved', '{"suggested_value":"high"}', NULL, '2026-11-21 01:00+00'),
    (-2, -3, -2, 'approved', NULL, 'The demo workshop recorded 32 attendees.', '2026-11-27 09:00+00')
ON CONFLICT (draft_review_id) DO NOTHING;

INSERT INTO ai_source (source_id, draft_id, revision_id, item_id, figure_reference) VALUES
    (-1, -3, '20000000-0000-4000-8000-000000000001', NULL, '32 workshop attendees'),
    (-2, -3, NULL, '30000000-0000-4000-8000-000000000002', 'Workshop story')
ON CONFLICT (source_id) DO NOTHING;

COMMIT;

-- Expected on a fresh demo database: 3 inquiries, 2 approved entries, 2 pillar selections for the workshop.
SELECT (SELECT count(*) FROM srca.inquiry) AS inquiries,
       (SELECT count(*) FROM srca.approved_field_entry) AS approved_entries,
       (SELECT count(*) FROM srca.entry_revision_pillar
        WHERE revision_id = '20000000-0000-4000-8000-000000000001') AS workshop_pillars;


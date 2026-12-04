-- Fictional SRCA workflow data for local/demo environments only.
-- The example program totals are in public/about.html and are sourced from
-- SRCA's November 2026 presentation. They are not reproduced as individual
-- visits because the client materials contain no transaction-level records.
--
-- This script first previews clearly marked SAMPLE initiatives. To replace
-- those records, change the next line to: \set apply_demo_data true
\set apply_demo_data false

SELECT initiative_kind, name
FROM public.initiative
WHERE name LIKE 'SAMPLE %'
ORDER BY initiative_kind, name;

\if :apply_demo_data
BEGIN;
SET LOCAL search_path TO public;

-- Requires the base schema plus site-integration.sql, admin-visits.sql,
-- crm-businesses.sql, crm-projects.sql, and staff-record-management.sql.
CREATE TEMP TABLE demo_old_initiatives ON COMMIT DROP AS
SELECT initiative_id FROM initiative WHERE name LIKE 'SAMPLE %';
CREATE TEMP TABLE demo_old_entries ON COMMIT DROP AS
SELECT entry_id FROM field_entry WHERE initiative_id IN
    (SELECT initiative_id FROM demo_old_initiatives);
CREATE TEMP TABLE demo_old_revisions ON COMMIT DROP AS
SELECT revision_id FROM entry_revision WHERE entry_id IN
    (SELECT entry_id FROM demo_old_entries);
CREATE TEMP TABLE demo_old_items ON COMMIT DROP AS
SELECT item_id FROM publication_item WHERE revision_id IN
    (SELECT revision_id FROM demo_old_revisions);

-- Remove only explicitly SAMPLE-labeled demo records and their attached media.
DELETE FROM ai_source
WHERE revision_id IN (SELECT revision_id FROM demo_old_revisions)
   OR item_id IN (SELECT item_id FROM demo_old_items);
DELETE FROM section_asset
WHERE item_id IN (SELECT item_id FROM demo_old_items);
DELETE FROM business_photo
WHERE item_id IN (SELECT item_id FROM demo_old_items);
DELETE FROM project_photo
WHERE item_id IN (SELECT item_id FROM demo_old_items);
UPDATE field_entry SET merged_into = NULL
WHERE merged_into IN (SELECT entry_id FROM demo_old_entries);
UPDATE field_entry SET public_revision_id = NULL
WHERE entry_id IN (SELECT entry_id FROM demo_old_entries);
UPDATE entry_revision SET base_revision_id = NULL
WHERE entry_id IN (SELECT entry_id FROM demo_old_entries);
DELETE FROM publication_item
WHERE item_id IN (SELECT item_id FROM demo_old_items);
DELETE FROM entry_revision
WHERE revision_id IN (SELECT revision_id FROM demo_old_revisions);
DELETE FROM field_entry
WHERE entry_id IN (SELECT entry_id FROM demo_old_entries);
DELETE FROM project_profile
WHERE initiative_id IN (SELECT initiative_id FROM demo_old_initiatives);
DELETE FROM initiative
WHERE initiative_id IN (SELECT initiative_id FROM demo_old_initiatives);
UPDATE staff_user
SET active = false
WHERE email_normalized = 'sample-field-staff@example.invalid';
DELETE FROM site s
WHERE s.name LIKE 'SAMPLE %'
  AND NOT EXISTS (SELECT 1 FROM entry_revision r WHERE r.site_id = s.site_id);

-- Create sample initiatives based on SRCA's real program areas. Their SAMPLE
-- labels, descriptions, and unpublished state distinguish them from live data.
INSERT INTO initiative (initiative_kind, name) VALUES
    ('project', 'SAMPLE School Fee Support'),
    ('project', 'SAMPLE Community WASH Stations'),
    ('project', 'SAMPLE Food Support'),
    ('project', 'SAMPLE Home Repair Crew'),
    ('business', 'SAMPLE Café and Shave Ice Pilot'),
    ('business', 'SAMPLE Farming and Gardens Pilot')
ON CONFLICT (initiative_kind, name) DO NOTHING;

INSERT INTO project_profile (initiative_id, started_on, description, progress, crm_published)
SELECT i.initiative_id, DATE '2026-11-01', p.description, p.progress, false
FROM (VALUES
    ('SAMPLE School Fee Support', 'DEMO ONLY: fictional school-fee support workflow record. Not an SRCA client record or verified program total.', 'Example awaiting review'),
    ('SAMPLE Community WASH Stations', 'DEMO ONLY: fictional household water and sanitation workflow record. Location and metrics below are invented.', 'Example awaiting review'),
    ('SAMPLE Food Support', 'DEMO ONLY: fictional food-support workflow record. Not a real household or beneficiary.', 'Example awaiting review'),
    ('SAMPLE Home Repair Crew', 'DEMO ONLY: fictional home-repair visit for staff workflow practice.', 'Example awaiting review')
) AS p(name, description, progress)
JOIN initiative i ON i.name = p.name AND i.initiative_kind = 'project'
ON CONFLICT (initiative_id) DO UPDATE
SET description = EXCLUDED.description, progress = EXCLUDED.progress,
    crm_published = false;

INSERT INTO business_profile (initiative_id, started_on, description, sustainability_progress,
                              crm_published, map_place, map_latitude, map_longitude)
SELECT i.initiative_id, DATE '2027-01-01', p.description,
       'DEMO ONLY: no operating results; the date and description are fictional.',
       false, NULL, NULL, NULL
FROM (VALUES
    ('SAMPLE Café and Shave Ice Pilot', 'DEMO ONLY: fictional business profile based on the proposed café and shave-ice pilot. The November 2026 presentation described this as planned, not operating.'),
    ('SAMPLE Farming and Gardens Pilot', 'DEMO ONLY: fictional business profile based on the proposed farming and gardens pilot. The November 2026 presentation described this as planned, not operating.')
) AS p(name, description)
JOIN initiative i ON i.name = p.name AND i.initiative_kind = 'business'
ON CONFLICT (initiative_id) DO UPDATE
SET description = EXCLUDED.description,
    sustainability_progress = EXCLUDED.sustainability_progress,
    crm_published = false, map_place = NULL, map_latitude = NULL, map_longitude = NULL;

INSERT INTO staff_user (identity_provider_subject, email_normalized, email_display, role, active)
VALUES ('demo:sample-field-recorder', 'sample-field-staff@example.invalid',
        'sample-field-staff@example.invalid', 'field_staff', false)
ON CONFLICT (email_normalized) DO UPDATE SET active = false;

INSERT INTO site (name, community_name, subdivision_code, country_code)
SELECT v.name, v.community_name, v.subdivision_code, 'SB'
FROM (VALUES
    ('SAMPLE Demo Site - Honiara', 'DEMO ONLY - Honiara', 'GU'),
    ('SAMPLE Demo Site - Auki', 'DEMO ONLY - Auki', 'ML'),
    ('SAMPLE Demo Site - Gizo', 'DEMO ONLY - Gizo', 'WE')
) AS v(name, community_name, subdivision_code)
WHERE NOT EXISTS (SELECT 1 FROM site s WHERE s.name = v.name AND s.country_code = 'SB');

-- Stable UUIDs make this demo seed repeatable. These sample entries remain
-- unreviewed and have no public_revision_id, so public impact totals exclude them.
WITH sample_rows(entry_id, initiative_name, site_name, observed_on, latitude, longitude,
                 pillar_code, entry_type, note, people_served) AS (VALUES
    ('11111111-1111-4111-8111-111111111101'::uuid, 'SAMPLE School Fee Support', 'SAMPLE Demo Site - Honiara', DATE '2026-11-20', -9.433000::numeric, 159.950000::numeric, 'education', 'people_served', 'DEMO ONLY: fictional example of a school-fee follow-up; count is invented.', 17),
    ('11111111-1111-4111-8111-111111111102'::uuid, 'SAMPLE Community WASH Stations', 'SAMPLE Demo Site - Auki', DATE '2026-11-21', -8.768000::numeric, 160.698000::numeric, 'basic_human_needs', 'people_served', 'DEMO ONLY: fictional example of a WASH follow-up; count and coordinates are invented.', 24),
    ('11111111-1111-4111-8111-111111111103'::uuid, 'SAMPLE Food Support', 'SAMPLE Demo Site - Gizo', DATE '2026-11-22', -8.103000::numeric, 156.842000::numeric, 'basic_human_needs', 'people_served', 'DEMO ONLY: fictional food-support follow-up; count and coordinates are invented.', 8),
    ('11111111-1111-4111-8111-111111111104'::uuid, 'SAMPLE Home Repair Crew', 'SAMPLE Demo Site - Honiara', DATE '2026-11-23', -9.433000::numeric, 159.950000::numeric, 'job_creation', 'visit', 'DEMO ONLY: fictional home-repair visit; location is an approximate town-center pin.', NULL)
)
INSERT INTO field_entry (entry_id, initiative_id, recorder_id, entry_type)
SELECT s.entry_id, i.initiative_id, u.staff_id, s.entry_type
FROM sample_rows s
JOIN initiative i ON i.name = s.initiative_name AND i.initiative_kind = 'project'
JOIN staff_user u ON u.email_normalized = 'sample-field-staff@example.invalid'
ON CONFLICT (entry_id) DO NOTHING;

WITH sample_rows(entry_id, initiative_name, site_name, observed_on, latitude, longitude,
                 pillar_code, entry_type, note, people_served) AS (VALUES
    ('11111111-1111-4111-8111-111111111101'::uuid, 'SAMPLE School Fee Support', 'SAMPLE Demo Site - Honiara', DATE '2026-11-20', -9.433000::numeric, 159.950000::numeric, 'education', 'people_served', 'DEMO ONLY: fictional example of a school-fee follow-up; count is invented.', 17),
    ('11111111-1111-4111-8111-111111111102'::uuid, 'SAMPLE Community WASH Stations', 'SAMPLE Demo Site - Auki', DATE '2026-11-21', -8.768000::numeric, 160.698000::numeric, 'basic_human_needs', 'people_served', 'DEMO ONLY: fictional example of a WASH follow-up; count and coordinates are invented.', 24),
    ('11111111-1111-4111-8111-111111111103'::uuid, 'SAMPLE Food Support', 'SAMPLE Demo Site - Gizo', DATE '2026-11-22', -8.103000::numeric, 156.842000::numeric, 'basic_human_needs', 'people_served', 'DEMO ONLY: fictional food-support follow-up; count and coordinates are invented.', 8),
    ('11111111-1111-4111-8111-111111111104'::uuid, 'SAMPLE Home Repair Crew', 'SAMPLE Demo Site - Honiara', DATE '2026-11-23', -9.433000::numeric, 159.950000::numeric, 'job_creation', 'visit', 'DEMO ONLY: fictional home-repair visit; location is an approximate town-center pin.', NULL)
)
INSERT INTO entry_revision (revision_id, entry_id, author_id, site_id, observed_on,
                           latitude, longitude, note)
SELECT md5(s.entry_id::text)::uuid,
       s.entry_id, u.staff_id, site.site_id, s.observed_on, s.latitude, s.longitude, s.note
FROM sample_rows s
JOIN staff_user u ON u.email_normalized = 'sample-field-staff@example.invalid'
JOIN site ON site.name = s.site_name
ON CONFLICT (revision_id) DO NOTHING;

WITH sample_rows(entry_id, initiative_name, site_name, observed_on, latitude, longitude,
                 pillar_code, entry_type, note, people_served) AS (VALUES
    ('11111111-1111-4111-8111-111111111101'::uuid, 'SAMPLE School Fee Support', 'SAMPLE Demo Site - Honiara', DATE '2026-11-20', -9.433000::numeric, 159.950000::numeric, 'education', 'people_served', 'DEMO ONLY: fictional example of a school-fee follow-up; count is invented.', 17),
    ('11111111-1111-4111-8111-111111111102'::uuid, 'SAMPLE Community WASH Stations', 'SAMPLE Demo Site - Auki', DATE '2026-11-21', -8.768000::numeric, 160.698000::numeric, 'basic_human_needs', 'people_served', 'DEMO ONLY: fictional example of a WASH follow-up; count and coordinates are invented.', 24),
    ('11111111-1111-4111-8111-111111111103'::uuid, 'SAMPLE Food Support', 'SAMPLE Demo Site - Gizo', DATE '2026-11-22', -8.103000::numeric, 156.842000::numeric, 'basic_human_needs', 'people_served', 'DEMO ONLY: fictional food-support follow-up; count and coordinates are invented.', 8),
    ('11111111-1111-4111-8111-111111111104'::uuid, 'SAMPLE Home Repair Crew', 'SAMPLE Demo Site - Honiara', DATE '2026-11-23', -9.433000::numeric, 159.950000::numeric, 'job_creation', 'visit', 'DEMO ONLY: fictional home-repair visit; location is an approximate town-center pin.', NULL)
)
INSERT INTO entry_revision_pillar (revision_id, pillar_code)
SELECT md5(s.entry_id::text)::uuid,
       s.pillar_code
FROM sample_rows s
ON CONFLICT DO NOTHING;

WITH sample_rows(entry_id, initiative_name, site_name, observed_on, latitude, longitude,
                 pillar_code, entry_type, note, people_served) AS (VALUES
    ('11111111-1111-4111-8111-111111111101'::uuid, 'SAMPLE School Fee Support', 'SAMPLE Demo Site - Honiara', DATE '2026-11-20', -9.433000::numeric, 159.950000::numeric, 'education', 'people_served', 'DEMO ONLY: fictional example of a school-fee follow-up; count is invented.', 17),
    ('11111111-1111-4111-8111-111111111102'::uuid, 'SAMPLE Community WASH Stations', 'SAMPLE Demo Site - Auki', DATE '2026-11-21', -8.768000::numeric, 160.698000::numeric, 'basic_human_needs', 'people_served', 'DEMO ONLY: fictional example of a WASH follow-up; count and coordinates are invented.', 24),
    ('11111111-1111-4111-8111-111111111103'::uuid, 'SAMPLE Food Support', 'SAMPLE Demo Site - Gizo', DATE '2026-11-22', -8.103000::numeric, 156.842000::numeric, 'basic_human_needs', 'people_served', 'DEMO ONLY: fictional food-support follow-up; count and coordinates are invented.', 8)
)
INSERT INTO service_metrics (revision_id, people_served)
SELECT md5(s.entry_id::text)::uuid,
       s.people_served
FROM sample_rows s
ON CONFLICT (revision_id) DO NOTHING;

COMMIT;
\else
\echo 'Preview only. Set apply_demo_data to true at the top of this file to replace SAMPLE initiatives and seed the fictional demo dataset.'
\endif

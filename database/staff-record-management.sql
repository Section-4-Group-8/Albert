-- Apply as schema owner after field-edit-delete.sql, crm-projects.sql and all
-- university workflow migrations. Apply before starting the updated application.
BEGIN;
SET LOCAL search_path TO public;

ALTER TABLE opportunity ADD COLUMN IF NOT EXISTS management_revision bigint NOT NULL DEFAULT 0;
ALTER TABLE rubric_criterion ADD COLUMN IF NOT EXISTS retired_at timestamptz;
ALTER TABLE rubric_criterion DROP CONSTRAINT IF EXISTS rubric_criterion_opportunity_id_label_key;
CREATE UNIQUE INDEX IF NOT EXISTS rubric_active_label ON rubric_criterion (opportunity_id, label) WHERE retired_at IS NULL;
GRANT SELECT (initiative_id, problem, closes_on, status, management_revision) ON opportunity TO srca_app_role;
GRANT UPDATE (title, problem, closes_on, status, management_revision, initiative_id) ON opportunity TO srca_app_role;
GRANT UPDATE (retired_at) ON rubric_criterion TO srca_app_role;

ALTER TABLE initiative ADD COLUMN IF NOT EXISTS crm_archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS merged_into bigint REFERENCES initiative(initiative_id);
ALTER TABLE field_entry ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES field_entry(entry_id);
ALTER TABLE inquiry ADD COLUMN IF NOT EXISTS merged_into bigint REFERENCES inquiry(inquiry_id);
CREATE INDEX IF NOT EXISTS initiative_merge_target ON initiative (merged_into) WHERE merged_into IS NOT NULL;
CREATE INDEX IF NOT EXISTS field_merge_target ON field_entry (merged_into) WHERE merged_into IS NOT NULL;
CREATE INDEX IF NOT EXISTS inquiry_merge_target ON inquiry (merged_into) WHERE merged_into IS NOT NULL;
GRANT UPDATE (crm_archived_at, merged_into) ON initiative TO srca_app_role;
GRANT UPDATE (initiative_id, field_archived_at, merged_into) ON field_entry TO srca_app_role;
GRANT UPDATE (merged_into, crm_archived_at) ON inquiry TO srca_app_role;

ALTER TABLE business_photo_upload ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz,
  ADD COLUMN IF NOT EXISTS media_revision bigint NOT NULL DEFAULT 0;
GRANT UPDATE (photo_name, alt_text, jpeg, withdrawn_at, media_revision) ON business_photo_upload TO srca_app_role;

CREATE TABLE IF NOT EXISTS accountability_pdf (
  item_id uuid PRIMARY KEY REFERENCES publication_item(item_id),
  pdf bytea NOT NULL CHECK (octet_length(pdf) BETWEEN 12 AND 10485760)
);
GRANT SELECT, INSERT ON accountability_pdf TO srca_app_role;

CREATE OR REPLACE VIEW public_business_profile AS
SELECT i.initiative_id, i.name, b.description, b.started_on, b.sustainability_progress,
       latest.employees, latest.reporting_month
FROM business_profile b
JOIN initiative i USING (initiative_id)
LEFT JOIN LATERAL (
    SELECT m.employees, m.reporting_month
    FROM field_entry f
    JOIN entry_revision r ON r.revision_id = f.public_revision_id
    JOIN business_metrics m ON m.revision_id = r.revision_id
    WHERE f.initiative_id = i.initiative_id AND f.field_archived_at IS NULL AND m.employees IS NOT NULL
    ORDER BY m.reporting_month DESC, r.observed_on DESC, r.received_at DESC, r.revision_id
    LIMIT 1
) latest ON true
WHERE i.initiative_kind = 'business' AND i.crm_archived_at IS NULL
  AND (b.crm_published
       OR EXISTS (SELECT 1 FROM field_entry f
                  WHERE f.initiative_id = i.initiative_id AND f.public_revision_id IS NOT NULL AND f.field_archived_at IS NULL)
       OR EXISTS (SELECT 1 FROM public_section_version p
                  WHERE p.slug = 'business-' || i.initiative_id AND p.section_key = 'profile'));

CREATE OR REPLACE VIEW public_crm_project_location AS
SELECT p.initiative_id, i.name, p.map_place AS place, p.map_latitude AS latitude, p.map_longitude AS longitude,
       p.description
FROM project_profile p
JOIN initiative i USING (initiative_id)
WHERE i.initiative_kind = 'project' AND p.crm_published AND i.crm_archived_at IS NULL;

-- Resolve public map entries against active records and the revision selected for publication.
CREATE OR REPLACE VIEW public_impact_locations AS
SELECT fe.entry_id AS id,
       i.initiative_kind AS type,
       i.name,
       COALESCE(NULLIF(concat_ws(', ', s.name, s.community_name, s.subdivision_code), ''), 'Solomon Islands') AS place,
       r.latitude,
       r.longitude,
       COALESCE(story.story_text, bp.description, i.name) AS description,
       photo.storage_key AS photo_storage_key,
       photo.alt_text AS photo_alt
FROM field_entry fe
JOIN entry_revision r
  ON r.entry_id = fe.entry_id AND r.revision_id = fe.public_revision_id
JOIN initiative i ON i.initiative_id = fe.initiative_id
LEFT JOIN site s ON s.site_id = r.site_id
LEFT JOIN business_profile bp ON bp.initiative_id = i.initiative_id
LEFT JOIN LATERAL (
    SELECT p.story_text
    FROM publication_item p
    WHERE p.revision_id = r.revision_id AND p.item_type = 'story'
      AND publication_item_is_clear(p.item_id)
    ORDER BY p.item_id
    LIMIT 1
) story ON true
LEFT JOIN LATERAL (
    SELECT p.storage_key, p.alt_text
    FROM publication_item p
    WHERE p.revision_id = r.revision_id AND p.item_type = 'photo'
      AND publication_item_is_clear(p.item_id)
    ORDER BY p.item_id
    LIMIT 1
) photo ON true
WHERE fe.field_archived_at IS NULL AND i.crm_archived_at IS NULL;

CREATE OR REPLACE VIEW public.public_visit_photo AS
SELECT vp.item_id, vp.jpeg
FROM public.visit_photo vp JOIN public.publication_item p USING (item_id)
JOIN public.field_entry f ON f.public_revision_id = p.revision_id
JOIN initiative i USING (initiative_id)
WHERE f.field_archived_at IS NULL AND i.crm_archived_at IS NULL AND f.entry_type IN ('visit','people_served','business_metrics') AND public.publication_item_is_clear(p.item_id);

CREATE OR REPLACE VIEW business_photo_library AS
SELECT 'visit:' || p.item_id AS photo_key, p.item_id, NULL::uuid AS upload_id,
       COALESCE(vp.photo_name, p.alt_text, p.item_id::text) AS photo_name,
       p.alt_text, p.storage_key, NULL::bytea AS jpeg
FROM publication_item p
LEFT JOIN public_visit_photo live ON live.item_id = p.item_id
LEFT JOIN visit_photo vp ON vp.item_id = coalesce((to_jsonb(p)->>'original_photo_id')::uuid, p.item_id)
WHERE p.item_type = 'photo' AND publication_item_is_clear(p.item_id)
  AND (p.storage_key NOT LIKE 'visit-photo/%' OR live.item_id IS NOT NULL)
UNION ALL
SELECT 'upload:' || upload_id, NULL, upload_id, photo_name, alt_text,
       'business-photo/' || upload_id, jpeg
FROM business_photo_upload WHERE withdrawn_at IS NULL;

CREATE OR REPLACE VIEW public_service_results AS
WITH published AS (
    SELECT r.revision_id, r.observed_on, m.people_served
    FROM field_entry f
    JOIN entry_revision r ON r.revision_id = f.public_revision_id
    JOIN service_metrics m ON m.revision_id = r.revision_id
    JOIN initiative i USING (initiative_id)
    WHERE f.field_archived_at IS NULL AND i.crm_archived_at IS NULL
)
SELECT NULL::text AS pillar_code, sum(people_served) AS people_served, max(observed_on) AS observed_through
FROM published
UNION ALL
SELECT p.pillar_code, sum(r.people_served), max(r.observed_on)
FROM published r
JOIN entry_revision_pillar p USING (revision_id)
GROUP BY p.pillar_code;

CREATE OR REPLACE VIEW public_employment_results AS
SELECT sum(latest.employees) AS employees, max(latest.reporting_month) AS reported_through
FROM initiative i
JOIN LATERAL (
    SELECT m.employees, m.reporting_month
    FROM field_entry f
    JOIN entry_revision r ON r.revision_id = f.public_revision_id
    JOIN business_metrics m ON m.revision_id = r.revision_id
    WHERE f.initiative_id = i.initiative_id AND m.employees IS NOT NULL AND f.field_archived_at IS NULL
    ORDER BY m.reporting_month DESC, r.observed_on DESC, r.received_at DESC, r.revision_id
    LIMIT 1
) latest ON true
WHERE i.initiative_kind = 'business' AND i.crm_archived_at IS NULL;

COMMIT;

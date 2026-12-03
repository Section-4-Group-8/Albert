-- Apply as the schema owner after site-integration.sql, admin-visits.sql,
-- field-offline.sql, visit-photo-names.sql, and cms-grants.sql.
BEGIN;
SET LOCAL search_path TO public;

ALTER TABLE business_profile
    ADD COLUMN IF NOT EXISTS crm_published boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS crm_revision bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS map_place text,
    ADD COLUMN IF NOT EXISTS map_latitude numeric(9,6) CHECK (map_latitude BETWEEN -90 AND 90),
    ADD COLUMN IF NOT EXISTS map_longitude numeric(9,6) CHECK (map_longitude BETWEEN -180 AND 180);

CREATE TABLE IF NOT EXISTS business_photo_upload (
    upload_id uuid PRIMARY KEY,
    photo_name text NOT NULL CHECK (length(photo_name) BETWEEN 1 AND 120),
    alt_text text NOT NULL CHECK (length(alt_text) BETWEEN 1 AND 250),
    jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 4 AND 250000),
    uploaded_by bigint NOT NULL REFERENCES staff_user(staff_id),
    uploaded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS business_photo (
    initiative_id bigint NOT NULL REFERENCES business_profile(initiative_id) ON DELETE CASCADE,
    position integer NOT NULL CHECK (position >= 0),
    item_id uuid REFERENCES publication_item(item_id),
    upload_id uuid REFERENCES business_photo_upload(upload_id),
    PRIMARY KEY (initiative_id, position),
    UNIQUE (initiative_id, item_id),
    UNIQUE (initiative_id, upload_id),
    CHECK (num_nonnulls(item_id, upload_id) = 1)
);
CREATE INDEX IF NOT EXISTS business_photo_upload_idx ON business_photo (upload_id);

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
    WHERE f.initiative_id = i.initiative_id AND m.employees IS NOT NULL
    ORDER BY m.reporting_month DESC, r.observed_on DESC, r.received_at DESC, r.revision_id
    LIMIT 1
) latest ON true
WHERE i.initiative_kind = 'business'
  AND (b.crm_published
       OR EXISTS (SELECT 1 FROM field_entry f
                  WHERE f.initiative_id = i.initiative_id AND f.public_revision_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public_section_version p
                  WHERE p.slug = 'business-' || i.initiative_id AND p.section_key = 'profile'));

-- A linked visit photo is rechecked on every read, including after consent withdrawal.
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
FROM business_photo_upload;

CREATE OR REPLACE VIEW public_business_photo AS
SELECT b.initiative_id, b.position, p.photo_key, p.upload_id, p.storage_key, p.alt_text, p.jpeg
FROM business_photo b
JOIN public_business_profile profile USING (initiative_id)
JOIN business_photo_library p ON p.photo_key = COALESCE('visit:' || b.item_id, 'upload:' || b.upload_id);

CREATE OR REPLACE VIEW public_crm_business_location AS
SELECT b.initiative_id, i.name, b.map_place AS place, b.map_latitude AS latitude, b.map_longitude AS longitude,
       b.description
FROM business_profile b
JOIN public_business_profile i USING (initiative_id)
WHERE b.map_latitude IS NOT NULL AND b.map_longitude IS NOT NULL;

GRANT SELECT, INSERT ON initiative TO srca_app_role;
GRANT UPDATE (name) ON initiative TO srca_app_role;
GRANT SELECT, INSERT ON business_profile TO srca_app_role;
GRANT UPDATE (started_on, description, sustainability_progress, crm_published, crm_revision,
              map_place, map_latitude, map_longitude) ON business_profile TO srca_app_role;
GRANT USAGE ON SEQUENCE initiative_initiative_id_seq TO srca_app_role;
GRANT SELECT, INSERT ON business_photo_upload TO srca_app_role;
GRANT SELECT, INSERT, DELETE ON business_photo TO srca_app_role;
GRANT SELECT ON business_photo_library, public_business_photo, public_crm_business_location TO srca_app_role;
COMMIT;

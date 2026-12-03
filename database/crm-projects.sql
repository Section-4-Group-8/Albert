-- Apply as the schema owner after crm-businesses.sql.
BEGIN;
SET LOCAL search_path TO public;

CREATE TABLE IF NOT EXISTS project_profile (
    initiative_id bigint PRIMARY KEY REFERENCES initiative(initiative_id),
    started_on date NOT NULL,
    description text NOT NULL,
    progress text,
    map_place text,
    map_latitude numeric(9,6) CHECK (map_latitude BETWEEN -90 AND 90),
    map_longitude numeric(9,6) CHECK (map_longitude BETWEEN -180 AND 180),
    crm_published boolean NOT NULL DEFAULT false,
    crm_revision bigint NOT NULL DEFAULT 0,
    CHECK (NOT crm_published OR num_nonnulls(NULLIF(btrim(map_place), ''), map_latitude, map_longitude) = 3)
);

CREATE TABLE IF NOT EXISTS project_photo (
    initiative_id bigint NOT NULL REFERENCES project_profile(initiative_id) ON DELETE CASCADE,
    position integer NOT NULL CHECK (position >= 0),
    item_id uuid REFERENCES publication_item(item_id),
    upload_id uuid REFERENCES business_photo_upload(upload_id),
    PRIMARY KEY (initiative_id, position),
    UNIQUE (initiative_id, item_id),
    UNIQUE (initiative_id, upload_id),
    CHECK (num_nonnulls(item_id, upload_id) = 1)
);
CREATE INDEX IF NOT EXISTS project_photo_upload_idx ON project_photo (upload_id);

CREATE OR REPLACE VIEW public_crm_project_location AS
SELECT p.initiative_id, i.name, p.map_place AS place, p.map_latitude AS latitude, p.map_longitude AS longitude,
       p.description
FROM project_profile p
JOIN initiative i USING (initiative_id)
WHERE i.initiative_kind = 'project' AND p.crm_published;

CREATE OR REPLACE VIEW public_project_photo AS
SELECT a.initiative_id, a.position, p.upload_id, p.storage_key, p.alt_text, p.jpeg
FROM project_photo a
JOIN public_crm_project_location project USING (initiative_id)
JOIN business_photo_library p ON p.photo_key = COALESCE('visit:' || a.item_id, 'upload:' || a.upload_id);

GRANT SELECT, INSERT ON project_profile TO srca_app_role;
GRANT UPDATE (started_on, description, progress, map_place, map_latitude, map_longitude,
              crm_published, crm_revision) ON project_profile TO srca_app_role;
GRANT SELECT, INSERT, DELETE ON project_photo TO srca_app_role;
GRANT SELECT ON public_crm_project_location, public_project_photo TO srca_app_role;
COMMIT;

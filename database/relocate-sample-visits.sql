-- Run once as the database owner. The coordinates are sample town-center pins,
-- not surveyed addresses. Reference: https://www.geonames.org/SB/largest-cities-in-solomon-islands.html
BEGIN;
SET LOCAL search_path TO public;

CREATE TEMP TABLE sample_visit_locations (
    entry_id uuid PRIMARY KEY,
    initiative_name text NOT NULL,
    original_latitude numeric(9,6) NOT NULL,
    original_longitude numeric(9,6) NOT NULL,
    site_name text NOT NULL,
    latitude numeric(9,6) NOT NULL,
    longitude numeric(9,6) NOT NULL
) ON COMMIT DROP;

INSERT INTO sample_visit_locations VALUES
    ('777993ed-1b95-4098-b527-c575c9a22b56', 'SAMPLE Carpentry Workshop', 40.247378, -111.650499,
     'SAMPLE Gizo Site', -8.103, 156.842),
    ('f32d06d3-78eb-45a9-b56d-10a4f1d962fd', 'SAMPLE Carpentry Workshop', 40.247368, -111.650546,
     'SAMPLE Noro Site', -8.223, 157.200),
    ('c86de4b9-fcc6-424c-bb1f-e411283a902f', 'SAMPLE Community Produce Stall', 9.431900, 159.955600,
     'SAMPLE Honiara Site', -9.433, 159.950),
    ('7b45581d-2abb-4c69-80d7-52b33e5fff84', 'SAMPLE Water Access Project', 40.247368, -111.650546,
     'SAMPLE Auki Site', -8.768, 160.698);

DO $$
DECLARE
    target record;
    approved_revision uuid;
    destination_site bigint;
BEGIN
    FOR target IN SELECT * FROM sample_visit_locations ORDER BY entry_id LOOP
        SELECT r.revision_id INTO approved_revision
        FROM field_entry f
        JOIN initiative i USING (initiative_id)
        JOIN entry_revision r ON r.entry_id = f.entry_id AND r.revision_id = f.public_revision_id
        WHERE f.entry_id = target.entry_id AND i.name = target.initiative_name
          AND (r.latitude, r.longitude) = (target.original_latitude, target.original_longitude)
        FOR UPDATE OF f, r;

        IF NOT FOUND THEN
            CONTINUE;
        END IF;

        SELECT s.site_id INTO destination_site FROM site s
        WHERE s.country_code = 'SB' AND s.name = target.site_name
        ORDER BY s.site_id LIMIT 1;
        IF NOT FOUND THEN
            INSERT INTO site (name, country_code) VALUES (target.site_name, 'SB')
            RETURNING site_id INTO destination_site;
        END IF;

        UPDATE entry_revision
        SET site_id = destination_site, latitude = target.latitude, longitude = target.longitude
        WHERE revision_id = approved_revision;
    END LOOP;
END
$$;

SELECT m.name, m.place, m.latitude, m.longitude
FROM public_impact_locations m JOIN sample_visit_locations t ON t.entry_id = m.id
ORDER BY m.name, m.place;

COMMIT;

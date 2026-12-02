-- Reference data required by the SRCA application schema.
-- Giving bands are intentionally not seeded here; load SRCA-approved ranges.
BEGIN;
INSERT INTO pillar (pillar_code, label) VALUES
    ('job_creation', 'Job Creation'),
    ('education', 'Education'),
    ('basic_human_needs', 'Basic Human Needs')
ON CONFLICT (pillar_code) DO UPDATE SET label = EXCLUDED.label;

INSERT INTO support_type (support_code, label) VALUES
    ('funding', 'Funding'),
    ('student_projects', 'Student projects'),
    ('mentoring', 'Mentoring'),
    ('expertise', 'Expertise'),
    ('in_kind', 'In-kind')
ON CONFLICT (support_code) DO UPDATE SET label = EXCLUDED.label;
COMMIT;

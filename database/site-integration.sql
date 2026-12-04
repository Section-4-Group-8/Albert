-- Apply after database/schema.sql as the schema owner. Safe to rerun.
BEGIN;
SET LOCAL search_path TO public;

CREATE TABLE IF NOT EXISTS student_team_identity (
    team_id bigint PRIMARY KEY REFERENCES student_team(team_id) ON DELETE CASCADE,
    identity_provider_subject text NOT NULL CHECK (length(identity_provider_subject) > 0)
);
CREATE INDEX IF NOT EXISTS student_team_identity_subject_idx
    ON student_team_identity (identity_provider_subject);

CREATE TABLE IF NOT EXISTS site_session (
    sid varchar PRIMARY KEY,
    sess json NOT NULL,
    expire timestamp(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS site_session_expire_idx ON site_session (expire);

ALTER TABLE inquiry ADD COLUMN IF NOT EXISTS submission_key uuid;
CREATE UNIQUE INDEX IF NOT EXISTS inquiry_submission_key_idx ON inquiry (submission_key);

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
  AND (EXISTS (SELECT 1 FROM field_entry f
               WHERE f.initiative_id = i.initiative_id AND f.public_revision_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public_section_version p
                  WHERE p.slug = 'business-' || i.initiative_id AND p.section_key = 'profile'));

-- Aggregate published service reports into a site-wide total and per-pillar totals.
CREATE OR REPLACE VIEW public_service_results AS
WITH published AS (
    SELECT r.revision_id, r.observed_on, m.people_served
    FROM field_entry f
    JOIN entry_revision r ON r.revision_id = f.public_revision_id
    JOIN service_metrics m ON m.revision_id = r.revision_id
)
SELECT NULL::text AS pillar_code, sum(people_served) AS people_served, max(observed_on) AS observed_through
FROM published
UNION ALL
SELECT p.pillar_code, sum(r.people_served), max(r.observed_on)
FROM published r
JOIN entry_revision_pillar p USING (revision_id)
GROUP BY p.pillar_code;

-- Use the latest published headcount per initiative so recurring reports do not count the same
-- headcount repeatedly.
CREATE OR REPLACE VIEW public_employment_results AS
SELECT sum(latest.employees) AS employees, max(latest.reporting_month) AS reported_through
FROM initiative i
JOIN LATERAL (
    SELECT m.employees, m.reporting_month
    FROM field_entry f
    JOIN entry_revision r ON r.revision_id = f.public_revision_id
    JOIN business_metrics m ON m.revision_id = r.revision_id
    WHERE f.initiative_id = i.initiative_id AND m.employees IS NOT NULL
    ORDER BY m.reporting_month DESC, r.observed_on DESC, r.received_at DESC, r.revision_id
    LIMIT 1
) latest ON true
WHERE i.initiative_kind = 'business';

CREATE OR REPLACE VIEW public_university_opportunity AS
SELECT opportunity_id, title, problem, closes_on
FROM opportunity
WHERE status = 'open'
  AND (closes_on IS NULL OR closes_on >= (now() AT TIME ZONE 'Pacific/Guadalcanal')::date);

GRANT SELECT ON public_business_profile, public_service_results, public_employment_results,
    public_university_opportunity, pillar, support_type, giving_range TO srca_app_role;
GRANT SELECT (staff_id, identity_provider_subject, role, active) ON staff_user TO srca_app_role;
GRANT SELECT (opportunity_id, title) ON opportunity TO srca_app_role;
GRANT SELECT ON student_team, student_team_identity, application, rubric_criterion,
    application_review, criterion_score, milestone, progress_report, funding_release TO srca_app_role;
GRANT INSERT ON student_team, student_team_identity, application, application_review,
    criterion_score, milestone, progress_report, funding_release TO srca_app_role;
GRANT UPDATE (status, approved_funding_total, approved_currency_code, decided_by, decided_at)
    ON application TO srca_app_role;
GRANT UPDATE (accepted_by, accepted_at) ON progress_report TO srca_app_role;
-- The existing funding-release trigger locks the milestone before checking its cap.
GRANT UPDATE (milestone_number) ON milestone TO srca_app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON site_session TO srca_app_role;
COMMIT;

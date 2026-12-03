-- Apply after site-integration.sql, admin-crm.sql, university-inquiries.sql, and inquiry-submission-protection.sql.
BEGIN;
ALTER TABLE public.application
  ADD COLUMN IF NOT EXISTS contact_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS applicant_name text,
  ADD COLUMN IF NOT EXISTS applicant_phone text,
  ADD COLUMN IF NOT EXISTS public_title text,
  ADD COLUMN IF NOT EXISTS source_inquiry_id bigint REFERENCES public.inquiry(inquiry_id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS application_source_inquiry_idx ON public.application(source_inquiry_id)
  WHERE source_inquiry_id IS NOT NULL;
ALTER TABLE public.progress_report
  ADD COLUMN IF NOT EXISTS submitted_by bigint REFERENCES public.staff_user(staff_id) ON DELETE RESTRICT;

ALTER TABLE public.inquiry_submission
  ADD COLUMN IF NOT EXISTS application_id bigint REFERENCES public.application(application_id) ON DELETE CASCADE,
  ALTER COLUMN inquiry_id DROP NOT NULL;
ALTER TABLE public.crm_email_outbox
  ADD COLUMN IF NOT EXISTS application_id bigint REFERENCES public.application(application_id) ON DELETE CASCADE,
  ALTER COLUMN inquiry_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.inquiry_submission'::regclass
    AND conname='inquiry_submission_one_record') THEN
    ALTER TABLE public.inquiry_submission ADD CONSTRAINT inquiry_submission_one_record
      CHECK (num_nonnulls(inquiry_id, application_id) = 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.crm_email_outbox'::regclass
    AND conname='crm_email_outbox_one_record') THEN
    ALTER TABLE public.crm_email_outbox ADD CONSTRAINT crm_email_outbox_one_record
      CHECK (num_nonnulls(inquiry_id, application_id) = 1
        AND (application_id IS NULL OR (kind='acknowledgment' AND receipt_text IS NOT NULL)));
  END IF;
END;
$$;
CREATE UNIQUE INDEX IF NOT EXISTS university_application_receipt_idx
  ON public.crm_email_outbox(application_id) WHERE application_id IS NOT NULL;

CREATE OR REPLACE VIEW public.default_university_rubric AS
SELECT label, 1::numeric AS weight, 5::numeric AS maximum_score
FROM (VALUES ('Community need'), ('Feasibility'), ('Sustainability'), ('Measuring results')) AS defaults(label);

INSERT INTO public.rubric_criterion(opportunity_id, label, weight, maximum_score)
SELECT o.opportunity_id, d.label, d.weight, d.maximum_score
FROM public.opportunity o CROSS JOIN public.default_university_rubric d
WHERE NOT EXISTS (SELECT FROM public.rubric_criterion c WHERE c.opportunity_id=o.opportunity_id)
ON CONFLICT (opportunity_id, label) DO NOTHING;

-- Publish only approved project titles, the institution, and funded milestone number.
CREATE OR REPLACE VIEW public.public_funded_university_project AS
SELECT DISTINCT ON (a.application_id) a.application_id, COALESCE(a.public_title,o.title) AS title, t.university_name,
       m.milestone_number, f.last_release, o.title AS opportunity_title
FROM public.application a
JOIN public.opportunity o USING (opportunity_id)
JOIN public.student_team t USING (team_id)
JOIN public.milestone m USING (application_id)
JOIN LATERAL (
  SELECT sum(r.amount) AS total, max(r.released_at) AS last_release
  FROM public.funding_release r WHERE r.milestone_id=m.milestone_id
) f ON f.total > 0
WHERE a.status='approved' AND EXISTS (
  SELECT FROM public.progress_report p WHERE p.milestone_id=m.milestone_id AND p.accepted_at IS NOT NULL
)
ORDER BY a.application_id, m.milestone_number DESC;

GRANT SELECT ON public.public_funded_university_project, public.default_university_rubric TO srca_app_role;
GRANT INSERT ON public.opportunity, public.rubric_criterion TO srca_app_role;
GRANT UPDATE (public_title) ON public.application TO srca_app_role;
COMMIT;


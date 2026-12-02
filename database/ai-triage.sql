-- Apply as owner after schema.sql, site-integration.sql, admin-visits.sql and admin-crm.sql.
-- Additive migration. Existing inquiries and CRM ownership are not modified.
BEGIN;
CREATE TABLE IF NOT EXISTS public.ai_triage_context (
  draft_id bigint PRIMARY KEY REFERENCES public.ai_draft(draft_id) ON DELETE CASCADE,
  source_hash text NOT NULL CHECK (length(source_hash)=64),
  result jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS public.ai_triage_attempt (
  attempt_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  inquiry_id bigint NOT NULL REFERENCES public.inquiry(inquiry_id),
  actor_id bigint NOT NULL REFERENCES public.staff_user(staff_id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_triage_attempt_actor_time ON public.ai_triage_attempt(actor_id,created_at);
CREATE INDEX IF NOT EXISTS ai_triage_review_lookup ON public.ai_draft_review(draft_id);
GRANT SELECT, INSERT ON public.ai_draft, public.ai_draft_review, public.ai_triage_context, public.ai_triage_attempt TO srca_app_role;
GRANT USAGE, SELECT ON SEQUENCE public.ai_draft_draft_id_seq, public.ai_draft_review_draft_review_id_seq,
  public.ai_triage_attempt_attempt_id_seq TO srca_app_role;
GRANT UPDATE(draft_id) ON public.ai_draft TO srca_app_role;
GRANT SELECT, INSERT ON public.audit_event TO srca_app_role;
COMMIT;

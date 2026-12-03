-- Apply as owner after the existing AI triage migration. Additive only.
BEGIN;
CREATE TABLE IF NOT EXISTS public.ai_reply_context (
  draft_id bigint PRIMARY KEY REFERENCES public.ai_draft(draft_id) ON DELETE CASCADE,
  source_hash text NOT NULL CHECK (length(source_hash)=64),
  result jsonb NOT NULL
);
GRANT SELECT, INSERT ON public.ai_reply_context TO srca_app_role;
COMMIT;

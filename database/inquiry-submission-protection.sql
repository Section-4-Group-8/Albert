-- Apply as owner after site-integration.sql and admin-crm.sql.
-- Additive receipts preserve idempotency without changing existing inquiries.
BEGIN;
CREATE TABLE IF NOT EXISTS public.inquiry_submission (
  submission_key uuid PRIMARY KEY,
  request_hash text NOT NULL CHECK (length(request_hash)=64),
  inquiry_id bigint NOT NULL REFERENCES public.inquiry(inquiry_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inquiry_submission_hash_idx
  ON public.inquiry_submission(request_hash,created_at DESC);
GRANT SELECT,INSERT ON public.inquiry_submission TO srca_app_role;
COMMIT;

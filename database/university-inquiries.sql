-- Run after schema.sql, site-integration.sql, and admin-crm.sql as the database owner.
BEGIN;
ALTER TABLE public.inquiry ADD COLUMN IF NOT EXISTS opportunity_id bigint
    REFERENCES public.opportunity(opportunity_id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS inquiry_opportunity_idx ON public.inquiry (opportunity_id)
    WHERE opportunity_id IS NOT NULL;
ALTER TABLE public.crm_email_outbox ADD COLUMN IF NOT EXISTS receipt_text text;
COMMIT;

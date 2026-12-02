-- Run as the database owner after schema.sql and admin-visits.sql.
BEGIN;
ALTER TABLE public.inquiry ADD COLUMN IF NOT EXISTS crm_archived_at timestamptz;

CREATE TABLE IF NOT EXISTS public.crm_email_outbox (
    email_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    inquiry_id bigint NOT NULL REFERENCES public.inquiry (inquiry_id),
    kind text NOT NULL CHECK (kind IN ('acknowledgment', 'owner_notification')),
    recipient text NOT NULL,
    owner_id bigint REFERENCES public.staff_user (staff_id),
    attempt_count integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    cancelled_at timestamptz,
    CHECK ((kind = 'owner_notification') = (owner_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS crm_outbox_due_idx ON public.crm_email_outbox (next_attempt_at)
    WHERE sent_at IS NULL AND cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS public.crm_request_limit (
    key text PRIMARY KEY,
    expires_at timestamptz NOT NULL,
    request_count integer NOT NULL CHECK (request_count > 0)
);
CREATE INDEX IF NOT EXISTS crm_request_limit_expires_idx ON public.crm_request_limit (expires_at);
CREATE INDEX IF NOT EXISTS crm_inquiry_contact_idx ON public.inquiry (contact_id, submitted_at DESC, inquiry_id DESC)
    WHERE crm_archived_at IS NULL;
GRANT SELECT ON public.crm_note, public.inquiry_response TO srca_app_role;
GRANT INSERT, DELETE ON public.crm_note TO srca_app_role;
GRANT INSERT ON public.inquiry_response TO srca_app_role;
GRANT UPDATE (body) ON public.crm_note TO srca_app_role;
GRANT UPDATE (name, phone) ON public.contact TO srca_app_role;
GRANT UPDATE (organization_name, status, owner_id) ON public.crm_record TO srca_app_role;
GRANT UPDATE (organization_role), DELETE ON public.crm_contact TO srca_app_role;
GRANT UPDATE (inquiry_type, country_code, subdivision_code, giving_range_code, university_name,
    program_name, message, crm_archived_at) ON public.inquiry TO srca_app_role;
GRANT DELETE ON public.inquiry_pillar, public.inquiry_support TO srca_app_role;
GRANT SELECT, INSERT ON public.crm_email_outbox TO srca_app_role;
GRANT UPDATE (attempt_count, next_attempt_at, sent_at, cancelled_at) ON public.crm_email_outbox TO srca_app_role;
GRANT USAGE ON SEQUENCE public.crm_email_outbox_email_id_seq TO srca_app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_request_limit TO srca_app_role;
COMMIT;

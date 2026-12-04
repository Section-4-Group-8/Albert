-- Apply after the staff, CRM, and AI migrations.
BEGIN;

CREATE TABLE IF NOT EXISTS public.newsletter_subscriber (
    email text PRIMARY KEY CHECK (email = lower(btrim(email)) AND char_length(email) <= 254),
    token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    subscribed_at timestamptz NOT NULL DEFAULT now(),
    unsubscribed_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.newsletter_draft (
    draft_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    starts_on date NOT NULL,
    ends_on date NOT NULL CHECK (ends_on >= starts_on),
    subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 120),
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 8000),
    available_photo_ids uuid[] NOT NULL,
    photo_ids uuid[] NOT NULL CHECK (photo_ids <@ available_photo_ids),
    created_at timestamptz NOT NULL DEFAULT now(),
    revision integer NOT NULL DEFAULT 1,
    queued_at timestamptz
);

-- Newsletter generations share the existing staff and project-wide Gemini budget.
ALTER TABLE public.ai_triage_attempt ALTER COLUMN inquiry_id DROP NOT NULL;

CREATE TABLE IF NOT EXISTS public.newsletter_delivery (
    delivery_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    draft_id uuid REFERENCES public.newsletter_draft(draft_id),
    subscriber_token uuid NOT NULL,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'skipped', 'failed', 'uncertain'))
);
CREATE UNIQUE INDEX IF NOT EXISTS newsletter_welcome_once
    ON public.newsletter_delivery (subscriber_token) WHERE draft_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS newsletter_issue_recipient
    ON public.newsletter_delivery (draft_id, subscriber_token) WHERE draft_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS newsletter_pending_delivery
    ON public.newsletter_delivery (next_attempt_at) WHERE status = 'pending';

-- Preserve explicit opt-ins already recorded in CRM, without sending them a new welcome email.
INSERT INTO public.newsletter_subscriber (email, subscribed_at)
SELECT c.email_normalized, min(i.submitted_at)
FROM public.inquiry i JOIN public.contact c USING (contact_id)
WHERE i.newsletter_opt_in AND i.crm_archived_at IS NULL AND c.email_normalized IS NOT NULL
  AND c.email_normalized = lower(btrim(c.email_normalized))
  AND char_length(c.email_normalized) <= 254
GROUP BY c.email_normalized
ON CONFLICT (email) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON public.newsletter_subscriber, public.newsletter_draft,
    public.newsletter_delivery TO srca_app_role;
COMMIT;

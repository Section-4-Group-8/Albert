-- Apply after schema.sql, site-integration.sql and admin-visits.sql.
BEGIN;
ALTER TABLE public.entry_revision ADD COLUMN IF NOT EXISTS field_sync_state text NOT NULL DEFAULT 'accepted'
    CHECK (field_sync_state IN ('accepted', 'conflict', 'discarded'));
ALTER TABLE public.entry_revision ADD COLUMN IF NOT EXISTS field_sync_promoted_at timestamptz;
ALTER TABLE public.entry_revision ADD COLUMN IF NOT EXISTS field_sync_digest text;
ALTER TABLE public.publication_item ADD COLUMN IF NOT EXISTS original_photo_id uuid;
ALTER TABLE public.item_consent ADD COLUMN IF NOT EXISTS field_signature jsonb;
ALTER TABLE public.item_consent ADD COLUMN IF NOT EXISTS consent_statement text;

CREATE TABLE IF NOT EXISTS public.field_upload_part (
    staff_id bigint NOT NULL REFERENCES public.staff_user(staff_id),
    photo_id uuid NOT NULL,
    part smallint NOT NULL CHECK (part BETWEEN 0 AND 3),
    bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 65536),
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (staff_id, photo_id, part)
);
CREATE INDEX IF NOT EXISTS field_upload_received_idx ON public.field_upload_part(received_at);
CREATE INDEX IF NOT EXISTS field_conflict_entry_idx ON public.entry_revision(entry_id) WHERE field_sync_state='conflict';
CREATE INDEX IF NOT EXISTS field_photo_original_idx ON public.publication_item(original_photo_id) WHERE original_photo_id IS NOT NULL;

GRANT SELECT, INSERT, DELETE ON public.field_upload_part TO srca_app_role;
GRANT UPDATE (field_sync_state, field_sync_promoted_at) ON public.entry_revision TO srca_app_role;
GRANT SELECT (field_signature, consent_statement) ON public.item_consent TO srca_app_role;
GRANT SELECT, INSERT ON public.service_metrics, public.business_metrics TO srca_app_role;

-- Include all reviewed field record types in the existing public photo route.
CREATE OR REPLACE VIEW public.public_visit_photo AS
SELECT vp.item_id, vp.jpeg
FROM public.visit_photo vp JOIN public.publication_item p USING (item_id)
JOIN public.field_entry f ON f.public_revision_id = p.revision_id
WHERE f.entry_type IN ('visit','people_served','business_metrics') AND public.publication_item_is_clear(p.item_id);
COMMIT;


-- Apply as the database owner after admin-visits.sql.
BEGIN;
ALTER TABLE public.visit_photo ADD COLUMN IF NOT EXISTS photo_name text;
CREATE UNIQUE INDEX IF NOT EXISTS visit_photo_name_unique
    ON public.visit_photo (lower(photo_name)) WHERE photo_name IS NOT NULL;
COMMIT;

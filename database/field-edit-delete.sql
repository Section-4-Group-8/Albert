-- Run as the database owner before deploying the matching field app code.
-- This adds the archive marker used when staff remove a visit awaiting review.
BEGIN;
SET search_path TO public;

ALTER TABLE field_entry ADD COLUMN IF NOT EXISTS field_archived_at timestamptz;
GRANT UPDATE (field_archived_at) ON field_entry TO srca_app_role;

COMMIT;

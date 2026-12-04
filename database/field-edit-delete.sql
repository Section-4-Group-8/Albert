-- Run as the database owner before deploying the field app. Safe to rerun.
-- Supports correcting and archiving unpublished field entries.
BEGIN;
SET search_path TO public;

ALTER TABLE field_entry ADD COLUMN IF NOT EXISTS field_archived_at timestamptz;
GRANT UPDATE (field_archived_at, initiative_id, entry_type) ON field_entry TO srca_app_role;

COMMIT;

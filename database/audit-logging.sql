-- Run as the database owner after schema.sql. Safe to rerun.
-- Staff action events are written by the restricted application role and read
-- by admins through the staff portal. The application role receives no update
-- or delete privileges on the audit trail.
BEGIN;

GRANT SELECT, INSERT ON public.audit_event TO srca_app_role;
GRANT USAGE, SELECT ON SEQUENCE public.audit_event_event_id_seq TO srca_app_role;
GRANT SELECT (staff_id, email_display) ON public.staff_user TO srca_app_role;
CREATE INDEX IF NOT EXISTS audit_event_recent_idx
    ON public.audit_event (occurred_at DESC, event_id DESC);

COMMIT;

-- Apply after staff-invitations.sql and audit-logging.sql.
BEGIN;
ALTER TABLE public.staff_user ADD COLUMN IF NOT EXISTS created_at timestamptz,
    ADD COLUMN IF NOT EXISTS credentials_reset_at timestamptz;
ALTER TABLE public.staff_user ALTER COLUMN created_at SET DEFAULT now();
UPDATE public.staff_user s SET created_at = history.created_at
FROM (
    SELECT resource_key, min(occurred_at) AS created_at
    FROM public.audit_event WHERE resource_type='staff_user' AND action='staff_invitation_prepared'
    GROUP BY resource_key
) history
WHERE s.staff_id::text=history.resource_key AND s.created_at IS NULL;
GRANT SELECT (created_at, credentials_reset_at) ON public.staff_user TO srca_app_role;
GRANT UPDATE (role, active, created_at, credentials_reset_at) ON public.staff_user TO srca_app_role;
COMMIT;

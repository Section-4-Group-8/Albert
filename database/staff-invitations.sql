-- Apply after schema.sql, site-integration.sql, and admin-visits.sql.
BEGIN;

CREATE TABLE IF NOT EXISTS public.staff_invitation (
    staff_id bigint PRIMARY KEY REFERENCES public.staff_user(staff_id) ON DELETE CASCADE,
    cognito_username text NOT NULL,
    sent_at timestamptz
);

GRANT SELECT, INSERT ON public.staff_invitation TO srca_app_role;
GRANT UPDATE (sent_at) ON public.staff_invitation TO srca_app_role;
GRANT INSERT (identity_provider_subject, email_normalized, email_display, role)
    ON public.staff_user TO srca_app_role;

COMMIT;

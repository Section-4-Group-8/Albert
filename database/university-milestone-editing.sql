-- Apply as the database owner after university-project-workflow.sql and audit-logging.sql.
BEGIN;
ALTER TABLE public.milestone
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
GRANT UPDATE (deliverable, due_on, planned_amount, revision) ON public.milestone TO srca_app_role;
COMMIT;

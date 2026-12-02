-- Required for the read-only staff inquiry follow-up queue.
-- Run as the database owner after schema.sql has created inquiry_response.
GRANT SELECT ON public.inquiry_response TO srca_app_role;

-- Apply after this repository's database/01-schema.sql.
BEGIN;
ALTER TABLE srca.inquiry ADD COLUMN IF NOT EXISTS crm_archived_at timestamptz;
ALTER TABLE srca.field_entry ADD COLUMN IF NOT EXISTS crm_archived_at timestamptz;
ALTER TABLE srca.entry_revision ADD COLUMN IF NOT EXISTS location_name text;

CREATE TABLE IF NOT EXISTS srca.crm_session (
    sid varchar PRIMARY KEY,
    sess json NOT NULL,
    expire timestamp(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS crm_session_expires_idx ON srca.crm_session (expire);

CREATE TABLE IF NOT EXISTS srca.crm_photo_file (
    item_id uuid PRIMARY KEY REFERENCES srca.publication_item (item_id),
    uploader_id bigint NOT NULL REFERENCES srca.staff_user (staff_id),
    uploaded_at timestamptz NOT NULL DEFAULT now(),
    image_data bytea NOT NULL CHECK (octet_length(image_data) BETWEEN 16 AND 2097152)
);

CREATE TABLE IF NOT EXISTS srca.crm_request_limit (
    key text PRIMARY KEY,
    expires_at timestamptz NOT NULL,
    request_count integer NOT NULL CHECK (request_count > 0)
);

CREATE TABLE IF NOT EXISTS srca.crm_email_outbox (
    email_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    inquiry_id bigint NOT NULL REFERENCES srca.inquiry (inquiry_id),
    kind text NOT NULL CHECK (kind IN ('acknowledgment', 'owner_notification')),
    recipient text NOT NULL,
    owner_id bigint REFERENCES srca.staff_user (staff_id),
    attempt_count integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    cancelled_at timestamptz,
    CHECK ((kind = 'owner_notification') = (owner_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS crm_outbox_due_idx ON srca.crm_email_outbox (next_attempt_at)
    WHERE sent_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS crm_revision_current_idx
    ON srca.entry_revision (entry_id, received_at DESC, revision_id DESC);

INSERT INTO srca.pillar (pillar_code, label) VALUES
    ('job_creation', 'Job Creation'), ('education', 'Education'),
    ('basic_human_needs', 'Basic Human Needs')
ON CONFLICT (pillar_code) DO NOTHING;
INSERT INTO srca.support_type (support_code, label) VALUES
    ('funding', 'Funding'), ('student_projects', 'Student projects'), ('mentoring', 'Mentoring'),
    ('expertise', 'Expertise'), ('in_kind', 'In-kind')
ON CONFLICT (support_code) DO NOTHING;
COMMIT;


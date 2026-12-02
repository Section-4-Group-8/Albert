# SRCA staff CRM

Apply `database/admin-crm.sql` to the existing PostgreSQL database as the schema
owner before deploying this code. It adds CRM grants, archive tracking, and email
queue tables. Existing inquiries appear in the CRM from `public.inquiry`. Use
the standard database setup in README.md for a fresh database.

Sign in at `/admin/login` as an active SRCA administrator and select **CRM**.
**Inquiries** supports assignment, status changes, reply logs, notes, extra
contacts, filters, and CSV export. Deleting an inquiry archives it and retains its
contact history. Repeat submitters use the existing contact and relationship
record. Response targets count five Monday–Friday business days in Solomon
Islands time.

**Field visits** and **Field photos** use the records in **Visits**. Open a visit
to review it, manage its photos, or resolve a sync conflict. Field staff continue
to log visits in the field app.

## Optional email delivery

Set `CRM_MAIL_FROM` to a verified sender, install `@aws-sdk/client-sesv2` as an
app dependency, and grant the Elastic Beanstalk instance role permission to send
from that identity. Set `AWS_REGION` to the sender's SES region and use
`SRCA_SITE_ORIGIN` for the staff portal link.

When configured, new public inquiries queue acknowledgments and notify the
owner if one is assigned. Assigning an owner in the CRM also queues a
notification. The public form has a hidden spam trap and a unique submission key.
The server limits submissions by IP and email before queuing public email.

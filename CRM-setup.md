# SRCA staff CRM

Apply `database/admin-crm.sql` to the existing PostgreSQL database as the schema
owner before deploying this code. It adds CRM grants, archive tracking, and email
queue tables. Existing inquiries appear in the CRM from `public.inquiry`. Use
the standard database setup in README.md for a fresh database.

Before deploying the Projects tab, apply `database/crm-projects.sql` after
`database/crm-businesses.sql`, whose prerequisites are listed at the top of that
migration. Apply both migrations as the database owner if Businesses has not been
set up yet.

Sign in at `/admin/login` as an active SRCA administrator and select **CRM**.
**Inquiries** supports assignment, status changes, reply logs, notes, extra
contacts, filters, and CSV export. Deleting an inquiry archives it and retains its
contact history. Repeat submitters use the existing contact and relationship
record. Response targets count five Monday–Friday business days in Solomon
Islands time.

**Businesses** and **Projects** let admins create and edit profiles, manage map
locations, and attach approved visit photos or upload new ones. Existing field
projects are listed automatically. To publish a project pin directly, enter a
location and both coordinates and check **Publish this project on the Impact
Map**. Clearing that option removes the CRM pin and leaves approved visit pins
visible. University applications, scoring, milestones, and funding are managed
through **University Projects**.

**Field visits** and **Field photos** use the records in **Visits**. Open a visit
to review it, manage its photos, or resolve a sync conflict. Field staff continue
to log visits in the field app.

## Email delivery

For the university application form, follow the [university project database setup](README.md#university-projects).

Set `CRM_MAIL_FROM` to a sender verified in Amazon SES and grant the Elastic
Beanstalk instance role `ses:SendEmail` permission for that identity. Set `AWS_REGION` to the sender's SES region and use
`SRCA_SITE_ORIGIN` for the staff portal link. The SES account needs production
access in that region to deliver to ordinary applicant email addresses.

University project applications queue a copy of the submitted answers in the same
transaction that saves the application. The mail worker sends queued copies once
configured. This receipt is separate from a staff reply.

When configured, new public inquiries queue acknowledgments and notify the
owner if one is assigned. Assigning an owner in the CRM also queues a
notification. The public form has a hidden spam trap and a unique submission key.
The server limits submissions by IP and email before queuing public email.

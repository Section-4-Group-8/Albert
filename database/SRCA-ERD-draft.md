# Albert ERD and INTEX review

This logical PostgreSQL ERD covers the full INTEX client wishlist. Field staff can select one or more pillars per entry, and the selected pillars are saved with each revision.

Sources: Albert.pdf, p. 1. Fall 2026 INTEX Project Week, pp. 2–10.

## CRM

```mermaid
erDiagram
  CONTACT ||--o{ INQUIRY : submits
  CRM_RECORD ||--o{ CRM_CONTACT : includes
  CONTACT ||--o{ CRM_CONTACT : joins
  CRM_RECORD ||--o{ INQUIRY : receives
  CRM_RECORD ||--o{ CRM_NOTE : has
  INQUIRY ||--o{ INQUIRY_PILLAR : selects
  PILLAR ||--o{ INQUIRY_PILLAR : classifies
  INQUIRY ||--o{ INQUIRY_SUPPORT : selects
  SUPPORT_TYPE ||--o{ INQUIRY_SUPPORT : classifies
  INQUIRY ||--o{ INQUIRY_RESPONSE : receives
  CONTACT {
    bigint contact_id PK
    text email UK
    text name
    text phone
  }
  CRM_RECORD {
    bigint crm_record_id PK
    text organization_name
    text status
    bigint owner_id FK
  }
  CRM_CONTACT {
    bigint crm_record_id PK, FK
    bigint contact_id PK, FK
    text organization_role
  }
  CRM_NOTE {
    bigint note_id PK
    bigint crm_record_id FK
    bigint author_id FK
    text body
    timestamptz created_at
  }
  INQUIRY {
    bigint inquiry_id PK
    bigint contact_id FK
    bigint crm_record_id FK
    text inquiry_type
    text country_code
    text subdivision_code
    text giving_range
    text university_name
    text program_name
    text message
    boolean newsletter_opt_in
    timestamptz contact_consent_at
    text source_path
    timestamptz submitted_at
  }
  INQUIRY_PILLAR {
    bigint inquiry_id PK, FK
    text pillar_code PK, FK
  }
  SUPPORT_TYPE {
    text support_code PK
    text label
  }
  INQUIRY_SUPPORT {
    bigint inquiry_id PK, FK
    text support_code PK, FK
  }
  INQUIRY_RESPONSE {
    bigint response_id PK
    bigint inquiry_id FK
    bigint sender_id FK
    text response_kind
    timestamptz sent_at
  }
```

Require a CRM membership for the submitting contact via a composite FK from Inquiry to CRM Contact. Compare normalized emails when matching repeat submitters. An owner, phone and organization may be absent. Giving range is conditional on donor or funder, and university and program are conditional on university. Require at least one pillar and support selection at submission. Calculate the five-business-day flag from submission and the first staff response, excluding acknowledgments. Confirm the business calendar with SRCA.

## Initiatives and offline field data

```mermaid
erDiagram
  INITIATIVE ||--o| BUSINESS_PROFILE : extends
  INITIATIVE ||--o{ FIELD_ENTRY : has
  FIELD_ENTRY ||--|{ ENTRY_REVISION : versions
  ENTRY_REVISION o|--o{ ENTRY_REVISION : branches
  ENTRY_REVISION ||--|{ ENTRY_REVISION_PILLAR : selects
  PILLAR ||--o{ ENTRY_REVISION_PILLAR : classifies
  ENTRY_REVISION ||--o{ ENTRY_REVIEW : receives
  ENTRY_REVISION ||--o| SERVICE_METRICS : reports
  ENTRY_REVISION ||--o| BUSINESS_METRICS : reports
  PILLAR {
    text pillar_code PK
    text label
  }
  INITIATIVE {
    bigint initiative_id PK
    text initiative_kind
    text name
  }
  BUSINESS_PROFILE {
    bigint initiative_id PK, FK
    date started_on
    text description
    text sustainability_progress
  }
  FIELD_ENTRY {
    uuid entry_id PK
    bigint initiative_id FK
    bigint recorder_id FK
    text entry_type
    uuid public_revision_id FK
  }
  ENTRY_REVISION {
    uuid revision_id PK
    uuid entry_id FK
    uuid base_revision_id FK
    bigint author_id FK
    date observed_on
    double_precision latitude
    double_precision longitude
    text note
    timestamptz received_at
  }
  ENTRY_REVISION_PILLAR {
    uuid revision_id PK, FK
    text pillar_code PK, FK
  }
  ENTRY_REVIEW {
    bigint review_id PK
    uuid revision_id FK
    bigint reviewer_id FK
    text decision
    timestamptz reviewed_at
  }
  SERVICE_METRICS {
    uuid revision_id PK, FK
    integer people_served
  }
  BUSINESS_METRICS {
    uuid revision_id PK, FK
    integer employees
    numeric hours
    numeric monthly_revenue
    text currency_code
  }
```

Seed the shared Pillar table with `job_creation` (Job Creation), `education` (Education), and `basic_human_needs` (Basic Human Needs). Use the same three options for field entries and inquiries.

Require at least one pillar for every submitted field revision. Save the revision and its pillar selections in one transaction. The composite primary key prevents duplicate selections. Preserve each competing revision's selections during offline sync and use the selected approved revision's pillars for public filtering. An initiative can appear under multiple pillars through its approved entries. When calculating site-wide totals, aggregate approved entries before joining to pillar selections so a multi-pillar entry contributes only once.

Generate entry and revision UUIDs on the phone. Accept repeat submissions of the same revision once and retain sibling revisions for staff review when two edits share a base. Enforce that base and public revisions belong to the same entry and that the selected public revision has been approved. Entry type controls which metric rows may exist. The business subtype applies only to business initiatives. Validate numeric ranges and GPS bounds. Derive headline results and as-of dates from selected approved revisions. Use the latest eligible employee observation per business for a headcount snapshot. Confirm whether people served counts encounters or unique people before naming the public metric.

## Media, consent and publishing

```mermaid
erDiagram
  ENTRY_REVISION o|--o{ PUBLICATION_ITEM : supplies
  PUBLICATION_ITEM ||--o{ ITEM_CONSENT : requires
  CONSENT_SUBJECT ||--o{ ITEM_CONSENT : covers
  SITE_PAGE ||--o{ PAGE_SECTION : contains
  PAGE_SECTION ||--o{ SECTION_VERSION : versions
  PUBLICATION_ITEM ||--o{ SECTION_ASSET : appears
  SECTION_VERSION ||--o{ SECTION_ASSET : references
  PUBLICATION_ITEM {
    uuid item_id PK
    uuid revision_id FK
    text item_type
    text storage_key
    text story_text
    text alt_text
    boolean consent_review_complete
    timestamptz withdrawn_at
  }
  CONSENT_SUBJECT {
    bigint subject_id PK
    text private_name
  }
  ITEM_CONSENT {
    bigint consent_id PK
    uuid item_id FK
    bigint subject_id FK
    text consent_giver_name
    text consent_giver_role
    boolean guardian_required
    timestamptz granted_at
    timestamptz withdrawn_at
  }
  SITE_PAGE {
    bigint page_id PK
    text slug UK
    text title
  }
  PAGE_SECTION {
    bigint section_id PK
    bigint page_id FK
    text section_key
    integer display_order
  }
  SECTION_VERSION {
    bigint version_id PK
    bigint section_id FK
    bigint editor_id FK
    integer version_number
    text content
    text status
    timestamptz created_at
    timestamptz published_at
  }
  SECTION_ASSET {
    bigint version_id PK, FK
    uuid item_id PK, FK
  }
```

The field-revision link is optional for independently authored content and documents. Each item names its type and carries a storage key for a photo or document, or text for a story. Capture whether the subject required guardian consent at the time of collection and verify guardian eligibility during review. Require active consent for every depicted or featured person. Review must explicitly clear photos with no identifiable people. Withdrawal must revoke public access across map, story and page placements, including cached media. Use unique page/section keys and section/version numbers. Editable business profile content can use versioned page sections, with approved field data supplying headcount and results. Reports and governance documents can use the same versioned placements.

## University projects

```mermaid
erDiagram
  INITIATIVE o|--o{ OPPORTUNITY : relates
  OPPORTUNITY ||--o{ APPLICATION : receives
  STUDENT_TEAM ||--o{ APPLICATION : submits
  OPPORTUNITY ||--|{ RUBRIC_CRITERION : defines
  APPLICATION ||--o{ APPLICATION_REVIEW : receives
  APPLICATION_REVIEW ||--o{ CRITERION_SCORE : records
  RUBRIC_CRITERION ||--o{ CRITERION_SCORE : rates
  APPLICATION ||--o{ MILESTONE : funds
  MILESTONE ||--o{ PROGRESS_REPORT : receives
  MILESTONE ||--o{ FUNDING_RELEASE : triggers
  OPPORTUNITY {
    bigint opportunity_id PK
    bigint initiative_id FK
    text title
    text problem
    date closes_on
    text status
  }
  STUDENT_TEAM {
    bigint team_id PK
    text team_name
    text university_name
    bigint lead_contact_id FK
  }
  APPLICATION {
    bigint application_id PK
    bigint opportunity_id FK
    bigint team_id FK
    text proposal
    text status
    timestamptz submitted_at
    bigint decided_by FK
    timestamptz decided_at
  }
  RUBRIC_CRITERION {
    bigint criterion_id PK
    bigint opportunity_id FK
    text label
    numeric weight
    numeric maximum_score
  }
  APPLICATION_REVIEW {
    bigint application_review_id PK
    bigint application_id FK
    bigint reviewer_id FK
    timestamptz reviewed_at
  }
  CRITERION_SCORE {
    bigint application_review_id PK, FK
    bigint criterion_id PK, FK
    numeric score
    text note
  }
  MILESTONE {
    bigint milestone_id PK
    bigint application_id FK
    integer milestone_number
    text deliverable
    date due_on
    numeric planned_amount
    text currency_code
  }
  PROGRESS_REPORT {
    bigint report_id PK
    bigint milestone_id FK
    text body
    timestamptz submitted_at
    bigint accepted_by FK
    timestamptz accepted_at
  }
  FUNDING_RELEASE {
    bigint release_id PK
    bigint milestone_id FK
    bigint released_by FK
    numeric amount
    timestamptz released_at
  }
```

Freeze rubric criteria after scoring opens to preserve comparability. A review can score only criteria for its application's opportunity. Only approved applications may enter the funding workflow. Require an accepted milestone report before releasing funds and check the total released against the approved milestone amount. The diagram assumes one application per team per opportunity and permits partial funding releases.

## Staff, audit and AI

```mermaid
erDiagram
  STAFF_USER o|--o{ AUDIT_EVENT : performs
  INQUIRY o|--o{ AI_DRAFT : prompts
  AI_DRAFT ||--o{ AI_DRAFT_REVIEW : receives
  STAFF_USER ||--o{ AI_DRAFT_REVIEW : performs
  AI_DRAFT ||--o{ AI_SOURCE : cites
  ENTRY_REVISION o|--o{ AI_SOURCE : supports
  PUBLICATION_ITEM o|--o{ AI_SOURCE : supports
  STAFF_USER {
    bigint staff_id PK
    text identity_provider_subject UK
    text email UK
    text role
    boolean active
  }
  AUDIT_EVENT {
    bigint event_id PK
    bigint actor_id FK
    text action
    text resource_type
    text resource_key
    timestamptz occurred_at
    jsonb change_detail
  }
  AI_DRAFT {
    bigint draft_id PK
    bigint inquiry_id FK
    bigint suggested_owner_id FK
    text suggested_pillar_code FK
    text draft_kind
    text model_identifier
    text suggested_inquiry_type
    text suggested_value
    boolean flagged_spam
    text body
    timestamptz created_at
  }
  AI_DRAFT_REVIEW {
    bigint draft_review_id PK
    bigint draft_id FK
    bigint reviewer_id FK
    text decision
    jsonb override_detail
    text approved_body
    timestamptz reviewed_at
  }
  AI_SOURCE {
    bigint source_id PK
    bigint draft_id FK
    uuid revision_id FK
    uuid item_id FK
    text figure_reference
  }
```

All staff actor FKs in the other diagrams point to Staff User. Owner, reviewer and decision actor fields are optional until assignment or decision where applicable. Use the identity provider for staff authentication and MFA. Audit changes and exports with actor and timestamp. The resource type and key are historical audit metadata. AI drafts for triage and first replies require an inquiry. Donor updates cite approved revision data or consent-cleared stories, including a reference for each figure. Each AI source row references exactly one revision or publication item. Record edits and triage overrides for accuracy evaluation. Require human approval before release. The automatic inbox acknowledgment uses a fixed template, with AI-assisted replies sent by staff.

## Normalization walkthrough for IS 402

| Workbook tab | Transformation to document |
| --- | --- |
| Unnormalized | Transcribe original record groups. Show multiple pillars for both inquiries and field entries, inquiry support types, repeated contacts and notes, and field photos with repeated consent data. |
| 1NF | Expand repeating groups into child rows, including one row per selected pillar for each field revision. Give each photo/story and each consent record its own row. Record single scalar values in each field. |
| 2NF | For each composite relationship, move attributes that depend on only one member out of the relationship. For example, pillar descriptions belong to Pillar, and criterion weight and maximum score belong to Rubric Criterion. |
| 3NF | Separate reusable contact details from the inquiry. Keep pillar labels in Pillar and store field selections in Entry Revision Pillar. Store pages, sections and versions separately. Derive headline figures from approved revisions and the response flag from response history. Verify dependencies against actual business rules. |
| Surrogate keys | Add stable IDs where needed, retaining natural uniqueness such as normalized contact email, page slug, section key within a page, version number within a section, and criterion score per review and criterion. Use client-generated UUIDs for offline entities and composite keys for simple junctions. |

## Brief coverage and handoff

| Area | Gap or acceptance check | Brief |
| --- | --- | --- |
| CRM | Contact dedupe, extra contacts, notes, owner/status history via audit, filters, admin-only CSV, staff notification, fixed acknowledgment, spam protection and five-business-day flag | pp. 3, 5–6 |
| Field app | Multi-select pillars per revision, offline queue and retry, resumable photos, preserve competing edits and their pillar selections, approved-only public map/results, as-of dates, ten entries with photos in airplane mode tested without loss or duplicates | pp. 2, 4–6 |
| Public and CMS | Drafts and versions, role-gated publishing, image/story consent and withdrawal, business start date and sustainability, partners and governance content, preselected inquiry paths | pp. 2–3 |
| University | Application review with criterion scores, milestone reports and funding releases | p. 3 |
| AI | Human approval, source-linked figures, override history, service/cost/fallback documentation, data minimization and at least 30 inquiry test cases | p. 4 |
| IS 402 | Submit Excel with one normalization step per tab plus surrogate-key tab, full ERD with types and cardinality/optionality, PostgreSQL create-and-seed script, and app database reads/writes | p. 7 |
| IS 401 and 403 | Daily FigJam PNGs and sprint evidence, Trello backlog/burndown/time tracking, staff login and meaningful metric, cookies, external API and code comments | pp. 6–7 |
| IS 404 | Beanstalk load balancing configured across AZs, custom DNS and HTTPS redirect, PostgreSQL on RDS/Aurora, database credentials via Secrets Manager, merged PR, handoff PDF with infrastructure evidence, architecture, DB grants and cost estimates | pp. 8–9 |
| Client handoff | MFA, audit, tested daily backup restore, privacy/consent, email DNS setup, accessibility, low-bandwidth limits, staff runbook and unaided publish/approve/export demo | pp. 3–5 |
| Presentation | Explain client wish-list changes, disclose AI use, demo what works, call out unfinished scope and describe ownership/costs | pp. 9–10 |


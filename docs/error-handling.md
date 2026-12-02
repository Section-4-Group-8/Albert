# Validation and error handling

Checked December 1, 2026. Related Trello task:
Handle validation, database, and unexpected server errors.

## Changes

- Expected validation/authentication messages are deliberately authored with
  `httpError`. Database/dependency messages are never passed straight to a visitor,
  even if the exception includes an HTTP status. HTML output is escaped.
- Oversized forms receive 413 with instructions to shorten the submission or
  attach fewer photos. Unreadable forms receive 400; unsupported formats receive
  415. Blank pillar/support selections are rejected before a transaction starts.
- Database errors are classified by code, not by parsing their private messages:
  duplicate/changed records and business-rule conflicts receive 409; selected
  invalid-value/constraint errors receive 400; connection outages receive 503.
  Unexpected bugs/configuration failures receive 500 with a generic message.
- API errors are JSON and page errors use public/staff HTML layouts. Responses
  include `Cache-Control: no-store`. Missing routes use consistent 404 responses.
- Server/database logs retain a bounded error code and a fixed context label.
  They omit raw messages, SQL, submitted content, tokens, and connection strings.
- Transactions preserve the original error if ROLLBACK also fails. A connection
  with failed cleanup is discarded rather than returned to the pool.

## Local validation

`npm test` runs the HTTP/error checks and existing role-access regression tests.
Final result: 29 passed, zero failures; the local-database test is opt-in and
was run separately with a passing result.
These tests use the real Express application or staff middleware with fictional
database/session data and cannot reach RDS. Checks cover invalid input, oversized
forms, parser error classification, safe HTML/JSON, outage versus unexpected-error
statuses, redacted logging, missing pages, late write failures, successful commit,
and failed rollback cleanup.

An additional opt-in test was run against the existing local PostgreSQL 18 server:

```
SRCA_LOCAL_DB_TEST=1 node --test test/local-transaction.test.js
```

It is hardcoded to the local `/tmp` socket, port 5431, database `postgres`, and
the current local user. It creates only connection-local TEMP tables with
fictional data, which disappear on disconnect. An intentional CHECK failure on
the final inquiry-support insert left zero rows in contact, CRM record, CRM
membership, inquiry, pillar, and support test tables. A subsequent successful
save committed one of each; retrying the same submission key still left one
of each. No existing application tables were modified and no AWS services were
used for these tests.

## Scope and follow-up

This change covers the active public, staff, and university routes and their
shared transaction helper. The separate unmounted `crm/` module has its own
error handler and should be reviewed when it is integrated. No AWS configuration,
credentials, database grants, or deployments are changed here.

After review/merge, deploy the reviewed version to Sydney and smoke-test a bad
submission and a missing page over HTTPS. Do not interrupt the live database
just to demonstrate an outage. Collect version and response evidence without
including personal data or secrets. Local tests do not establish live RDS
failure behavior or replace the backup-restore test.

A connection lost while COMMIT is in progress can have an uncertain outcome;
the app does not automatically retry writes. The public inquiry's existing
submission key makes retries idempotent. Do not promise that every network
failure means no write committed.

References: [Express error handling](https://expressjs.com/en/guide/error-handling/)
and [PostgreSQL error codes](https://www.postgresql.org/docs/current/errcodes-appendix.html).

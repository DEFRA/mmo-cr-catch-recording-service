# mmo-cr-catch-recording-service

Core delivery platform Node.js Backend Template.

- [Requirements](#requirements)
  - [Node.js](#nodejs)
- [Local development](#local-development)
  - [Setup](#setup)
  - [Development](#development)
  - [Testing](#testing)
  - [Production](#production)
  - [Npm scripts](#npm-scripts)
  - [Update dependencies](#update-dependencies)
  - [Formatting](#formatting)
    - [Windows prettier issue](#windows-prettier-issue)
- [API endpoints](#api-endpoints)
- [Development helpers](#development-helpers)
  - [MongoDB Locks](#mongodb-locks)
  - [Proxy](#proxy)
- [Docker](#docker)
  - [Development image](#development-image)
  - [Production image](#production-image)
  - [Docker Compose](#docker-compose)
  - [Dependabot](#dependabot)
  - [SonarCloud](#sonarcloud)
- [Licence](#licence)
  - [About the licence](#about-the-licence)

## Requirements

### Node.js

Please install [Node.js](http://nodejs.org/) `>= v24` and [npm](https://nodejs.org/) `>= v11`. You will find it
easier to use the Node Version Manager [nvm](https://github.com/creationix/nvm)

To use the correct version of Node.js for this application, via nvm:

```bash
cd mmo-cr-catch-recording-service
nvm use
```

## Local development

### Setup

Install application dependencies:

```bash
npm install
```

Copy [`.env.example`](./.env.example) to `.env` and adjust values for your local environment (every
value has a safe default in `src/config.js` if left unset — see
[`docs/api-endpoints.md`](./docs/api-endpoints.md) for which routes need the Entra and User Profile Service settings and the
Reference Data Service URLs configured to function; see
[`docs/entra-authentication.md`](./docs/entra-authentication.md)):

```bash
cp .env.example .env
```

### Git hooks

Install git hooks (optional)

```bash
npm run git:hooks
```

### Development

To run the application in `development` mode run:

```bash
npm run dev
```

### Testing

To test the application run:

```bash
npm run test
```

### Production

To mimic the application running in `production` mode locally run:

```bash
npm start
```

### Npm scripts

All available Npm scripts can be seen in [package.json](./package.json).
To view them in your command line run:

```bash
npm run
```

### Update dependencies

To update dependencies use [npm-check-updates](https://github.com/raineorshine/npm-check-updates):

> The following script is a good start. Check out all the options on
> the [npm-check-updates](https://github.com/raineorshine/npm-check-updates)

```bash
ncu --interactive --format group
```

### Formatting

#### Windows prettier issue

If you are having issues with formatting of line breaks on Windows update your global git config by running:

```bash
git config --global core.autocrlf false
```

## API endpoints

See [`docs/api-endpoints.md`](./docs/api-endpoints.md) for the complete, current list of every endpoint
this service exposes (Catch Records, vessel favourites and skippers, platform health).

| Endpoint             | Description                    |
| :------------------- | :----------------------------- |
| `GET: /health`       | Health                         |
| `GET: /example    `  | Example API (remove as needed) |
| `GET: /example/<id>` | Example API (remove as needed) |
| `GET: /openapi.json` | The OpenAPI contract as JSON   |
| `GET: /openapi.yaml` | The OpenAPI contract as YAML   |

### Authentication tenants

Protected routes need a signed Microsoft Entra access token from one of two trusted tenants: the customer
(fisher) tenant (`ENTRA_USER_*`; the old `ENTRA_ISSUER`, `ENTRA_AUDIENCE` and `ENTRA_OIDC_METADATA_URL` names are
a deprecated fallback) and the optional workforce (staff) tenant (`ENTRA_STAFF_*`, all three or none). The tenant
is chosen by exact `iss` match and determines the caller kind (`user` or `staff`); staff may use only the six
`catch-record.admin.*` capabilities. `ADMIN_ROUTES_ENABLED` (default `false`) is the roll-back switch for the
`/v1/admin` routes. See [`docs/entra-authentication.md`](./docs/entra-authentication.md) and
[`docs/configuration-decisions.md`](./docs/configuration-decisions.md).

### Admin UI Support metadata

Records carry server-owned admin metadata (creator snapshot, channel, late-submission flag, receipt time,
retained-catch flag, amendment and submission history) and history events carry an actor, channel and
sequence. None of it appears in the fisher API. `CHANNEL_CLIENT_MAP` (client registration to permitted channels)
and `LATE_SUBMISSION_THRESHOLD_DAYS` (unset means never late) configure it; see
[`docs/configuration-decisions.md`](./docs/configuration-decisions.md).

### Staff amendments

A staff caller holding `catch-record.admin.amend` can amend and resubmit a record that has been submitted at least
once through the existing `PUT`, `PATCH`, `POST .../submission` and `POST .../edit-start` routes. The amendment is
attributed to the staff member (recorded on the `helpline` channel), the record keeps its owner, and fisher
responses show only `MMO staff`. See [`docs/catch-recording-authorisation.md`](./docs/catch-recording-authorisation.md).

### Admin metadata migration

One-off, resumable scripts back-fill the admin metadata on records submitted earlier:
`npm run migrate:preflight`, `migrate:backfill-admin-metadata`, `migrate:backfill-history-sequence`,
`migrate:rebuild-catch-entries` and `migrate:reconcile` (all support `--dry-run`, `--record`, `--after` and
`--batch-size`). They need `USER_PROFILE_SERVICE_URL`/`USER_PROFILE_SERVICE_TOKEN` and
`BACKFILL_REFERENCE_DATA_BEARER_TOKEN` for display names and vessel admin ports (both optional; gaps are
reported). See the [runbook](./docs/catch-recording-operational-runbook.md) for the deployment order and rollback.

### Admin search and detail

When `ADMIN_ROUTES_ENABLED` is `true`, staff holding `catch-record.admin.read` can search submitted records
(`GET /v1/admin/catch-records`) and read one submission (`GET /v1/admin/catch-records/{reference}`). See
[`docs/api-endpoints.md`](./docs/api-endpoints.md) and [`docs/configuration-decisions.md`](./docs/configuration-decisions.md).

### Admin catch entries (Trip breakdown)

`GET /v1/admin/catch-entries` (`catch-record.admin.read-breakdown`) searches a derived `catch-entries` read model:
one row per gear and catch of each record's latest submitted version, refreshed on every submission (a failed
refresh is logged and never fails the submission). `ADMIN_FACET_CACHE_TTL_SECONDS` (default `300`) is how long the
species, gear, port and admin port vocabularies behind the contains filters are cached in each process.

### Admin submissions, artifacts and history

Staff can list a record's submission versions (`.../{reference}/submissions`, `catch-record.admin.read`),
download the stored PDF or JSON artifact (`.../submissions/{n}/pdf|json`, `catch-record.admin.export`) and read
the trip timeline (`.../{reference}/history`, `catch-record.admin.read-history`). Fisher history keeps `limit`
and gains optional `page`/`pageSize`; staff actors appear to fishers as `MMO staff`.

### Admin trip notes

Staff holding `catch-record.admin.read` can list a record's notes (`GET .../{reference}/notes`, newest first) and
staff holding `catch-record.admin.note` can add one (`POST`, 1-2,000 characters, optional `Idempotency-Key`). Notes
are immutable, stored in their own `catch-record-notes` collection, never returned by a fisher endpoint, and add a
`NOTE_ADDED` history event.

### Admin CSV exports

Staff holding `catch-record.admin.export` can download the records a search would list
(`GET /v1/admin/catch-records/export`), and staff holding BOTH `catch-record.admin.export` and
`catch-record.admin.read-breakdown` can download the Trip breakdown with each trip's notes
(`GET /v1/admin/catch-entries/export`). Both take the same filters as the matching search (paging is
ignored), stream UTF-8 RFC 4180 CSV with `Cache-Control: no-store` and a
`<name>-<yyyy-mm-dd>.csv` attachment name, show dates as `d MMMM yyyy` in Europe/London and prefix any text cell
starting with `=`, `+`, `-`, `@`, a tab or a carriage return with `'`. `EXPORT_MAX_ROWS` (default `50000`) caps
an export: a filter matching more rows is refused with `422 EXPORT_TOO_LARGE` before anything is streamed (the
response carries the limit, never a count) and the file itself is hard-limited to the cap. Rows are read through
one batched cursor, so memory does not grow with the row count. Each export is logged as `trip-data-exported`
(filter names, rows, caller); while the audit outbox is enabled it is also recorded as a durable `TRIP_DATA_EXPORTED`
audit event.

### Audit outbox

Admin UI Support audit events (trip created, submitted, received, amendment started, amended, note added, artifact
downloaded, data exported) are queued in the `audit-outbox` collection and relayed to the User Profile Service
`POST /v1/audit-events`. A lifecycle event is derived from the `catch-record-history` entry written by the same
operation and shares its id; a failure to queue never fails the catch operation. A relay in one instance at a
time (the `mongo-locks` leader lock) delivers batches idempotently on `eventId` and retries with exponential
backoff, so a User Profile Service outage only delays audit delivery. `AUDIT_OUTBOX_ENABLED` (default `false`)
switches emission on; do not enable it until the User Profile Service endpoint, `USER_PROFILE_SERVICE_URL` and
`USER_PROFILE_SERVICE_TOKEN` exist. The `AUDIT_RELAY_*` and `AUDIT_ALERT_OLDEST_PENDING_MINUTES` settings are in
[`docs/configuration-decisions.md`](./docs/configuration-decisions.md); monitoring is in the
[runbook](./docs/catch-recording-operational-runbook.md#audit-outbox).

### OpenAPI contract

[`src/openapi/openapi.yaml`](./src/openapi/openapi.yaml) is the version-controlled OpenAPI 3.1 contract
describing every endpoint above exactly as implemented. It is maintained **manually** alongside route
changes — there is no generator — and is kept honest by `src/openapi/openapi-contract.test.js`, which
fails the build if a route is added, removed, or changed without the contract being updated to match.

The same committed file is also served at runtime, unauthenticated, at `GET /openapi.json` (parsed to
JSON) and `GET /openapi.yaml` (the raw YAML), so a consumer can fetch the current contract directly
from a running instance of the service instead of needing repository access.

Validate or lint it locally with:

```bash
npm run openapi:lint
```

This runs [Redocly CLI](https://redocly.com/docs/cli/)'s `recommended` ruleset (config:
[`redocly.yaml`](./redocly.yaml)) and is also run in CI and in `npm run git:pre-commit-hook`. When you
add, remove, or change a route, Joi schema, status code, or error response, update
`src/openapi/openapi.yaml` in the same change — `npm test` will fail otherwise.

## Development helpers

### MongoDB Locks

If you require a write lock for Mongo you can acquire it via `server.locker` or `request.locker`:

```javascript
async function doStuff(server) {
  const lock = await server.locker.lock('unique-resource-name')

  if (!lock) {
    // Lock unavailable
    return
  }

  try {
    // do stuff
  } finally {
    await lock.free()
  }
}
```

Keep it small and atomic.

You may use **using** for the lock resource management.
Note test coverage reports do not like that syntax.

```javascript
async function doStuff(server) {
  await using lock = await server.locker.lock('unique-resource-name')

  if (!lock) {
    // Lock unavailable
    return
  }

  // do stuff

  // lock automatically released
}
```

Helper methods are also available in `/src/helpers/mongo-lock.js`.

### Proxy

We are using forward-proxy which is set up by default. Services are automatically configured with the proxy environment variables when deployed.

Node.js 24 uses these variables to route outbound HTTP(S) requests through the proxy:

NODE_USE_ENV_PROXY=1
HTTPS_PROXY=...
NO_PROXY=...

No additional proxy configuration is required in the service.

## Logging

Every JS file logs through `src/common/helpers/logging/trace-log.js` (`logInfo`, `logWarn`, `logDebug`,
`logError`), which writes bracketed messages:
`[JOURNEY][REFERENCE][ENTITY][JS_FUNCTION][MESSAGE][extra...]`, for example:

```js
logInfo({
  journey: 'DOCUMENT-SUBMISSION',
  reference,
  entity: 'SUBMIT',
  fn: 'submitDocument',
  message: 'SUCCESS'
})
// [DOCUMENT-SUBMISSION][GBR-2026-SD-BF36AD237][SUBMIT][submitDocument][SUCCESS]
```

Journey, entity and message tokens are free-form literal strings written inline and chosen per function
(upper-kebab-case recommended); there is no constants file. The `REFERENCE` token is omitted when no reference is known.

Never log tokens, Authorization headers, emails, names, addresses or request bodies. See
[ADR 0007](docs/adr/0007-structured-traceable-log-message-format.md); the Catch Record reference is the only
vessel-derived value allowed in logs per [ADR 0008](docs/adr/0008-exception-log-catch-record-reference.md).

The log structure `[JOURNEY][REFERENCE][ENTITY][JS_FUNCTION]` reaches OpenSearch exactly as written, and everything
after it is masked for personal data first:

- **Structure tokens** must not contain words the CDP log pipeline masks: `user`, `USER`, `username`, `name`, `Name`,
  `NAME` (and surname/firstname/lastname), `address`, `street`, `postcode`, `pass` or `password`. Where a function name
  contains one, log a clear alias instead (for example `credential` for `password`, `account` for `user`).
  `src/common/helpers/logging/log-structure.cdp.test.js` fails the build if a token would be masked.
- **MESSAGE and data** (and `error.message` / `error.stack` in `logError`) have email addresses, UK phone numbers,
  postcodes, National Insurance numbers, bearer tokens/JWTs, URI credentials and MongoDB duplicate-key values masked
  by `pii-mask.js`, then go through the CDP pipeline as they are. CDP may mask further words there; that is expected.

## Docker

Build:

```bash
docker build --no-cache --tag mmo-cr-catch-recording-service .
```

Run:

```bash
docker run -e PORT=3001 -p 3001:3001 mmo-cr-catch-recording-service
```

### Docker Compose

A local environment with:

- Floci for AWS services (S3, SQS, SNS etc)
- Redis
- MongoDB
- This service.
- A commented out frontend example.

```bash
docker compose up --build -d
```

Mock AWS resources can be created when Floci starts up by editing the scripts in `./compose/floci/start.d/`.
MongoDB records can also be created when Mongo starts by editing the scripts in `./compose/mongo/`.

See [`docs/manual-testing-guide.md`](./docs/manual-testing-guide.md) for a
complete walkthrough of starting the service this way and testing it manually with `curl`.

### Dependabot

We have added an example dependabot configuration file to the repository. You can enable it by renaming
the [.github/example.dependabot.yml](.github/example.dependabot.yml) to `.github/dependabot.yml`

### SonarCloud

Instructions for setting up SonarCloud can be found in [sonar-project.properties](./sonar-project.properties)

## Licence

THIS INFORMATION IS LICENSED UNDER THE CONDITIONS OF THE OPEN GOVERNMENT LICENCE found at:

<http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3>

The following attribution statement MUST be cited in your products and applications when using this information.

> Contains public sector information licensed under the Open Government license v3

### About the licence

The Open Government Licence (OGL) was developed by the Controller of Her Majesty's Stationery Office (HMSO) to enable
information providers in the public sector to license the use and re-use of their information under a common open
licence.

It is designed to encourage use and re-use of information freely and flexibly, with only a few conditions.

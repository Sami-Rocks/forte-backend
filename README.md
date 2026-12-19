# Forte Backend

Central reporting and availability monitoring for Gathera, Studio 282, Relay and Idaba Eats.

## Run locally

Use Node.js 24 or newer. Provision Postgres using Neon CLI and run `neon deploy` from this directory. Set `DATABASE_URL` in the shell, `.env.local` or `.env` (if both files exist, `.env` takes precedence). Keep database credentials and all API tokens server-side.

```sh
npm ci
npm run build
npm test
npm start
```

Startup creates the `forte_monitoring` schema and tables. The default address is `127.0.0.1:4190`. For container hosting set `HOST=0.0.0.0` and `NODE_ENV=production`, use HTTPS at the ingress, and provision secrets through your hosting platform. Production requires a reporting token and configured ingestion tokens to be at least 32 characters, and all tokens must be distinct. Generate one random token per role (e.g. `openssl rand -hex 32`). Configure only products you wish to enable.

See `.env.example`. Read APIs fail closed when no reporting token is set. The console must call through an authenticated server-side proxy; never put the reporting token in browser bundles. Products receive only their own ingestion token. Rotate tokens by updating the relevant secret and restarting.

## API v1

| Method & endpoint | Authentication | Result |
| --- | --- | --- |
| GET /health | None | Liveness |
| GET /ready | None | Database readiness |
| GET /api/v1/apps | Reporting token | Product registry, monitoring status, metric labels |
| GET /api/v1/uptime | Reporting token | Downtime and incidents |
| GET /api/v1/metrics | Reporting token | Financial, activity and infrastructure records, totals and daily trends |
| GET /api/v1/overview | Reporting token | Availability, metrics and current alerts |
| GET /api/v1/alerts | Reporting token | Active outage, stale monitor and stale report alerts |
| PUT /api/v1/apps/:appId/reports | Product-specific token | Submit or replace one UTC day's summary |

Send the token as `Authorization: Bearer <token>`. Read endpoints support `?app=gathera` (omit for all products); period endpoints support `days=7,30,90` (default 30). Metrics include the current UTC day; uptime uses a rolling time window.

See [Reporting contract](docs/reporting-contract.md) for the complete integration specification.

## Availability and alerts

Configure each product's health URL server-side. A 2xx status passes; redirects are not followed. Two consecutive failed checks open an incident. The first successful check closes it. Incident times follow the probe cadence. An open incident accrues through the last recorded check, and the API does not count monitoring gaps as downtime. An app without a health URL is unconfigured; a stale check is unknown. The report includes successful/failed probe counts, expected checks, successful-check percentage, average and p95 successful-response latency. Successful-check percentage is not time-based uptime; compare observed and expected sample counts. Historical downtime is estimated from observations, not a guaranteed complete uptime percentage.

Run one continuously available monitoring process per configuration; a scale-to-zero instance will not monitor continuously. Alerts are derived from stored observations on read; they are not yet delivered via email, SMS or push and cannot be acknowledged. A configured product with no report for today or yesterday produces a stale-report warning.

## Tests

`npm test` runs validation, aggregation and request-handler contract tests without a database. Enable live HTTP and persistence tests via:

```sh
TEST_DATABASE_URL=<disposable-postgres-url> npm test
```

Use a disposable test database, never production. Integration tests write test observations and reports.

### Pull reporting from connected products

The backend now reads the dedicated reporting APIs from Gathera, Studio 282 and
Idaba Eats on demand (7/30/90 inclusive UTC dates). Their documented production
origins and /health targets are configured by default. Relay has no verified
reporting contract yet. Set server-only secrets in the Forte Cloud Run service:

| Forte runtime variable | Matching product runtime variable |
| --- | --- |
| `GATHERA_REPORTING_TOKEN` | Gathera SMS: `FORTE_REPORTING_API_TOKEN` |
| `STUDIO_282_REPORTING_TOKEN` | Studio 282: `FORTE_REPORTING_TOKEN` |
| `IDABA_EATS_REPORTING_TOKEN` | Idaba: `FORTE_REPORTING_TOKEN` |

Use Secret Manager and never place these values in frontend or Git configuration.
Each token must match the deployed product's dedicated reporting credential, and
differ from all other tokens. Optional `<PRODUCT>_REPORTING_ORIGIN` overrides
accept HTTPS origins only. `<PRODUCT>_HEALTH_URL` still overrides the health URL.

Authenticated `GET /api/v1/overview` returns product-native data in
`metrics.sources`, and `GET /api/v1/metrics` returns it in `sources`.
Each source section independently reports connected, unconfigured, unavailable,
or unsupported; totals include known days only and nulls remain unknown.
Source finance is **not** merged into the existing Forte cash ledger: paid
order values, gross merchant sales, service fees and verified SMS purchases are
not interchangeable with Forte cash or net earnings. No product data is mutated.

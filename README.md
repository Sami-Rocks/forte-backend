# Forte Backend

The Forte Console reporting API currently covers uptime for Gathera, Studio 282, Relay and Idaba Eats.

## Run locally

Use Node.js 24 or newer. Provision the Postgres service with Neon CLI and run `neon deploy` from this directory. The API reads its connection string from `DATABASE_URL` in `.env.local`, `.env`, or the shell. If both files are present, `.env` takes precedence. Keep the URL server-side.

```sh
npm ci
npm run build
npm start
```

Startup initializes the `forte_monitoring` schema. The server listens on `127.0.0.1:4190` by default. Refer to `.env.example` for the reporting token and app health URLs. Each URL is configured server-side. Checks expect a 2xx response at the configured URL.

| GET endpoint | Result |
| --- | --- |
| `/health` | API liveness |
| `/api/v1/apps` | Registry and current check results |
| `/api/v1/uptime?days=30&app=gathera` | Downtime and incidents. Days can be 7, 30, or 90. Omit the app to include all apps. |

When `REPORTING_TOKEN` is set, pass it as a Bearer token to the reporting endpoints. A Console integration should call through a server-side proxy so the token stays out of browser code.

Two consecutive failed checks open an incident. The first successful check closes it. Incident times follow the probe cadence. An open incident accrues through the latest recorded check. An app with no configured health URL reports `unconfigured`, and checks that go stale show `unknown`.

Run one monitoring process per configuration. The reporting API currently has no finance or activity feeds.

## Integration test

Run `TEST_DATABASE_URL=<disposable Postgres URL> npm test` to verify a failing service, persisted incident, and recovery using the HTTP API.

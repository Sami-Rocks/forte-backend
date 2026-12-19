import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { sourceReports } from './sources.js';
import { appStatus, uptimeReport } from './reporting.js';
import { InputError, metricsReport, validateReport, dateString } from './metrics.js';

const digest = (value) => createHash('sha256').update(value).digest();
const matches = (token, request) => Boolean(token && timingSafeEqual(digest('Bearer ' + token), digest(request.headers.authorization ?? '')));
const readRoutes = new Set(['/api/v1/apps', '/api/v1/uptime', '/api/v1/metrics', '/api/v1/overview', '/api/v1/alerts']);

function json(response, status, body, headers = {}) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function unauthorized(response) {
  return json(response, 401, { error: 'Unauthorized' }, { 'www-authenticate': 'Bearer' });
}

async function readBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw Object.assign(new Error('Content-Type must be application/json'), { status: 415 });
  }
  const maxBytes = 16_384;
  if (Number(request.headers['content-length']) > maxBytes) {
    throw Object.assign(new Error('Request body too large'), { status: 413 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new InputError('Invalid JSON'); }
}

function alertsFor(apps, uptime, metrics, now) {
  const alerts = [];
  for (const app of apps) {
    const status = uptime.apps.find((value) => value.id === app.id);
    const recent = metrics.apps.find((value) => value.id === app.id);
    const incident = uptime.incidents.find((value) => value.appId === app.id && value.endedAt === null);
    if (incident) alerts.push({ id: 'incident:' + incident.id, appId: app.id, type: 'outage', severity: 'critical', startedAt: incident.startedAt });
    if (app.url && status.status === 'unknown') alerts.push({ id: 'monitor:' + app.id, appId: app.id, type: 'monitor_stale', severity: 'warning' });
    if (app.ingestToken && (!recent.latestReportDate || recent.latestReportDate < dateString(now - 86_400_000))) {
      alerts.push({ id: 'report:' + app.id, appId: app.id, type: 'report_stale', severity: 'warning', latestReportDate: recent.latestReportDate });
    }
  }
  return alerts;
}

export function createHandler(config, store) {
  return async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const ingest = /^\/api\/v1\/apps\/([a-z0-9-]+)\/reports$/.exec(url.pathname);
      const isHealth = ['/health', '/ready'].includes(url.pathname);
      if (!ingest && !isHealth && !readRoutes.has(url.pathname)) return json(response, 404, { error: 'Route not found' });
      const method = ingest ? 'PUT' : 'GET';
      if (request.method !== method) return json(response, 405, { error: 'Method not allowed' }, { allow: method });
      if (url.pathname === '/health') return json(response, 200, { status: 'ok' });
      if (url.pathname === '/ready') {
        try { await store.ping(); return json(response, 200, { status: 'ready' }); }
        catch { return json(response, 503, { status: 'unavailable' }); }
      }
      if (ingest) {
        const app = config.apps.find(({ id }) => id === ingest[1]);
        // The same response for unknown and unauthorized apps avoids disclosing configured credentials.
        if (!matches(app?.ingestToken, request)) return unauthorized(response);
        const report = validateReport(await readBody(request));
        const result = await store.saveReport(app.id, report);
        if (result === 'conflict') return json(response, 409, { error: 'Revision is stale or already used for different data' });
        return json(response, result === 'created' ? 201 : 200, { status: result, appId: app.id, date: report.date, revision: report.revision });
      }
      if (!config.token) return json(response, 503, { error: 'Reporting authentication is not configured' });
      if (!matches(config.token, request)) return unauthorized(response);
      const now = Date.now();
      const id = url.searchParams.get('app');
      const apps = id === null ? config.apps : config.apps.filter((app) => app.id === id);
      if (!apps.length) return json(response, 404, { error: 'App not found' });
      if (url.pathname === '/api/v1/apps') {
        const statuses = await Promise.all(apps.map((app) => appStatus(app, store, now, config.interval)));
        return json(response, 200, { apps: statuses.map((status, index) => ({
          ...status, primaryMetric: apps[index].primaryMetric, secondaryMetric: apps[index].secondaryMetric,
          reportingEnabled: Boolean(apps[index].ingestToken || apps[index].sourceToken),
        })) });
      }
      const days = Number(url.searchParams.get('days') ?? 30);
      if (![7, 30, 90].includes(days)) return json(response, 400, { error: 'days must be 7, 30, or 90' });
      if (url.pathname === '/api/v1/uptime') return json(response, 200, await uptimeReport(apps, store, days, now, config.interval));
      if (url.pathname === '/api/v1/metrics') {
        const [metrics, sources] = await Promise.all([metricsReport(apps, store, days, now), sourceReports(apps, days, now)]);
        return json(response, 200, { ...metrics, sources });
      }
      const [uptime, metrics, sources] = await Promise.all([
        uptimeReport(apps, store, days, now, config.interval), metricsReport(apps, store, days, now),
        sourceReports(apps, days, now),
      ]);
      const alerts = alertsFor(apps, uptime, metrics, now);
      if (url.pathname === '/api/v1/alerts') return json(response, 200, { asOf: new Date(now).toISOString(), alerts });
      return json(response, 200, { uptime, metrics: { ...metrics, sources }, alerts });
    } catch (error) {
      if ([400, 413, 415].includes(error.status)) return json(response, error.status, { error: error.message }, error.status === 413 ? { connection: 'close' } : {});
      // Avoid including request bodies, credentials or database connection details in logs.
      console.error('Reporting request failed', error.code ?? error.name);
      if (!response.headersSent) return json(response, 500, { error: 'Internal server error' });
      response.destroy();
    }
  };
}

export function createApi(config, store) {
  const server = createServer(createHandler(config, store));
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}

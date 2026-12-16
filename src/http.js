import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { appStatus, uptimeReport } from './reporting.js';

const digest = (value) => createHash('sha256').update(value).digest();

function json(response, status, body, headers = {}) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

export function createApi(config, store) {
  const expectedToken = config.token && digest(`Bearer ${config.token}`);
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed' }, { allow: 'GET' });
      if (url.pathname === '/health') return json(response, 200, { status: 'ok' });
      if (!['/api/v1/apps', '/api/v1/uptime'].includes(url.pathname)) {
        return json(response, 404, { error: 'Route not found' });
      }
      if (expectedToken && !timingSafeEqual(expectedToken, digest(request.headers.authorization ?? ''))) {
        return json(response, 401, { error: 'Unauthorized' }, { 'www-authenticate': 'Bearer' });
      }

      const now = Date.now();
      if (url.pathname === '/api/v1/apps') {
        return json(response, 200, { apps: await Promise.all(config.apps.map((app) => appStatus(app, store, now, config.interval))) });
      }

      const days = Number(url.searchParams.get('days') ?? 30);
      if (![7, 30, 90].includes(days)) return json(response, 400, { error: 'days must be 7, 30, or 90' });
      const id = url.searchParams.get('app');
      const apps = id === null ? config.apps : config.apps.filter((app) => app.id === id);
      if (!apps.length) return json(response, 404, { error: 'App not found' });
      return json(response, 200, await uptimeReport(apps, store, days, now, config.interval));
    } catch (error) {
      console.error('Reporting request failed', error);
      return json(response, 500, { error: 'Internal server error' });
    }
  });
}

import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { readConfig } from '../src/config.js';
import { createHandler } from '../src/http.js';
import { dateString, metricsReport, validateReport } from '../src/metrics.js';

const now = Date.parse('2026-12-18T12:00:00Z');
const report = (date = '2026-12-18', revision = 1) => ({
  schemaVersion: 1, date, revision, currency: 'GHS',
  finance: { cashCollectedMinor: 10000, expensesMinor: 2500, outstandingMinor: 3000 },
  activity: { primaryCount: 10, secondaryCount: 30, activeUsers: 4 },
  infrastructure: { hostingCostMinor: 1000, databaseCostMinor: 500, otherCostMinor: 0, requestCount: 100, errorCount: 2 },
});
const config = readConfig({ REPORTING_TOKEN: 'reader', GATHERA_INGEST_TOKEN: 'gathera-writer', RELAY_INGEST_TOKEN: 'relay-writer' });

function memoryStore() {
  const rows = new Map();
  return {
    async ping() {},
    async snapshot() { return { last: null, active: false, history: [] }; },
    async listReports(ids, from, through) {
      return [...rows.values()].filter((row) => ids.includes(row.appId) && row.date >= from && row.date <= through);
    },
    async saveReport(id, value) {
      const key = id + ':' + value.date;
      const old = rows.get(key);
      if (old && old.revision >= value.revision) {
        const { appId, ...payload } = old;
        return old.revision === value.revision && JSON.stringify(payload) === JSON.stringify(value) ? 'unchanged' : 'conflict';
      }
      rows.set(key, { ...value, appId: id });
      return old ? 'updated' : 'created';
    },
  };
}

test('configuration prevents cross-role credential reuse and insecure production setup', () => {
  assert.throws(() => readConfig({ REPORTING_TOKEN: 'x', RELAY_INGEST_TOKEN: 'x' }), /distinct/);
  assert.throws(() => readConfig({ NODE_ENV: 'production' }), /Production/);
});

test('validates dates, amount units, allowed fields, counts and null sections', () => {
  assert.deepEqual(validateReport(report(), now), report());
  for (const invalid of [
    { ...report(), date: '2026-02-30' }, { ...report(), date: '2026-12-19' },
    { ...report(), revision: 0 }, { ...report(), currency: 'USD' },
    { ...report(), appId: 'relay' },
    { ...report(), finance: { ...report().finance, expensesMinor: 0.5 } },
    { ...report(), infrastructure: { ...report().infrastructure, errorCount: 101 } },
    { ...report(), finance: null, activity: null, infrastructure: null },
  ]) assert.throws(() => validateReport(invalid, now), { status: 400 });
  assert.equal(validateReport({ ...report(), finance: null }, now).finance, null);
});

test('rollups do not sum balance snapshots, fabricate missing data or count daily users as unique', async () => {
  const store = memoryStore();
  await store.saveReport('gathera', report('2026-12-17'));
  await store.saveReport('gathera', { ...report(), finance: { ...report().finance, outstandingMinor: 1500 } });
  const result = await metricsReport(config.apps, store, 7, now);
  const app = result.apps[0];
  assert.equal(app.finance.cashCollectedMinor, 20000);
  assert.equal(app.finance.netCashMinor, 15000);
  assert.equal(app.finance.outstandingMinor, 1500);
  assert.equal(app.activity.activeUserDays, 8);
  assert.equal(app.infrastructure.totalCostMinor, 3000);
  assert.equal(app.finance.coverageDays, 2);
  assert.equal(result.apps[1].finance, null);
  assert.equal(result.trend[0].cashCollectedMinor, null);
  assert.equal(result.totals.finance.outstandingMinor, null);
  const single = await metricsReport([config.apps[0]], store, 7, now);
  assert.equal(single.totals.finance.outstandingMinor, 1500);
  assert.equal(single.totals.finance.outstandingAsOf, '2026-12-18');
});

test('HTTP contract: auth, scoped writes, retries, corrections, reporting, alerts and invalid payloads', async (t) => {
  const store = memoryStore();
  const handler = createHandler(config, store);
  const request = async (url, method, token, body) => {
    const bytes = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
    const input = Readable.from(bytes.length ? [bytes] : []);
    Object.assign(input, { url, method, headers: {
      authorization: 'Bearer ' + token, 'content-type': 'application/json', 'content-length': String(bytes.length),
    } });
    const output = {
      writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; },
      end(data) { this.data = data; },
      async json() { return JSON.parse(this.data); },
    };
    await handler(input, output);
    return output;
  };
  const endpoint = '/api/v1/apps/gathera/reports';
  const send = (token, body, path = endpoint) => request(path, 'PUT', token, body);
  const get = (path, token = 'reader') => request(path, 'GET', token);
  const value = report(dateString(Date.now()));
  assert.equal((await get('/health', '')).status, 200);
  assert.equal((await get('/ready', '')).status, 200);
  assert.equal((await get('/api/v1/metrics', '')).status, 401);
  assert.equal((await get('/api/v1/metrics', 'gathera-writer')).status, 401);
  assert.equal((await send('reader', value)).status, 401);
  assert.equal((await send('relay-writer', value)).status, 401);
  assert.equal((await send('gathera-writer', value, '/api/v1/apps/relay/reports')).status, 401);
  assert.equal((await send('gathera-writer', { ...value, date: 'bad' })).status, 400);
  assert.equal((await send('gathera-writer', value)).status, 201);
  assert.equal((await (await send('gathera-writer', value)).json()).status, 'unchanged');
  const correction = { ...value, revision: 2, finance: { ...value.finance, cashCollectedMinor: 12000 } };
  assert.equal((await (await send('gathera-writer', correction)).json()).status, 'updated');
  assert.equal((await send('gathera-writer', value)).status, 409);
  assert.equal((await send('gathera-writer', { ...correction, activity: null })).status, 409);
  const overview = await (await get('/api/v1/overview?days=7')).json();
  assert.equal(overview.metrics.totals.finance.cashCollectedMinor, 12000);
  assert.equal(overview.metrics.records.length, 1);
  assert.ok(overview.alerts.some((alert) => alert.appId === 'relay' && alert.type === 'report_stale'));
  assert.ok(!overview.alerts.some((alert) => alert.appId === 'gathera' && alert.type === 'report_stale'));
  assert.ok(overview.alerts.some((alert) => alert.appId === 'gathera' && alert.type === 'monitor_stale'));
  assert.equal((await get('/api/v1/metrics?app=unknown')).status, 404);
  assert.equal((await get('/api/v1/metrics?days=8')).status, 400);
  const large = await send('gathera-writer', { ...value, extra: 'a'.repeat(18000) });
  assert.equal(large.status, 413);
  assert.equal((await get('/api/v1/apps')).status, 200);
  const registry = await (await get('/api/v1/apps')).json();
  assert.ok(!JSON.stringify(registry).includes('gathera-writer'));
});

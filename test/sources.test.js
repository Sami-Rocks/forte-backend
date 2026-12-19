import test from 'node:test';
import assert from 'node:assert/strict';
import { sources, sourceReports, normalizeSourceReport } from '../src/sources.js';
import { readConfig } from '../src/config.js';

const date = '2026-12-19';
const now = Date.parse(date);
function payload(def, kind, values = {}) {
  return { from: date, to: date, timezone: 'UTC', currency: 'GHS', [def.rows]: [{ date, ...Object.fromEntries(Object.keys(def[kind]).map(key => [key, null])), ...values }] };
}
test('all product adapters preserve source data, zeros, and missing values', async () => {
  for (const [id, definition] of Object.entries(sources)) {
    const key = Object.keys(definition.activity)[0];
    const app = { id, sourceOrigin: definition.origin, sourceToken: 'dedicated-token' };
    const result = await sourceReports([app], 1, now, async (url, options) => {
      assert.equal(url.origin, definition.origin);
      assert.equal(options.headers.authorization, 'Bearer dedicated-token');
      assert.equal(options.redirect, 'error');
      assert.equal(url.searchParams.get('from'), date);
      const kind = url.pathname.split('/').at(-1);
      return Response.json(payload(definition, kind, kind === 'activity' ? { [key]: 0 } : {}));
    });
    assert.equal(result[0].activity.status, 'connected');
    assert.equal(result[0].activity.metrics[0].total, 0);
    assert.equal(result[0].activity.metrics[1].total, null);
    assert.equal(result[0].finance.metrics[0].total, null);
    assert.ok(!JSON.stringify(result).includes(app.sourceToken));
  }
});
test('source reports fail independently and unconfigured sources never fetch', async () => {
  const app = { id: 'gathera', sourceOrigin: sources.gathera.origin, sourceToken: 'token' };
  const result = await sourceReports([app, { id: 'studio-282' }, { id: 'relay' }], 1, now, async url => {
    if (url.pathname.endsWith('finance')) return new Response('', { status: 401 });
    return Response.json(payload(sources.gathera, 'activity'));
  });
  assert.equal(result[0].activity.status, 'connected');
  assert.deepEqual(result[0].finance, { status: 'unavailable', reason: 'HTTP 401' });
  assert.equal(result[1].finance.status, 'unconfigured');
  assert.equal(result[2].activity.status, 'unsupported');
});
test('reject malformed or incomplete reports and unsafe values', () => {
  const def = sources.gathera;
  const valid = payload(def, 'activity');
  assert.throws(() => normalizeSourceReport(def, 'activity', { ...valid, rows: [] }, date, date));
  assert.throws(() => normalizeSourceReport(def, 'activity', payload(def, 'activity', { sms_campaigns_accepted: -1 }), date, date));
  assert.throws(() => normalizeSourceReport(def, 'finance', { ...payload(def, 'finance'), currency: 'USD' }, date, date));
});
test('source credentials are separate; health is configured for known products', () => {
  const config = readConfig({ GATHERA_REPORTING_TOKEN: 'gathera' });
  assert.equal(config.apps.find(app => app.id === 'gathera').url.href, sources.gathera.origin + '/health');
  assert.equal(config.apps.find(app => app.id === 'relay').url, undefined);
  assert.throws(() => readConfig({ GATHERA_REPORTING_TOKEN: 'same', REPORTING_TOKEN: 'same' }));
  assert.throws(() => readConfig({ GATHERA_REPORTING_ORIGIN: 'http://example.com' }));
});

test('uses the configured STUDIO282_REPORTING_TOKEN safely', () => {
  const getToken = env => readConfig(env).apps.find(app => app.id === 'studio-282').sourceToken;
  assert.equal(getToken({ STUDIO282_REPORTING_TOKEN: 'configured' }), 'configured');
  assert.equal(getToken({ STUDIO_282_REPORTING_TOKEN: 'legacy' }), 'legacy');
  assert.throws(() => getToken({ STUDIO282_REPORTING_TOKEN: 'one', STUDIO_282_REPORTING_TOKEN: 'two' }), /disagree/);
  assert.throws(() => readConfig({ REPORTING_TOKEN: 'reused', STUDIO282_REPORTING_TOKEN: 'reused' }), /distinct/);
});

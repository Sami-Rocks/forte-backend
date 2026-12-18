import assert from 'node:assert/strict';
import test from 'node:test';
import { dateString } from '../src/metrics.js';

test('Postgres persists revisions and serializes concurrent writes', {
  skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to a disposable Postgres database',
}, async (t) => {
  const { openStore } = await import('../src/store.js');
  const store = await openStore(process.env.TEST_DATABASE_URL);
  t.after(() => store.close());
  const id = 'test-' + crypto.randomUUID();
  const date = dateString(Date.now());
  const report = {
    schemaVersion: 1, date, revision: 1, currency: 'GHS',
    finance: { cashCollectedMinor: 100, expensesMinor: 20, outstandingMinor: 0 },
    activity: null, infrastructure: null,
  };
  assert.equal(await store.saveReport(id, report), 'created');
  assert.equal(await store.saveReport(id, report), 'unchanged');
  assert.equal(await store.saveReport(id, { ...report, finance: null }), 'conflict');
  const results = await Promise.all([2, 3].map((revision) => store.saveReport(id, { ...report, revision })));
  assert.ok(results.includes('updated'));
  assert.equal(await store.saveReport(id, report), 'conflict');
  const [row] = await store.listReports([id], date, date);
  assert.equal(row.revision, 3);
  assert.deepEqual(row.finance, report.finance);
  assert.ok(row.receivedAt);
  assert.deepEqual(await store.listReports(['does-not-exist'], date, date), []);
  await store.ping();
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig } from '../src/config.js';
import { createApi } from '../src/http.js';
import { startMonitor } from '../src/monitor.js';

async function listen(server, cleanup) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function waitFor(read, condition) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (condition(value)) return value;
    await delay(60);
  }
  assert.fail('Monitoring state did not update in time');
}

test('HTTP outage and recovery are written to Postgres and served by the reporting API', {
  skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to a disposable Postgres database',
}, async (t) => {
  const { openStore } = await import('../src/store.js');
  const cleanup = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
  });

  let status = 200;
  const target = await listen(createServer((_request, response) => {
    response.writeHead(status).end();
  }), cleanup);
  const config = {
    ...readConfig({ GATHERA_HEALTH_URL: target, REPORTING_TOKEN: 'integration-test' }),
    interval: 250,
  };
  const store = await openStore(process.env.TEST_DATABASE_URL);
  cleanup.push(() => store.close());
  const api = await listen(createApi(config, store), cleanup);
  cleanup.push(startMonitor(config, store));
  const endpoint = `${api}/api/v1/uptime?days=7&app=gathera`;
  const headers = { authorization: 'Bearer integration-test' };
  const read = async () => (await fetch(endpoint, { headers })).json();

  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(`${api}/api/v1/uptime?days=14`, { headers })).status, 400);
  const list = await (await fetch(`${api}/api/v1/apps`, { headers })).json();
  assert.equal(list.apps.length, 4);
  assert.equal(list.apps.find(({ id }) => id === 'relay').status, 'unconfigured');
  const up = await waitFor(read, (value) => value.apps?.[0].status === 'operational');
  assert.equal(up.incidents.length, 0);
  status = 503;
  const down = await waitFor(read, (value) => value.apps?.[0].status === 'down');
  assert.equal(down.apps[0].lastCheck.httpStatus, 503);
  assert.equal(down.incidents.length, 1);
  assert.equal(down.incidents[0].endedAt, null);
  status = 200;
  const restored = await waitFor(read, (value) => value.apps?.[0].status === 'operational');
  assert.equal(restored.incidents[0].id, down.incidents[0].id);
  assert.ok(restored.incidents[0].endedAt);
});

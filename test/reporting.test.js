import assert from 'node:assert/strict';
import test from 'node:test';
import { uptimeReport } from '../src/reporting.js';

test('uptime reports preserve sample coverage rather than fabricate availability', async () => {
  const now = 1_800_000_000_000;
  const configured = { id: 'gathera', name: 'Gathera', monitorId: 'monitor' };
  const missing = { id: 'relay', name: 'Relay' };
  const store = {
    async snapshot() {
      return {
        last: { checkedAt: now - 1000, result: 'pass' },
        active: false,
        history: [{ id: '1', startedAt: now - 600_000, endedAt: now - 300_000 }],
      };
    },
    async probeStats() { return { total: 10, passed: 8, averageLatencyMs: 50, p95LatencyMs: 80 }; },
  };
  const result = await uptimeReport([configured, missing], store, 7, now, 60_000);
  assert.equal(result.apps[0].downtimeSeconds, 300);
  assert.equal(result.apps[0].probes.successfulCheckPercent, 80);
  assert.equal(result.apps[0].probes.expectedChecks, 10080);
  assert.equal(result.apps[0].probes.failed, 2);
  assert.equal(result.apps[1].probes, null);
  assert.equal(result.apps[1].downtimeSeconds, null);
  store.probeStats = async () => ({ total: 0, passed: 0, averageLatencyMs: null, p95LatencyMs: null });
  const empty = await uptimeReport([configured], store, 7, now, 60_000);
  assert.equal(empty.apps[0].downtimeSeconds, null);
  assert.equal(empty.apps[0].probes.successfulCheckPercent, null);
});

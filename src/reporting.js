const day = 86_400_000;
const isoDate = (value) => value == null ? null : new Date(value).toISOString();

function formatStatus(app, { last, active }, now, interval) {
  const { id, name, category, monitorId } = app;
  const identity = { id, name, category };
  if (!monitorId) return { ...identity, status: 'unconfigured', lastCheck: null };

  let status = 'unknown';
  if (last && now - last.checkedAt <= 3 * interval) {
    if (active) status = 'down';
    else status = last.result === 'pass' ? 'operational' : 'checking';
  }
  return {
    ...identity,
    status,
    lastCheck: last ? { ...last, checkedAt: isoDate(last.checkedAt) } : null,
  };
}

const snapshot = (app, store, now, from) => app.monitorId
  ? store.snapshot(app.monitorId, now, from)
  : { last: null, active: false, history: [] };

export async function appStatus(app, store, now, interval) {
  return formatStatus(app, await snapshot(app, store, now), now, interval);
}

export async function uptimeReport(apps, store, days, now, interval) {
  const from = now - days * day;
  const incidents = [];
  const summaries = await Promise.all(apps.map(async (app) => {
    const reading = await snapshot(app, store, now, from);
    const status = formatStatus(app, reading, now, interval);
    if (!app.monitorId || !status.lastCheck) return { ...status, downtimeSeconds: null, probes: null };
    const counts = await store.probeStats(app.monitorId, from, now);
    const probes = {
      ...counts,
      failed: counts.total - counts.passed,
      successfulCheckPercent: counts.total ? 100 * counts.passed / counts.total : null,
      expectedChecks: Math.floor(days * day / interval),
    };
    let downtimeMs = 0;

    for (const record of reading.history) {
      const through = Math.min(now, record.endedAt ?? Date.parse(status.lastCheck.checkedAt));
      const elapsed = Math.max(0, through - Math.max(from, record.startedAt));
      downtimeMs += elapsed;
      incidents.push({
        id: record.id,
        appId: app.id,
        startedAt: isoDate(record.startedAt),
        endedAt: isoDate(record.endedAt),
        downtimeSeconds: Math.floor(elapsed / 1000),
      });
    }
    return { ...status, downtimeSeconds: counts.total ? Math.floor(downtimeMs / 1000) : null, probes };
  }));

  incidents.sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  return { days, from: isoDate(from), asOf: isoDate(now), apps: summaries, incidents };
}

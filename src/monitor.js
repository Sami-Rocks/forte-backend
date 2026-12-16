export async function probe(url, signal) {
  const started = performance.now();
  let result;
  let httpStatus = null;

  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      headers: { 'user-agent': 'Forte-Uptime/1.0' },
    });
    httpStatus = response.status;
    result = response.ok ? 'pass' : 'http_error';
    await response.body?.cancel();
  } catch (error) {
    if (signal.aborted) return null;
    result = error.name === 'TimeoutError' ? 'timeout' : 'network_error';
  }

  return {
    result,
    httpStatus,
    checkedAt: Date.now(),
    latencyMs: Math.round(performance.now() - started),
  };
}

export function startMonitor({ apps, interval }, store) {
  const targets = apps.filter(({ url }) => url);
  if (!targets.length) return async () => {};
  const controller = new AbortController();
  let timer;
  let current;

  function run() {
    current = Promise.allSettled(targets.map(async ({ url, monitorId }) => {
      const check = await probe(url, controller.signal);
      if (check && !controller.signal.aborted) await store.record(monitorId, check, interval);
    })).then((results) => {
      for (const result of results) {
        if (result.status === 'rejected') console.error('Could not record an uptime check', result.reason);
      }
      if (!controller.signal.aborted) timer = setTimeout(run, interval);
    });
  }
  run();

  return async () => {
    controller.abort();
    clearTimeout(timer);
    await current;
  };
}

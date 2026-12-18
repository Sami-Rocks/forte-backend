const DAY = 86_400_000;
const LIMIT = 100_000_000_000;
const sections = {
  finance: ['cashCollectedMinor', 'expensesMinor', 'outstandingMinor'],
  activity: ['primaryCount', 'secondaryCount', 'activeUsers'],
  infrastructure: ['hostingCostMinor', 'databaseCostMinor', 'otherCostMinor', 'requestCount', 'errorCount'],
};

export class InputError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError(label + ' must be an object');
  if (Object.keys(value).some((key) => !keys.includes(key)) || keys.some((key) => !Object.hasOwn(value, key))) {
    throw new InputError(label + ' must contain exactly: ' + keys.join(', '));
  }
}

export function dateString(timestamp) { return new Date(timestamp).toISOString().slice(0, 10); }

export function validateReport(body, now = Date.now()) {
  object(body, ['schemaVersion', 'date', 'revision', 'currency', ...Object.keys(sections)], 'report');
  if (body.schemaVersion !== 1) throw new InputError('schemaVersion must be 1');
  if (body.currency !== 'GHS') throw new InputError('currency must be GHS');
  if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) throw new InputError('date must be YYYY-MM-DD');
  const parsed = Date.parse(body.date);
  if (!Number.isFinite(parsed) || dateString(parsed) !== body.date || parsed < Date.UTC(2000, 0, 1) || body.date > dateString(now)) {
    throw new InputError('date must be a valid UTC date between 2000-01-01 and today');
  }
  if (!Number.isSafeInteger(body.revision) || body.revision < 1) throw new InputError('revision must be a positive integer');
  for (const [section, keys] of Object.entries(sections)) {
    if (body[section] === null) continue;
    object(body[section], keys, section);
    for (const key of keys) {
      const value = body[section][key];
      if (!Number.isSafeInteger(value) || value < 0 || value > LIMIT) throw new InputError(section + '.' + key + ' must be a nonnegative integer <= ' + LIMIT);
    }
  }
  if (Object.keys(sections).every((key) => body[key] === null)) throw new InputError('At least one metric section is required');
  if (body.infrastructure && body.infrastructure.errorCount > body.infrastructure.requestCount) throw new InputError('errorCount cannot exceed requestCount');
  // Canonical order makes equivalent retries identical regardless of JSON key order.
  return {
    schemaVersion: 1, date: body.date, revision: body.revision, currency: 'GHS',
    ...Object.fromEntries(Object.entries(sections).map(([section, keys]) => [
      section, body[section] === null ? null : Object.fromEntries(keys.map((key) => [key, body[section][key]])),
    ])),
  };
}

export function reportWindow(days, now) {
  const through = dateString(now);
  return { from: dateString(Date.parse(through) - (days - 1) * DAY), through };
}

const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);

function summarize(rows, section) {
  const entries = rows.filter((row) => row[section] !== null);
  if (!entries.length) return null;
  const values = entries.map((row) => row[section]);
  const coverageDays = entries.length;
  if (section === 'finance') {
    const cashCollectedMinor = sum(values, 'cashCollectedMinor');
    const expensesMinor = sum(values, 'expensesMinor');
    return {
      coverageDays, cashCollectedMinor, expensesMinor,
      netCashMinor: cashCollectedMinor - expensesMinor,
      outstandingMinor: values.at(-1).outstandingMinor,
      outstandingAsOf: entries.at(-1).date,
    };
  }
  if (section === 'activity') return {
    coverageDays, primaryCount: sum(values, 'primaryCount'), secondaryCount: sum(values, 'secondaryCount'),
    activeUserDays: sum(values, 'activeUsers'),
  };
  const totals = Object.fromEntries(sections.infrastructure.map((field) => [field, sum(values, field)]));
  return { coverageDays, ...totals, totalCostMinor: totals.hostingCostMinor + totals.databaseCostMinor + totals.otherCostMinor };
}

export async function metricsReport(apps, store, days, now) {
  const { from, through } = reportWindow(days, now);
  const records = await store.listReports(apps.map((app) => app.id), from, through);
  const summaries = apps.map(({ id, name, category, primaryMetric, secondaryMetric }) => {
    const rows = records.filter((row) => row.appId === id).sort((a, b) => a.date.localeCompare(b.date));
    return {
      id, name, category, primaryMetric, secondaryMetric,
      reportedDays: rows.length,
      latestReportDate: rows.at(-1)?.date ?? null,
      ...Object.fromEntries(Object.keys(sections).map((section) => [section, summarize(rows, section)])),
    };
  });
  const trend = Array.from({ length: days }, (_, i) => {
    const date = dateString(Date.parse(from) + i * DAY);
    const rows = records.filter((row) => row.date === date);
    const metric = (section, field) => {
      const values = rows.filter((row) => row[section] !== null).map((row) => row[section][field]);
      return values.length ? sum(values.map((value) => ({ value })), 'value') : null;
    };
    return {
      date, reportingApps: rows.length,
      financeReportingApps: rows.filter((row) => row.finance !== null).length,
      activityReportingApps: rows.filter((row) => row.activity !== null).length,
      cashCollectedMinor: metric('finance', 'cashCollectedMinor'), expensesMinor: metric('finance', 'expensesMinor'),
      primaryCount: metric('activity', 'primaryCount'),
    };
  });
  const finance = summaries.map((app) => app.finance).filter(Boolean);
  const activity = summaries.map((app) => app.activity).filter(Boolean);
  const infrastructure = summaries.map((app) => app.infrastructure).filter(Boolean);
  return {
    days, from, through, asOf: new Date(now).toISOString(), currency: 'GHS', apps: summaries, records, trend,
    totals: {
      finance: finance.length ? {
        reportingApps: finance.length, cashCollectedMinor: sum(finance, 'cashCollectedMinor'),
        expensesMinor: sum(finance, 'expensesMinor'), netCashMinor: sum(finance, 'netCashMinor'),
        // Different balance dates must not be misleadingly combined.
        outstandingMinor: finance.length === apps.length && finance.every((row) => row.outstandingAsOf === finance[0].outstandingAsOf)
          ? sum(finance, 'outstandingMinor') : null,
        outstandingAsOf: finance.length === apps.length && finance.every((row) => row.outstandingAsOf === finance[0].outstandingAsOf)
          ? finance[0].outstandingAsOf : null,
      } : null,
      activity: activity.length ? { reportingApps: activity.length, primaryCount: sum(activity, 'primaryCount'),
        secondaryCount: sum(activity, 'secondaryCount'), activeUserDays: sum(activity, 'activeUserDays') } : null,
      infrastructure: infrastructure.length ? { reportingApps: infrastructure.length,
        totalCostMinor: sum(infrastructure, 'totalCostMinor'), requestCount: sum(infrastructure, 'requestCount'),
        errorCount: sum(infrastructure, 'errorCount') } : null,
    },
  };
}

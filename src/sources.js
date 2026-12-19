import { reportWindow } from './metrics.js';

// Source-specific definitions preserve the meaning of each upstream aggregate.
export const sources = {
  gathera: {
    origin: 'https://gathera-sms-backend-664701584808.us-east4.run.app', rows: 'rows',
    activity: { sms_campaigns_accepted: 'SMS campaigns accepted', sms_segments_accepted: 'SMS segments accepted', visitor_check_ins: 'Visitor check-ins', member_check_ins: 'Member check-ins' },
    finance: { gross_payments_collected: 'Verified SMS purchases (gross)', refunds: 'Refunds', payment_fees: 'Payment fees', forte_earnings: 'Forte earnings' },
  },
  'studio-282': {
    origin: 'https://sm-backend--twenty-onetees.us-east4.hosted.app', rows: 'daily',
    activity: { paid_orders_by_order_date: 'Paid orders by order date', users_registered: 'Users registered' },
    finance: { paid_order_value_by_order_date: 'Paid order value by order date', service_fees_by_order_date: 'Combined service fees by order date', shop_owner_payouts: 'Recorded shop owner payouts', gross_payments_collected: 'Gross payments collected', refunds: 'Refunds', payment_fees: 'Payment fees', forte_earnings: 'Forte earnings' },
  },
  'idaba-eats': {
    origin: 'https://idaba-backend-461266198992.us-east1.run.app', rows: 'days',
    activity: { completedOrders: 'Completed orders', onlineOrdersCreated: 'Online orders created', walkInOrdersCreated: 'Walk-in orders created' },
    finance: { merchantSalesMinor: 'Merchant sales on completion date', grossPaymentsCollectedMinor: 'Gross payments collected', posPaymentsRecordedMinor: 'Recorded POS payments', posRefundsRecordedMinor: 'Recorded POS refunds', paystackOrderPaymentsRecordedMinor: 'Recorded Paystack order payments (may include tests)', paystackStandalonePaymentsRecordedMinor: 'Recorded standalone Paystack payments (may overlap or include tests)', refundsMinor: 'All refunds', paymentFeesMinor: 'Payment fees', forteEarningsMinor: 'Forte earnings' },
  },
};

const DAY = 86_400_000;
const MAX_BYTES = 512_000;

async function boundedJson(response) {
  if (!response.body) throw new Error('empty_response');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw new Error('response_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function normalizeSourceReport(definition, kind, payload, from, through) {
  if (payload?.from !== from || payload.to !== through || payload.timezone !== 'UTC' ||
      (kind === 'finance' && payload.currency !== 'GHS')) throw new Error('invalid_range_or_currency');
  const labels = definition[kind];
  const input = payload[definition.rows];
  const count = (Date.parse(through) - Date.parse(from)) / DAY + 1;
  if (!Array.isArray(input) || input.length !== count) throw new Error('invalid_daily_coverage');
  const rows = input.map((row, i) => {
    const date = new Date(Date.parse(from) + i * DAY).toISOString().slice(0, 10);
    if (row?.date !== date) throw new Error('invalid_day');
    return { date, ...Object.fromEntries(Object.keys(labels).map((key) => {
      const value = row[key];
      if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new Error('invalid_metric');
      return [key, value];
    })) };
  });
  const metrics = Object.entries(labels).map(([key, label]) => {
    const known = rows.filter((row) => row[key] !== null);
    const total = known.reduce((sum, row) => sum + row[key], 0);
    if (!Number.isSafeInteger(total)) throw new Error('invalid_total');
    return { key, label, total: known.length ? total : null, coverageDays: known.length };
  });
  return { status: 'connected', metrics, rows };
}

async function fetchSection(app, kind, from, through, fetcher) {
  if (!app.sourceToken) return { status: 'unconfigured' };
  const definition = sources[app.id];
  try {
    const url = new URL('/api/v1/forte/' + kind, app.sourceOrigin);
    url.search = new URLSearchParams({ from, to: through }).toString();
    const response = await fetcher(url, { headers: { authorization: 'Bearer ' + app.sourceToken, accept: 'application/json' }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return { status: 'unavailable', reason: 'HTTP ' + response.status };
    return normalizeSourceReport(definition, kind, await boundedJson(response), from, through);
  } catch {
    return { status: 'unavailable', reason: 'Request failed or invalid response' };
  }
}

export async function sourceReports(apps, days, now, fetcher = fetch) {
  const { from, through } = reportWindow(days, now);
  return Promise.all(apps.map(async (app) => {
    if (!sources[app.id]) return { appId: app.id, activity: { status: 'unsupported' }, finance: { status: 'unsupported' } };
    const [activity, finance] = await Promise.all(['activity', 'finance'].map((kind) => fetchSection(app, kind, from, through, fetcher)));
    return { appId: app.id, activity, finance };
  }));
}

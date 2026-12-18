# FORTE product reporting contract — v1

## Credentials and product IDs

Forte supplies the HTTPS API base URL and one unique write-only credential per product. Supported IDs are `gathera`, `studio-282`, `relay`, and `idaba-eats`. Do not use the console reporting credential in product backends. A product cannot report for another app. Never send PII such as customer names, phone numbers, emails or order details. Send only daily aggregate metrics.

## Daily snapshot

Call `PUT /api/v1/apps/{appId}/reports` with `Content-Type: application/json` and `Authorization: Bearer <product-specific-token>`.

```json
{
  "schemaVersion": 1,
  "date": "2026-12-18",
  "revision": 1,
  "currency": "GHS",
  "finance": {
    "cashCollectedMinor": 25000,
    "expensesMinor": 6000,
    "outstandingMinor": 1000
  },
  "activity": {
    "primaryCount": 15,
    "secondaryCount": 40,
    "activeUsers": 12
  },
  "infrastructure": {
    "hostingCostMinor": 2000,
    "databaseCostMinor": 500,
    "otherCostMinor": 0,
    "requestCount": 1500,
    "errorCount": 3
  }
}
```

- Date is a UTC calendar day, not a timestamp. Today may be an incomplete day; reports can be revised. Every snapshot represents the full day to date, not increments. Send zero for a measured zero, or null for an entire unavailable section. Supply at least one section; all three section keys are required.
- Revision is a positive safe integer, monotonically increasing within each product/date. Persist revisions at the sending backend and retry exactly the same payload after a network failure. A larger revision replaces the entire snapshot; omitted or null sections are not carried forward. Reordering JSON keys does not change payload equality.
- Monetary values are nonnegative integer Ghana pesewas (100 = GH₵1). Counts are nonnegative integers. Each numeric metric is bounded by 100 billion. No floats, unexpected fields, future dates or mixed currency are accepted.
- Finance measures **FORTE-attributable cash collected and cash expenses**, not gross merchant sales or merchant profit. For Idaba, report FORTE's earned service fees actually collected, not the restaurant's total order value. Cash expenses include infrastructure costs where paid and attributable. Outstanding is the end-of-day receivable balance, not new unpaid revenue. Net cash is cash collected minus expenses, not an accounting profit calculation. Infrastructure costs are informational breakdowns and are never added again to finance expenses. Products should supply net collected cash after refunds where nonnegative; negative daily adjustments and accrual accounting are not supported by v1 and must not be silently discarded.
- Active users are distinct within one day, and aggregated as **active user-days** (not unique people across dates or products). Error count must not exceed request count. Primary/secondary metric semantics are product-specific.

| Product | Primary | Secondary |
| --- | --- | --- |
| Gathera | Check-ins | SMS sent |
| Studio 282 | Orders | Storefront visits |
| Relay | Responses | Surveys submitted |
| Idaba Eats | Orders | Kitchen updates |

## Responses and retry policy

- 201: created; 200: updated or unchanged.
- 409: stale revision or same revision with different data. Reconcile against the sender's durable revision history; do not automatically overwrite newer reports.
- 400: validation failure; 401: invalid/missing/wrong-role token; 413: payload too large (16 KiB); 415: invalid content type.
- 5xx or network timeout: retry with exponential backoff and jitter, same revision and payload.

Send a final previous-day report daily and optionally refresh today's snapshot. Backfill old days by submitting one snapshot per day. Do not send huge batches.

## Read model

`GET /api/v1/overview?days=30&app=gathera` returns `uptime`, `metrics`, and `alerts`. Each metrics app includes the metric names, reported days, latest report date, and section summaries (null if no report for that section). Each summary has coverageDays; partial coverage is not a complete period. Daily trend values are null when no data is reported and include reporting app counts. Totals include the number of reporting products; missing values never represent zero. Outstanding balances are not summed across dates; the portfolio balance is null unless each scoped app has a balance on the same date. Records include the receipt timestamp and current revision. Dates are UTC; read windows include today.

Application authentication/authorization for human console users is a separate concern. Send all read requests from the console server, not directly from a browser with a shared secret.

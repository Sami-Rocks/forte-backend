import pg from 'pg';

const { Pool } = pg;
const toCheck = (row) => ({ ...row, checkedAt: Number(row.checkedAt) });

export async function openStore(connectionString) {
  const pool = new Pool({ connectionString, max: 5, connectionTimeoutMillis: 10_000 });
  pool.on('error', (error) => console.error('Idle database connection failed', error.code ?? error.name));

  async function transaction(callback) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  try {
    await transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('forte_monitoring/schema', 0))");
      await client.query(`
        CREATE SCHEMA IF NOT EXISTS forte_monitoring;
        CREATE TABLE IF NOT EXISTS forte_monitoring.checks (
          id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          monitor_id TEXT NOT NULL,
          checked_at BIGINT NOT NULL,
          result TEXT NOT NULL,
          http_status INTEGER,
          latency_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS checks_by_monitor
          ON forte_monitoring.checks (monitor_id, id);
        CREATE INDEX IF NOT EXISTS checks_by_monitor_time
          ON forte_monitoring.checks (monitor_id, checked_at);
        CREATE TABLE IF NOT EXISTS forte_monitoring.incidents (
          id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          monitor_id TEXT NOT NULL,
          started_at BIGINT NOT NULL,
          ended_at BIGINT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS open_incident_by_monitor
          ON forte_monitoring.incidents (monitor_id) WHERE ended_at IS NULL;
        CREATE TABLE IF NOT EXISTS forte_monitoring.daily_reports (
          app_id TEXT NOT NULL,
          report_date DATE NOT NULL,
          revision BIGINT NOT NULL,
          payload JSONB NOT NULL,
          received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (app_id, report_date)
        );
        CREATE INDEX IF NOT EXISTS daily_reports_by_date ON forte_monitoring.daily_reports (report_date);
        CREATE INDEX IF NOT EXISTS incidents_by_monitor
          ON forte_monitoring.incidents (monitor_id, started_at);
      `);
    });
  } catch (error) {
    await pool.end();
    throw error;
  }

  return {
    close: () => pool.end(),
    async saveReport(appId, report) {
      return transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['report:' + appId + ':' + report.date]);
        const { rows: [existing] } = await client.query(
          'SELECT revision, payload = $3::jsonb AS same FROM forte_monitoring.daily_reports WHERE app_id = $1 AND report_date = $2',
          [appId, report.date, JSON.stringify(report)],
        );
        if (existing && Number(existing.revision) >= report.revision) {
          return Number(existing.revision) === report.revision && existing.same ? 'unchanged' : 'conflict';
        }
        await client.query(`
          INSERT INTO forte_monitoring.daily_reports (app_id, report_date, revision, payload)
          VALUES ($1, $2, $3, $4::jsonb)
          ON CONFLICT (app_id, report_date) DO UPDATE
          SET revision = EXCLUDED.revision, payload = EXCLUDED.payload, received_at = now()
        `, [appId, report.date, report.revision, JSON.stringify(report)]);
        return existing ? 'updated' : 'created';
      });
    },
    async listReports(appIds, from, through) {
      const { rows } = await pool.query(`
        SELECT app_id, payload, received_at FROM forte_monitoring.daily_reports
        WHERE app_id = ANY($1::text[]) AND report_date BETWEEN $2 AND $3
        ORDER BY report_date, app_id
      `, [appIds, from, through]);
      return rows.map((row) => ({ ...row.payload, appId: row.app_id, receivedAt: row.received_at.toISOString() }));
    },
    async ping() { await pool.query('SELECT 1'); },
    async probeStats(monitorId, from, through) {
      const { rows: [row] } = await pool.query(`
        SELECT count(*) AS total,
          count(*) FILTER (WHERE result = 'pass') AS passed,
          round(avg(latency_ms) FILTER (WHERE result = 'pass')) AS avg_latency,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE result = 'pass') AS p95_latency
        FROM forte_monitoring.checks
        WHERE monitor_id = $1 AND checked_at > $2 AND checked_at <= $3
      `, [monitorId, from, through]);
      return { total: Number(row.total), passed: Number(row.passed),
        averageLatencyMs: row.avg_latency == null ? null : Number(row.avg_latency),
        p95LatencyMs: row.p95_latency == null ? null : Math.round(Number(row.p95_latency)) };
    },
    async snapshot(monitorId, now, from) {
      const { rows } = await pool.query(`
        SELECT recent.checked_at AS "checkedAt", recent.result, recent.http_status AS "httpStatus",
          recent.latency_ms AS "latencyMs",
          EXISTS (SELECT 1 FROM forte_monitoring.incidents WHERE monitor_id = $1 AND ended_at IS NULL) AS active,
          COALESCE((
            SELECT json_agg(json_build_object('id', id::text, 'startedAt', started_at, 'endedAt', ended_at))
            FROM forte_monitoring.incidents
            WHERE monitor_id = $1 AND started_at <= $2 AND (ended_at IS NULL OR ended_at > $3)
          ), '[]'::json) AS history
        FROM (
          SELECT checked_at, result, http_status, latency_ms FROM forte_monitoring.checks
          WHERE monitor_id = $1 ORDER BY id DESC LIMIT 1
        ) recent
      `, [monitorId, now, from ?? now]);
      if (!rows.length) return { last: null, active: false, history: [] };
      const { active, history, ...last } = rows[0];
      return { active, history, last: toCheck(last) };
    },
    async record(monitorId, check, interval) {
      await transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [monitorId]);
        const { rows: [last] } = await client.query(`
          SELECT checked_at AS "checkedAt", result FROM forte_monitoring.checks
          WHERE monitor_id = $1 ORDER BY id DESC LIMIT 1
        `, [monitorId]);
        if (last && Number(last.checkedAt) >= check.checkedAt) return;
        await client.query(`
          INSERT INTO forte_monitoring.checks (monitor_id, checked_at, result, http_status, latency_ms)
          VALUES ($1, $2, $3, $4, $5)
        `, [monitorId, check.checkedAt, check.result, check.httpStatus, check.latencyMs]);
        // A stopped monitor cannot establish an outage throughout an unobserved gap.
        if (last && check.checkedAt - Number(last.checkedAt) > 2 * interval) {
          await client.query(`
            UPDATE forte_monitoring.incidents SET ended_at = $2
            WHERE monitor_id = $1 AND ended_at IS NULL
          `, [monitorId, Number(last.checkedAt)]);
        }
        if (check.result === 'pass') {
          await client.query(`
            UPDATE forte_monitoring.incidents SET ended_at = $2
            WHERE monitor_id = $1 AND ended_at IS NULL
          `, [monitorId, check.checkedAt]);
        } else if (last && last.result !== 'pass' && check.checkedAt - Number(last.checkedAt) <= 2 * interval) {
          await client.query(`
            INSERT INTO forte_monitoring.incidents (monitor_id, started_at)
            VALUES ($1, $2) ON CONFLICT DO NOTHING
          `, [monitorId, last.checkedAt]);
        }
      });
    },
  };
}

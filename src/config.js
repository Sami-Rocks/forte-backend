import { createHash } from 'node:crypto';
import { sources } from './sources.js';

const registry = [
  ['gathera', 'Gathera', 'Forte product', 'GATHERA', 'Check-ins', 'SMS sent'],
  ['studio-282', 'Studio 282', 'Forte product', 'STUDIO_282', 'Orders', 'Storefront visits'],
  ['relay', 'Relay', 'Forte product', 'RELAY', 'Responses', 'Surveys submitted'],
  ['idaba-eats', 'Idaba Eats', 'Client software', 'IDABA_EATS', 'Orders', 'Kitchen updates'],
];

function readInteger(env, name, fallback, min, max) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function readConfig(env = process.env) {
  const apps = registry.map(([id, name, category, prefix, primaryMetric, secondaryMetric]) => {
    const variable = prefix + '_HEALTH_URL';
    const identity = { id, name, category, primaryMetric, secondaryMetric, ingestToken: env[prefix + '_INGEST_TOKEN'] || null };
    const source = sources[id];
    if (source) {
      const origin = URL.parse(env[prefix + '_REPORTING_ORIGIN'] || source.origin);
      if (!origin || origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
        throw new Error(prefix + '_REPORTING_ORIGIN must be an HTTPS origin');
      }
      identity.sourceOrigin = origin.origin;
      const legacyToken = env[prefix + '_REPORTING_TOKEN'];
      const studioToken = id === 'studio-282' ? env.STUDIO282_REPORTING_TOKEN : undefined;
      if (studioToken && legacyToken && studioToken !== legacyToken) {
        throw new Error('Studio 282 reporting credential variables disagree');
      }
      identity.sourceToken = studioToken || legacyToken || null;
    }
    const target = env[variable]?.trim() || (identity.sourceOrigin ? identity.sourceOrigin + '/health' : null);
    if (!target) return identity;
    const url = URL.parse(target);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new Error(`${variable} must be an HTTP(S) URL without credentials or a fragment`);
    }
    const monitorId = createHash('sha256').update(`${id}:${url.href}`).digest('hex');
    return { ...identity, url, monitorId };
  });
  const token = env.REPORTING_TOKEN || null;
  const credentials = [token, ...apps.flatMap((app) => [app.ingestToken, app.sourceToken])].filter(Boolean);
  if (new Set(credentials).size !== credentials.length) throw new Error('Reporting and ingestion tokens must be distinct');
  if (env.NODE_ENV === 'production' && (!token || credentials.some((value) => value.length < 32))) {
    throw new Error('Production requires REPORTING_TOKEN and configured tokens of at least 32 characters');
  }
  return {
    apps,
    host: env.HOST || '127.0.0.1',
    port: readInteger(env, 'PORT', 4190, 1, 65535),
    interval: readInteger(env, 'CHECK_INTERVAL_SECONDS', 60, 10, 3600) * 1000,
    databaseUrl: env.DATABASE_URL,
    token,
  };
}

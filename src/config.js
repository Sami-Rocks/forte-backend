import { createHash } from 'node:crypto';

const registry = [
  ['gathera', 'Gathera', 'Forte product', 'GATHERA_HEALTH_URL'],
  ['studio-282', 'Studio 282', 'Forte product', 'STUDIO_282_HEALTH_URL'],
  ['relay', 'Relay', 'Forte product', 'RELAY_HEALTH_URL'],
  ['idaba-eats', 'Idaba Eats', 'Client software', 'IDABA_EATS_HEALTH_URL'],
];

function readInteger(env, name, fallback, min, max) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function readConfig(env = process.env) {
  const apps = registry.map(([id, name, category, variable]) => {
    const target = env[variable]?.trim();
    if (!target) return { id, name, category };
    const url = URL.parse(target);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new Error(`${variable} must be an HTTP(S) URL without credentials or a fragment`);
    }
    const monitorId = createHash('sha256').update(`${id}:${url.href}`).digest('hex');
    return { id, name, category, url, monitorId };
  });
  return {
    apps,
    port: readInteger(env, 'PORT', 4190, 1, 65535),
    interval: readInteger(env, 'CHECK_INTERVAL_SECONDS', 60, 10, 3600) * 1000,
    databaseUrl: env.DATABASE_URL,
    token: env.REPORTING_TOKEN || null,
  };
}

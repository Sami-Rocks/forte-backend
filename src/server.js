import { readConfig } from './config.js';
import { createApi } from './http.js';
import { startMonitor } from './monitor.js';
import { openStore } from './store.js';

const config = readConfig();
if (!config.databaseUrl) throw new Error('DATABASE_URL is required. Run neon deploy to provision Postgres.');
const store = await openStore(config.databaseUrl);
const server = createApi(config, store);
server.listen(config.port, config.host);
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const stopMonitor = startMonitor(config, store);
console.log(`Forte Backend running at http://${config.host}:${config.port}`);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await Promise.all([stopMonitor(), new Promise((resolve) => server.close(resolve))]);
  await store.close();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

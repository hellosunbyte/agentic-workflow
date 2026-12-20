import { loadEnv } from './config';
import { openDatabase } from './db/database';
import { Store } from './db/store';
import { Bus } from './lib/bus';
import { Secrets } from './lib/secrets';
import { buildApp } from './app';
import type { AppContext } from './context';
import { createEngine } from './engine';
import { GitHubApps } from './github';
import { seedDemo } from './seed';
import { TelegramNotifier } from './services/telegram';

const config = loadEnv();
const bus = new Bus();
const store = new Store(openDatabase(config.dbPath), bus);
store.cancelStaleRuns();

const secrets = new Secrets({ secretsKey: config.SECRETS_KEY, keyFile: config.secretKeyFile });
const githubApps = new GitHubApps(store, secrets, config.GITHUB_MODE === 'live');
const engine = createEngine(config, store, { secrets, identities: githubApps });
const telegram = new TelegramNotifier(store, bus, config, engine.hooks);
engine.hooks.telegramEnabled = () => telegram.enabled();
engine.hooks.sendTestMessage = () => telegram.send('Control Room is connected. Decisions will show up here.');
const ctx: AppContext = { config, store, bus, hooks: engine.hooks, secrets, githubApps };
const app = await buildApp(ctx, { serveWeb: true });
await app.listen({ port: config.PORT, host: config.HOST });
engine.start();
// After start, so restart recovery doesn't reset the sample's "working" agents.
if (config.DEMO_SEED === '1' && store.listProjects().length === 0) {
  seedDemo(store);
  console.log('Loaded the sample project (DEMO_SEED=1, paused).');
}
telegram.start();
console.log(`Control Room on http://${config.HOST}:${config.PORT}  (data: ${config.dataDir})`);
console.log(
  `GitHub: ${config.GITHUB_MODE}${config.AGENT_PROVIDER_OVERRIDE ? ` · agents: ${config.AGENT_PROVIDER_OVERRIDE}` : ''}`,
);

const shutdown = async () => {
  await telegram.stop();
  await engine.stop();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

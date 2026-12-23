import 'reflect-metadata';
import { AuthEmailKeyring } from './common/auth-email/keyring.js';
import { smtpMailer } from './common/auth-email/mailer.js';
import { AuthEmailProcessor } from './common/auth-email/processor.js';
import { startAuthEmailWorker } from './common/auth-email/queue.js';
import { createDbClient, databaseUrls } from './common/db/prisma.js';
import { requireEnv } from './common/env.js';
import { AuditService } from './common/audit/audit.service.js';
import { startOwnershipJob } from './modules/machines/ownership.job.js';
import { OwnershipRules } from './modules/machines/ownership.rules.js';

// The worker process (architecture 9: `worker` container): the global auth-email queue (D-049,
// D-069) and the hourly ownership job (M2-7). Every setting comes from the environment; a
// missing one stops start-up with its name, never a value.

const keyring = AuthEmailKeyring.fromEnv();
// DATABASE_AUTH_URL when deployed; locally and in tests, built like the API's (APP_ENV, LOCAL_DATABASE).
const auth = createDbClient({ connectionString: databaseUrls().auth });
const running = await startAuthEmailWorker({
  redisUrl: requireEnv('REDIS_URL'),
  processor: new AuthEmailProcessor({
    auth,
    keyring,
    mailer: smtpMailer({
      host: requireEnv('SMTP_HOST'),
      port: Number(requireEnv('SMTP_PORT')),
      from: requireEnv('EMAIL_FROM'),
    }),
    appUrl: requireEnv('APP_URL'),
  }),
});

// The hourly ownership job (M2-7): lists tenants on mc_platform, works inside each on mc_app.
const urls = databaseUrls();
const app = createDbClient({ connectionString: urls.app });
const platform = createDbClient({ connectionString: urls.platform });
const ownership = await startOwnershipJob({
  redisUrl: requireEnv('REDIS_URL'),
  app,
  platform,
  rules: new OwnershipRules(new AuditService()),
});

const stop = async (): Promise<void> => {
  await running.close();
  await ownership.close();
  await Promise.all([auth.$disconnect(), app.$disconnect(), platform.$disconnect()]);
  process.exit(0);
};
// Tests and scripts wait for this line.
console.log('auth-email worker started');
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());

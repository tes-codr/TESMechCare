import 'reflect-metadata';
import { AuthEmailKeyring } from './common/auth-email/keyring.js';
import { smtpMailer } from './common/auth-email/mailer.js';
import { AuthEmailProcessor } from './common/auth-email/processor.js';
import { startAuthEmailWorker } from './common/auth-email/queue.js';
import { createDbClient } from './common/db/prisma.js';
import { requireEnv } from './common/env.js';

// The worker process (architecture 9: `worker` container). For now it runs the global
// auth-email queue (D-049, D-069); tenant jobs join it in later tasks. Every setting comes
// from the environment; a missing one stops start-up with its name, never a value.

const keyring = AuthEmailKeyring.fromEnv();
const auth = createDbClient({ connectionString: requireEnv('DATABASE_AUTH_URL') });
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

const stop = async (): Promise<void> => {
  await running.close();
  await auth.$disconnect();
  process.exit(0);
};
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());

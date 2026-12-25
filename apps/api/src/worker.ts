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
import type { AuthServiceOptions } from './common/auth/auth.service.js';
import { loadAppConfig } from './common/config/app-config.js';
import { FilesService } from './common/files/files.service.js';
import { SettingsService } from './common/settings/settings.service.js';
import { ObjectStorage, storageConfigFromEnv } from './common/storage/object-storage.js';
import { CatalogueService } from './modules/catalogue/catalogue.service.js';
import { CustomersService } from './modules/customers/customers.service.js';
import { startImportWorker } from './modules/imports/import.job.js';
import { ImportPlanner } from './modules/imports/import-planner.js';
import { MachinesService } from './modules/machines/machines.service.js';

// The worker process (architecture 9: `worker` container): the global auth-email queue (D-049,
// D-069), the hourly ownership job (M2-7) and import dry runs (M2-10). Every setting comes from
// the environment; a missing one stops start-up with its name, never a value.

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

// Import dry runs (M2-10): the services the planner uses, built as the API builds them.
const storage = new ObjectStorage(storageConfigFromEnv());
const options: AuthServiceOptions = {
  app,
  auth,
  platform,
  storage,
  config: loadAppConfig(),
  redis: null,
  pwnedPasswordsUrl: process.env['PWNED_PASSWORDS_URL'] ?? '',
  keyring,
};
const audit = new AuditService();
const catalogue = new CatalogueService(options, audit);
const customers = new CustomersService(options, audit);
const machines = new MachinesService(
  options,
  audit,
  customers,
  catalogue,
  new FilesService(options, audit, new SettingsService(audit)),
);
const imports = await startImportWorker({
  redisUrl: requireEnv('REDIS_URL'),
  app,
  storage,
  planner: new ImportPlanner(customers, catalogue, machines),
});

const stop = async (): Promise<void> => {
  await running.close();
  await ownership.close();
  await imports.close();
  await Promise.all([auth.$disconnect(), app.$disconnect(), platform.$disconnect()]);
  process.exit(0);
};
// Tests and scripts wait for this line.
console.log('auth-email worker started');
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());

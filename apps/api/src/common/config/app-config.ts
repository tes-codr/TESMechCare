import { z } from 'zod';

// Process settings from the environment (M1-6). Missing or unknown APP_ENV counts as
// production, so anything that is allowed only in local, test, CI or staging stays off.

export const APP_ENVS = ['local', 'test', 'ci', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

export interface AppConfig {
  appEnv: AppEnv;
  /** Origin of the web app; state-changing requests must come from it. */
  appOrigin: string;
  /** Express "trust proxy" value: proxy addresses or CIDR ranges. Empty: trust none. */
  trustedProxies: string[];
  /** Whether TES admins and tenant admins may sign in without MFA here (D-071). */
  allowAdminWithoutMfa: boolean;
  /** Logged once at start-up. */
  warnings: string[];
}

export function appEnv(env: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = z.enum(APP_ENVS).safeParse(env['APP_ENV']);
  return parsed.success ? parsed.data : 'production';
}

/**
 * MFA is postponed to M6 (D-071). Until it exists, admins may sign in without it only in local,
 * test and CI environments, and on staging (demo data only) when ALLOW_ADMIN_WITHOUT_MFA=true.
 * Never in production, or with a missing or unknown APP_ENV.
 */
export function adminWithoutMfaAllowed(env: AppEnv, allowFlag: boolean): boolean {
  if (env === 'local' || env === 'test' || env === 'ci') return true;
  return env === 'staging' && allowFlag;
}

function allowFlag(env: NodeJS.ProcessEnv, appEnvironment: AppEnv): boolean {
  const raw = env['ALLOW_ADMIN_WITHOUT_MFA'];
  if (raw !== undefined && raw !== '' && raw !== 'true' && raw !== 'false') {
    throw new Error('ALLOW_ADMIN_WITHOUT_MFA must be true or false');
  }
  const flag = raw === 'true';
  if (flag && appEnvironment === 'production') {
    throw new Error(
      'ALLOW_ADMIN_WITHOUT_MFA=true is refused here: APP_ENV is production, missing or unknown (D-071)',
    );
  }
  return flag;
}

/**
 * TRUSTED_PROXIES (D-070): proxy addresses or CIDR ranges whose X-Forwarded-For is believed.
 * "none" trusts no proxy. On staging and production it must be set, so a deployment behind a
 * load balancer cannot start with every client counted as the balancer's address.
 */
function trustedProxies(env: NodeJS.ProcessEnv, environment: AppEnv): string[] {
  const raw = (env['TRUSTED_PROXIES'] ?? '').trim();
  if (raw === '') {
    if (environment === 'staging' || environment === 'production') {
      throw new Error(
        'TRUSTED_PROXIES must be set when APP_ENV is staging or production (a missing or unknown APP_ENV counts as production): list the proxy addresses, or "none"',
      );
    }
    return [];
  }
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.includes('none')) {
    if (entries.length > 1) throw new Error('TRUSTED_PROXIES cannot mix "none" with addresses');
    return [];
  }
  return entries;
}

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const appUrl = env['APP_URL'];
  if (!appUrl) throw new Error('Missing environment variable APP_URL');
  const environment = appEnv(env);
  const flag = allowFlag(env, environment);
  const allowAdminWithoutMfa = adminWithoutMfaAllowed(environment, flag);
  return {
    appEnv: environment,
    appOrigin: new URL(appUrl).origin,
    trustedProxies: trustedProxies(env, environment),
    allowAdminWithoutMfa,
    warnings:
      environment === 'staging' && allowAdminWithoutMfa
        ? [
            'ALLOW_ADMIN_WITHOUT_MFA=true: TES admins and tenant admins can sign in without MFA on this staging server. Demo data only (D-071).',
          ]
        : [],
  };
}

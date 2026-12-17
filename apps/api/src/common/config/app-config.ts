import { z } from 'zod';

// Process settings from the environment (M1-6). Missing or unknown APP_ENV counts as
// production, so anything that is allowed only in local, test or CI environments stays off.

export const APP_ENVS = ['local', 'test', 'ci', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

export interface AppConfig {
  appEnv: AppEnv;
  /** Origin of the web app; state-changing requests must come from it. */
  appOrigin: string;
  /** Express "trust proxy" value: proxy addresses or CIDR ranges. Empty: trust none. */
  trustedProxies: string[];
}

export function appEnv(env: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = z.enum(APP_ENVS).safeParse(env['APP_ENV']);
  return parsed.success ? parsed.data : 'production';
}

/** Until MFA exists (M1-7), people who need it may sign in only here (rule 10, M1-6). */
export function allowsSignInWithoutMfa(env: AppEnv): boolean {
  return env === 'local' || env === 'test' || env === 'ci';
}

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const appUrl = env['APP_URL'];
  if (!appUrl) throw new Error('Missing environment variable APP_URL');
  return {
    appEnv: appEnv(env),
    appOrigin: new URL(appUrl).origin,
    trustedProxies: (env['TRUSTED_PROXIES'] ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  };
}

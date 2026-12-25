// The staging demo command's guard (M2-13, T5, D-071 4): it runs only where APP_ENV is exactly
// `staging`, and takes no arguments, so it can never be pointed at a file of real data. Its
// tenants, people and records are the same made-up ones as the local seed.

export function assertStagingOnly(env: NodeJS.ProcessEnv, args: readonly string[]): void {
  if (env['APP_ENV'] !== 'staging') {
    throw new Error(
      `Refused: the demo command runs only on staging (APP_ENV is ${env['APP_ENV'] ?? 'not set'}).`,
    );
  }
  if (args.length > 0) {
    throw new Error(
      'Refused: the demo command takes no arguments or files; it only creates made-up demo data.',
    );
  }
}

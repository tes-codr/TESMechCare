import { describe, expect, it } from 'vitest';
import { assertShadowDatabaseUrl, assertTestDatabaseUrl } from './test-database-guard.js';

const local = { CI: undefined };
const ci = { CI: 'true' };

describe('test database guard (D-056)', () => {
  it('accepts the local test database', () => {
    expect(() =>
      assertTestDatabaseUrl(
        'postgresql://mc_app:CHANGE_ME@localhost:54320/machinecare_test',
        local,
      ),
    ).not.toThrow();
    expect(() =>
      assertTestDatabaseUrl(
        'postgresql://mc_app:CHANGE_ME@127.0.0.1:54320/machinecare_test_ci_1',
        local,
      ),
    ).not.toThrow();
  });

  it('refuses a database whose name is not a MachineCare test name', () => {
    for (const name of ['machinecare', 'postgres', 'machinecare_testing', 'test_machinecare']) {
      expect(() =>
        assertTestDatabaseUrl(`postgresql://mc_app:CHANGE_ME@localhost:54320/${name}`, local),
      ).toThrow(/name must start with machinecare_test/);
    }
  });

  it('refuses the wrong port', () => {
    expect(() =>
      assertTestDatabaseUrl('postgresql://mc_app:CHANGE_ME@localhost:5432/machinecare_test', local),
    ).toThrow(/port 5432/);
    expect(() =>
      assertTestDatabaseUrl('postgresql://mc_app:CHANGE_ME@localhost:5433/machinecare_test', ci),
    ).toThrow(/port 5433/);
  });

  it('allows the standard port only in CI', () => {
    expect(() =>
      assertTestDatabaseUrl('postgresql://mc_app:CHANGE_ME@localhost:5432/machinecare_test', ci),
    ).not.toThrow();
  });

  it('refuses a remote host', () => {
    expect(() =>
      assertTestDatabaseUrl(
        'postgresql://mc_app:CHANGE_ME@db.example.com:54320/machinecare_test',
        local,
      ),
    ).toThrow(/only local hosts/);
  });

  it('refuses anything that is not a PostgreSQL URL', () => {
    expect(() =>
      assertTestDatabaseUrl('mysql://x@localhost:54320/machinecare_test', local),
    ).toThrow(/not a PostgreSQL/);
    expect(() => assertTestDatabaseUrl('not a url', local)).toThrow(/not a valid URL/);
  });

  it('allows only machinecare_shadow, locally, as the shadow database', () => {
    expect(() =>
      assertShadowDatabaseUrl(
        'postgresql://mc_owner:CHANGE_ME@localhost:54320/machinecare_shadow',
        local,
      ),
    ).not.toThrow();
    expect(() =>
      assertShadowDatabaseUrl('postgresql://mc_owner:CHANGE_ME@localhost:54320/machinecare', local),
    ).toThrow(/only machinecare_shadow/);
  });
});

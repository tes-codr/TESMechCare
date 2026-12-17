import { Group, Stack } from '@mantine/core';
import { useEffect, useState } from 'react';
import { api, describeError } from '../access/api';
import { BodyText, Notice, PageHeader, Panel, StatusBadge } from '../components';
import type { ModuleState } from '../platform/tenants';

// Modules (tenant admin, M1-10): read-only. TES turns modules on and off; this page shows what
// the organisation has, and what each module needs.

export function ModulesPage() {
  const [modules, setModules] = useState<ModuleState[] | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    api<{ modules: ModuleState[] }>('GET', '/tenant/modules')
      .then((r) => setModules(r.modules))
      .catch((caught: unknown) => setError(describeError(caught)));
  }, []);

  const nameOf = (code: string) => modules?.find((m) => m.code === code)?.name ?? code;
  return (
    <Stack gap="lg" maw={760}>
      <PageHeader
        title="Modules"
        description="What your organisation can use. To turn a module on or off, contact TES support."
      />
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {modules === undefined && error === undefined && <BodyText dimmed>Loading…</BodyText>}
      {modules !== undefined && (
        <Panel>
          <Stack gap="sm" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {modules.map((m) => (
              <Group
                key={m.code}
                component="li"
                justify="space-between"
                wrap="wrap"
                gap="xs"
                data-module={m.code}
              >
                <Stack gap={0}>
                  <BodyText>{m.name}</BodyText>
                  {m.dependsOn.length > 0 && (
                    <BodyText
                      dimmed
                      size="sm"
                    >{`Needs ${m.dependsOn.map(nameOf).join(', ')}`}</BodyText>
                  )}
                </Stack>
                <StatusBadge status={m.state} />
              </Group>
            ))}
          </Stack>
        </Panel>
      )}
    </Stack>
  );
}

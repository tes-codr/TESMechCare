import { Paper, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';

/** A titled section of a page, such as a form or a list. */
export function Panel({
  title,
  description,
  children,
}: {
  title?: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Paper withBorder p={{ base: 'md', sm: 'lg' }} radius="md">
      <Stack gap="md">
        {(title !== undefined || description !== undefined) && (
          <Stack gap={4}>
            {title !== undefined && (
              <Title order={2} size="h4">
                {title}
              </Title>
            )}
            {description !== undefined && (
              <Text size="sm" c="dimmed">
                {description}
              </Text>
            )}
          </Stack>
        )}
        {children}
      </Stack>
    </Paper>
  );
}

/** Body text; `dimmed` for secondary information. */
export function BodyText({
  children,
  dimmed = false,
  size = 'md',
}: {
  children: ReactNode;
  dimmed?: boolean;
  size?: 'sm' | 'md';
}) {
  return (
    <Text size={size} {...(dimmed && { c: 'dimmed' })}>
      {children}
    </Text>
  );
}

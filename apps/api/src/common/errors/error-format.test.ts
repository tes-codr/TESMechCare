import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { Controller, Get, type INestApplication, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PermissionGuard, RequirePermission } from '../access/require-permission.js';
import { configureApp } from '../http/configure-app.js';
import { AppError } from './app-error.js';

// Architecture 2.1: one error format, `code`, `message`, `details`, `requestId` (M1-5 c).
// Runs through configureApp(), the same set-up as main.ts.

const leakedPassword = randomBytes(18).toString('base64url');

@Controller('probe')
class ProbeController {
  @Get('app-error')
  appError(): never {
    throw new AppError('VERSION_CONFLICT', 'The record was changed', { currentVersion: 4 });
  }

  @Get('entitlement')
  entitlement(): never {
    throw new AppError('MODULE_NOT_ENTITLED', 'The SERVICE module is not active', {
      module: 'SERVICE',
    });
  }

  @Get('zod')
  zod(): never {
    z.object({ name: z.string().min(1) }).parse({ name: '' });
    throw new Error('unreachable');
  }

  @Get('crash')
  crash(): never {
    // A message that would leak a password; made at run time so no value is in this file.
    throw new Error(`connection to postgresql://mc_app:${leakedPassword}@db failed`);
  }

  @Get('guarded')
  @UseGuards(PermissionGuard)
  @RequirePermission('tenant.settings.edit')
  guarded(): string {
    return 'never reached without a session';
  }
}

let app: INestApplication;
let base: string;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ controllers: [ProbeController] }).compile();
  app = configureApp(moduleRef.createNestApplication({ logger: false }));
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api/v1`;
});

afterAll(async () => {
  await app.close();
});

async function call(path: string) {
  const response = await fetch(`${base}${path}`);
  return {
    status: response.status,
    header: response.headers.get('x-request-id'),
    body: (await response.json()) as Record<string, unknown>,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('error format (M1-5 c)', () => {
  it('AppError: its code, status, message and details, with the request ID', async () => {
    const r = await call('/probe/app-error');
    expect(r.status).toBe(409);
    expect(r.body).toEqual({
      code: 'VERSION_CONFLICT',
      message: 'The record was changed',
      details: { currentVersion: 4 },
      requestId: r.header,
    });
    expect(r.header).toMatch(UUID);
  });

  it('a missing module entitlement has its own code (BRD 7.3)', async () => {
    const r = await call('/probe/entitlement');
    expect(r.status).toBe(403);
    expect(r.body['code']).toBe('MODULE_NOT_ENTITLED');
    expect(r.body['code']).not.toBe('PERMISSION_DENIED');
  });

  it('validation errors list each problem by path', async () => {
    const r = await call('/probe/zod');
    expect(r.status).toBe(400);
    expect(r.body['code']).toBe('VALIDATION_FAILED');
    expect(r.body['details']).toEqual([{ path: 'name', message: expect.any(String) }]);
  });

  it('an unexpected error hides its message and gives only the request ID', async () => {
    const r = await call('/probe/crash');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong',
      details: null,
      requestId: r.header,
    });
    expect(JSON.stringify(r.body).includes(leakedPassword)).toBe(false);
  });

  it('a permission refusal uses PERMISSION_DENIED (pipeline step 4)', async () => {
    const r = await call('/probe/guarded');
    expect(r.status).toBe(403);
    expect(r.body['code']).toBe('PERMISSION_DENIED');
  });

  it('an unknown route is NOT_FOUND in the same format', async () => {
    const r = await call('/no-such-route');
    expect(r.status).toBe(404);
    expect(Object.keys(r.body).sort()).toEqual(['code', 'details', 'message', 'requestId']);
    expect(r.body['code']).toBe('NOT_FOUND');
  });

  it('gives every request its own ID and ignores one sent by the client', async () => {
    const response = await fetch(`${base}/probe/app-error`, {
      headers: { 'X-Request-Id': 'client-chosen' },
    });
    const id = response.headers.get('x-request-id');
    expect(id).toMatch(UUID);
    expect(((await response.json()) as { requestId: string }).requestId).toBe(id);
    expect((await call('/probe/app-error')).header).not.toBe(id);
  });
});

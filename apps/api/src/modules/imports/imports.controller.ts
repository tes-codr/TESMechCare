import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { commitImportSchema, startImportSchema } from '@machinecare/shared';
import { RequireModule } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import { callerScope, tenantAccess } from '../../common/access/scope.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import { withTenant } from '../../common/db/transactions.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { CustomersService } from '../customers/customers.service.js';
import { MachinesService } from '../machines/machines.service.js';
import { csvLine, safeCell } from './csv-file.js';
import { ImportsService } from './imports.service.js';
import { CUSTOMER_COLUMNS, MACHINE_COLUMNS } from '@machinecare/shared';
import { AUTH_SERVICE_OPTIONS } from '../../common/auth/auth.module.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';

// Import and export endpoints (architecture 5, M2-10). Customers need the CUSTOMER module and
// customers.manage to import, customers.view to export; machines need REGISTRY and
// machines.manage, machines.view (and their scope) to export.

type Request = { auth?: RequestAuth } & RequestWithId;

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const requestId = (request: Request) => request.requestId ?? 'unknown';
const uuid = new ParseUUIDPipe();

@Controller('imports')
export class ImportsController {
  constructor(@Inject(ImportsService) private readonly imports: ImportsService) {}

  @Post('customers')
  @HttpCode(201)
  @RequireModule('CUSTOMER')
  @RequirePermission('customers.manage')
  customers(@Body() body: unknown, @Req() request: Request) {
    return this.imports.start(
      authOf(request),
      'customers',
      startImportSchema.parse(body),
      requestId(request),
    );
  }

  @Post('machines')
  @HttpCode(201)
  @RequireModule('REGISTRY')
  @RequirePermission('machines.manage')
  machines(@Body() body: unknown, @Req() request: Request) {
    return this.imports.start(
      authOf(request),
      'machines',
      startImportSchema.parse(body),
      requestId(request),
    );
  }

  @Get(':id')
  @RequireModule('REGISTRY')
  @RequirePermission('machines.view')
  get(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.imports.get(authOf(request), id);
  }

  @Get(':id/errors.csv')
  @RequireModule('REGISTRY')
  @RequirePermission('machines.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="import-errors.csv"')
  @Header('Cache-Control', 'no-store')
  errors(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.imports.errorsCsv(authOf(request), id);
  }

  @Post(':id/commit')
  @HttpCode(200)
  @RequireModule('REGISTRY')
  @RequirePermission('machines.view')
  commit(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.imports.commit(
      authOf(request),
      id,
      commitImportSchema.parse(body).version,
      requestId(request),
    );
  }
}

@Controller('exports')
export class ExportsController {
  constructor(
    @Inject(AUTH_SERVICE_OPTIONS) private readonly options: AuthServiceOptions,
    @Inject(CustomersService) private readonly customers: CustomersService,
    @Inject(MachinesService) private readonly machines: MachinesService,
  ) {}

  private csv(columns: readonly string[], rows: Record<string, string>[]): string {
    const lines = [csvLine([...columns])];
    for (const row of rows) lines.push(csvLine(columns.map((c) => safeCell(row[c] ?? ''))));
    // A byte-order mark, so spreadsheet programs read the file as UTF-8.
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  @Get('customers.csv')
  @RequireModule('CUSTOMER')
  @RequirePermission('customers.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="customers.csv"')
  @Header('Cache-Control', 'no-store')
  customerFile(@Req() request: Request) {
    const auth = authOf(request);
    return withTenant(this.options.app, tenantAccess(auth).tenantId, async (tx) =>
      this.csv(CUSTOMER_COLUMNS, await this.customers.exportRows(tx, await callerScope(tx, auth))),
    );
  }

  @Get('machines.csv')
  @RequireModule('REGISTRY')
  @RequirePermission('machines.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="machines.csv"')
  @Header('Cache-Control', 'no-store')
  machineFile(@Req() request: Request) {
    const auth = authOf(request);
    return withTenant(this.options.app, tenantAccess(auth).tenantId, async (tx) => {
      const format = await tx.$queryRaw<{ date_format: string }[]>`
        SELECT date_format FROM app.tenants WHERE id = app.app_tenant_id()`;
      return this.csv(
        MACHINE_COLUMNS,
        await this.machines.exportRows(
          tx,
          await callerScope(tx, auth),
          format[0]?.date_format ?? 'DD-MM-YYYY',
        ),
      );
    });
  }
}

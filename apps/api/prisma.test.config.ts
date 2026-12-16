import { prismaConfigFor } from './prisma/local-config';

// Prisma CLI configuration for the local test database (see prisma/local-config.ts).
export default prismaConfigFor('machinecare_test');

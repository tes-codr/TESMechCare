// @machinecare/shared: the Zod schemas and fixed lists the API and the web app both use
// (trade-off 12). One definition each; a lint rule refuses a second copy in apps/.

export * from './audit.js';
export * from './catalogue.js';
export * from './customers.js';
export * from './files.js';
export * from './imports.js';
export * from './machines.js';
export * from './modules.js';
export * from './people.js';
export * from './readings.js';
export * from './roles.js';
export { normaliseSerial } from './serial.js';
export * from './settings.js';
export * from './tenants.js';

// Modules that can be turned on in V1 (BRD 24), shared by the API's module check and the screens.

export const V1_MODULES = [
  'REGISTRY',
  'CUSTOMER',
  'INSTALLATION',
  'WARRANTY',
  'SERVICE',
  'MAINTENANCE',
  'AMC',
  'SPARES',
  'PORTAL',
  'ANALYTICS',
] as const;
export type ModuleCode = (typeof V1_MODULES)[number];

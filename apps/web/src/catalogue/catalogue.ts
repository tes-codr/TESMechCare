// Types for the catalogue screens (M2-3). The API checks every value and permission again.

export interface Manufacturer {
  id: string;
  name: string;
  is_own_brand: boolean;
  active: boolean;
  version: number;
  models: number;
}

export interface Model {
  id: string;
  manufacturer_id: string;
  manufacturer_name: string;
  family: string | null;
  model: string;
  variant: string | null;
  active: boolean;
  version: number;
  machines: number;
}

export interface Component {
  id: string;
  name: string;
  active: boolean;
  version: number;
}

export interface ReadingParameter {
  id: string;
  code: string;
  name: string;
  unit: string;
  model_id: string | null;
  model_name: string | null;
  increasing: boolean;
  active: boolean;
  version: number;
}

/** "Family Model Variant", as people say it. */
export const modelName = (m: Pick<Model, 'family' | 'model' | 'variant'>) =>
  [m.family, m.model, m.variant].filter(Boolean).join(' ');

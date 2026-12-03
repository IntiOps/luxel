// Types for pilot.mjs (Sprint 7 lab data and rules), for the TypeScript handlers.
type Db = { query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }> };
export interface Agency {
  id: string;
  code: string;
  name: string;
  city: string;
  active: boolean;
  flagged: boolean;
  balance_cents: number;
  version: number;
}
export const AGENCY_COUNT: number;
export const COLLECTION_YEARS: number[];
export function ensurePilot(db: Db): Promise<void>;
export const agencyOps: {
  page(db: Db, p: { zone: string; q: string; page: number; size: number }): Promise<{ total: number; version: number; rows: Agency[] }>;
  inZone(db: Db, zone: string, ids: readonly string[]): Promise<string[]>;
  lock(db: Db, id: string): Promise<{ version: number; max: number }>;
  get(db: Db, id: string): Promise<Agency | null>;
  toggle(db: Db, id: string): Promise<Agency>;
  flag(db: Db, id: string): Promise<Agency>;
  search(db: Db, zone: string, q: string, limit: number): Promise<{ id: string; code: string; name: string }[]>;
};
export const productOps: {
  list(db: Db): Promise<{ id: string; name: string; priceCents: number }[]>;
  existing(db: Db, ids: readonly string[]): Promise<string[]>;
};
export const guideOps: {
  price(db: Db, lines: readonly { key: string; product: string; qty: string }[]): Promise<{ amounts: Map<string, number>; total: number }>;
  create(db: Db, g: { userId: string; agencyId: string; issued: string; lines: readonly { product: string; qty: number }[] }): Promise<{ id: number; number: string; totalCents: number; lines: number }>;
};
export const collectionOps: {
  year(db: Db, zone: string, year: number): Promise<{ months: number[]; max: number; total: number; top: { id: string; name: string; total: number }[]; topMax: number; count: number; version: number }>;
};

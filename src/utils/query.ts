import { AppError } from './AppError';

export const asString = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;

export const asPositiveInt = (v: unknown, fallback: number): number => {
  if (typeof v !== 'string') return fallback;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const asBool = (v: unknown): boolean | undefined => {
  if (v === 'true') return true;
  if (v === 'false') return false;
  return undefined;
};

export const asDate = (v: unknown, name: string): Date | undefined => {
  const s = asString(v);
  if (!s) return undefined;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new AppError(`Invalid date for "${name}"`, 400);
  return d;
};

/** Comma-separated list restricted to an allowed set. */
export const asEnumList = <T extends string>(
  v: unknown,
  allowed: readonly T[],
  name: string
): T[] | undefined => {
  const s = asString(v);
  if (!s) return undefined;
  const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
  const bad = parts.filter((p) => !allowed.includes(p as T));
  if (bad.length) {
    throw new AppError(`Invalid ${name}: ${bad.join(', ')}`, 400, { allowed });
  }
  return parts as T[];
};

export const isObjectId = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-f\d]{24}$/i.test(s);

export const requireObjectIdParam = (v: unknown, name = 'id'): string => {
  if (!isObjectId(v)) throw new AppError(`Invalid ${name}`, 400);
  return v;
};

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export const pageParams = (
  page: number | undefined,
  limit: number | undefined,
  max = 100
): { page: number; pageSize: number; skip: number } => {
  const p = Math.max(1, Math.floor(page ?? 1));
  const pageSize = Math.min(max, Math.max(1, Math.floor(limit ?? 20)));
  return { page: p, pageSize, skip: (p - 1) * pageSize };
};

export const paginated = <T>(
  items: T[],
  total: number,
  page: number,
  pageSize: number
): Paginated<T> => ({
  items,
  total,
  page,
  pageSize,
  totalPages: Math.max(1, Math.ceil(total / pageSize)),
});

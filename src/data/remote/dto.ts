/*
 * Tolerant reading of Firefly III JSON (Android: FireflyJson, FlexibleListSerializer, FlexibleStringMapSerializer and
 * the DTOs of data/api/dto). The API adds fields between versions, sends some ids as numbers and most as strings, and
 * PHP serializes an empty map as `[]`: every reader here returns null/empty for a missing or malformed value instead
 * of failing the whole response.
 */
import { FireflyError } from '@/domain/errors';

export type Obj = Record<string, unknown>;

export function isObj(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The value as an object, or an empty object. */
export function obj(value: unknown): Obj {
  return isObj(value) ? value : {};
}

/** A string field; numbers and booleans are accepted as their text (ids arrive as numbers in some responses). */
export function str(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (typeof value === 'boolean') return String(value);
  return null;
}

/** Trimmed, null when blank (Kotlin `textOrNull`). */
export function text(value: unknown): string | null {
  const s = str(value)?.trim();
  return s ? s : null;
}

/** Unchanged, null when blank (Kotlin `blankToNull`). */
export function nonBlank(value: unknown): string | null {
  const s = str(value);
  return s !== null && s.trim() !== '' ? s : null;
}

/** An integer field; numeric strings are accepted. */
export function int(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value === 'string' && /^\s*[+-]?\d+\s*$/.test(value)) return Number(value.trim());
  return null;
}

export function bool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

/** A list that may arrive as `[...]`, as an object keyed by index (`{"0": ...}`), or not at all. */
export function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isObj(value)) return Object.values(value);
  return [];
}

/** List of objects; other elements are skipped (one malformed row never fails the response). */
export function objects(value: unknown): Obj[] {
  return list(value).filter(isObj);
}

/** List of strings (numbers accepted); other elements are skipped. */
export function strings(value: unknown): string[] {
  return list(value).map(str).filter((s): s is string => s !== null);
}

/** A string map PHP sends as `{}` or, when empty, `[]`; values may be strings or numbers, null values are dropped. */
export function stringMap(value: unknown): [string, string][] {
  if (Array.isArray(value)) {
    return value.flatMap((v, i) => {
      const s = str(v);
      return s === null ? [] : [[String(i), s] as [string, string]];
    });
  }
  if (!isObj(value)) return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const s = str(v);
    return s === null ? [] : [[k, s] as [string, string]];
  });
}

/** A numeric database id ("12" or 12) as a number, otherwise the trimmed text (Kotlin `toLongOrNull`). */
export function longOrNull(value: string | null | undefined): number | null {
  if (value == null) return null;
  const s = value.trim();
  if (!/^[+-]?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

// ---- JSON:API envelopes: {"data": ..., "meta": {"pagination": {...}}}; "links" is ignored ----

export interface Resource {
  id: string;
  type: string;
  attributes: Obj;
}

export interface Pagination {
  total: number;
  count: number;
  perPage: number;
  currentPage: number;
  totalPages: number;
}

export interface ListResponse {
  data: Resource[];
  pagination: Pagination;
}

/** A resource, or null without an id. */
export function resource(value: unknown): Resource | null {
  if (!isObj(value)) return null;
  const id = str(value.id);
  if (id === null) return null;
  return { id, type: str(value.type) ?? '', attributes: obj(value.attributes) };
}

export function listResponse(value: unknown): ListResponse {
  const o = obj(value);
  const p = obj(obj(o.meta).pagination);
  return {
    data: list(o.data).map(resource).filter((r): r is Resource => r !== null),
    pagination: {
      total: int(p.total) ?? 0,
      count: int(p.count) ?? 0,
      perPage: int(p.per_page) ?? 0,
      currentPage: int(p.current_page) ?? 1,
      totalPages: int(p.total_pages) ?? 1,
    },
  };
}

/** `data` of a single-resource answer; a missing one is an unreadable answer. */
export function singleResource(value: unknown): Resource {
  const r = resource(obj(value).data);
  if (!r) throw unexpected('no data');
  return r;
}

export function unexpected(detail: string): FireflyError {
  return new FireflyError('server', `Unexpected response from the server: ${detail}`, 0);
}

/*
 * JSON helpers of the AI data layer (Android: GeminiDtos.kt and the kotlinx JsonPrimitive accessors).
 *
 * Amounts in the model's structured answers are JSON numbers. Kotlin reads them into BigDecimal from their literal
 * text; JSON.parse would turn them into doubles. parseJsonKeepingNumbers() keeps every number as a JsonNumber with its
 * literal text (from the reviver's source text where the browser offers it, else the shortest round-trip text of the
 * double), so amounts are read into Big without going through a double where possible.
 */
import { Big } from '@/lib/decimal';
import type { JsonObject } from '@/domain/ai';

/** A JSON number of a model answer with its literal text ("1275.50"). */
export class JsonNumber {
  constructor(readonly text: string) {}

  toJSON(): number {
    return Number(this.text);
  }
}

type ReviverWithSource = (this: unknown, key: string, value: unknown, context?: { source?: string }) => unknown;

/** JSON.parse with every number kept as a JsonNumber. Throws SyntaxError like JSON.parse. */
export function parseJsonKeepingNumbers(text: string): unknown {
  const reviver: ReviverWithSource = (_key, value, context) => {
    if (typeof value !== 'number') return value;
    const source = context?.source;
    return new JsonNumber(typeof source === 'string' ? source : String(value));
  };
  return JSON.parse(text, reviver as (key: string, value: unknown) => unknown);
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof JsonNumber);
}

/**
 * The content of a JSON primitive as Kotlin's JsonPrimitive.content gives it: a string as is, a number as its literal,
 * a boolean as "true"/"false". Null for null, missing values, objects and arrays.
 */
export function primitiveContent(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value instanceof JsonNumber) return value.text;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (typeof value === 'boolean') return String(value);
  return null;
}

/** True for a JSON string (Kotlin: JsonPrimitive.isString). */
export const isJsonString = (value: unknown): value is string => typeof value === 'string';

/** A JSON boolean, or null for anything else. */
export function booleanOrNull(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

/** Big from a decimal literal ("12.50", "1E+3"); null when it is not one. Kotlin: String.toBigDecimalOrNull(). */
export function bigOrNull(text: string | null | undefined): Big | null {
  if (text === null || text === undefined) return null;
  const s = text.trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  // Absurd exponents would make big.js build huge coefficients; they are never usable amounts.
  const exponent = /[eE]([+-]?\d+)$/.exec(s);
  if (exponent && Math.abs(Number(exponent[1])) > 1000) return null;
  try {
    return new Big(s);
  } catch {
    return null;
  }
}

/** A plain decimal string without trailing zeros and without an exponent ("12.5", "1000"). */
export function plainString(value: Big): string {
  return value.toFixed();
}

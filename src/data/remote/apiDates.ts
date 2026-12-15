/*
 * Dates as the Firefly III API sends and expects them (Android: the date helpers of Mappers.kt and ServerClock).
 * Query parameters are plain "YYYY-MM-DD" (LocalDate already is); transaction bodies need ISO-8601 with seconds and
 * offset; answers carry ATOM datetimes in the server's zone, whose first 10 characters are the server-side day.
 */
import { epochMillis, isValidLocalDate, makeDateTime, type DateTime, type LocalDate } from '@/lib/dates';

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Parses API datetimes: ATOM strings with offset ("2026-12-10T00:00:00+01:00", kept as sent), Carbon JSON in UTC
 * with microseconds ("2026-12-10T09:30:00.000000Z", category last_activity; the fraction is dropped), plain local
 * datetimes and plain dates (both read in the browser's zone). Null when nothing matches.
 */
export function parseDateTime(value: unknown): DateTime | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isValidLocalDate(s) ? makeDateTime(s, 0, 0) : null;
  const m = DATE_TIME.exec(s);
  if (!m) return null;
  const [, date, hh, mm, ss, offset] = m;
  if (!isValidLocalDate(date) || Number(hh) > 23 || Number(mm) > 59 || Number(ss ?? 0) > 59) return null;
  if (!offset) return makeDateTime(date, Number(hh), Number(mm));
  const normalized = `${date}T${hh}:${mm}:${ss ?? '00'}${normalizeOffset(offset)}`;
  if (Number.isNaN(Date.parse(normalized))) return null;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(s) ? s : normalized;
}

/** The calendar date of an API date or datetime: its first 10 characters (the server-side day). */
export function parseLocalDate(value: unknown): LocalDate | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length < 10) return null;
  const date = s.slice(0, 10);
  return isValidLocalDate(date) ? date : null;
}

function normalizeOffset(offset: string): string {
  if (offset.toUpperCase() === 'Z') return 'Z';
  const o = offset.includes(':') ? offset : `${offset.slice(0, 3)}:${offset.slice(3)}`;
  return o === '+00:00' || o === '-00:00' ? 'Z' : o;
}

/** Offset of a timestamp in minutes (0 for Z or none). */
function offsetMinutes(dateTime: DateTime): number {
  const m = /(Z|[+-]\d{2}:?\d{2})$/i.exec(dateTime.trim());
  if (!m || m[1].toUpperCase() === 'Z') return 0;
  const sign = m[1].startsWith('-') ? -1 : 1;
  const digits = m[1].replace(/[^0-9]/g, '');
  return sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Epoch milliseconds as a timestamp in the given offset, to the second: "2026-12-10T14:35:00+01:00". */
function formatAt(epochMs: number, offsetMin: number): DateTime {
  const d = new Date(Math.floor(epochMs / 1000) * 1000 + offsetMin * 60_000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const offset = offsetMin === 0 ? 'Z' : `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  return (
    `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${offset}`
  );
}

/** Request body format of transaction dates: ISO-8601 with seconds and offset, e.g. 2026-12-10T14:35:00+01:00. */
export function toApiDateTime(dateTime: DateTime): DateTime {
  const parsed = parseDateTime(dateTime);
  if (!parsed) return dateTime;
  return formatAt(epochMillis(parsed), offsetMinutes(parsed));
}

/**
 * Moves a time that is just slightly in the server's future (on the same day, at most [toleranceMs] ahead) to shortly
 * before the server's now (2 s margin: the Date header has whole-second resolution). Deliberately future-dated
 * transactions and other days stay unchanged.
 */
export function clampNearFuture(dateTime: DateTime, serverNowMs: number, toleranceMs = 15 * 60_000): DateTime {
  const parsed = parseDateTime(dateTime);
  if (!parsed) return dateTime;
  const offset = offsetMinutes(parsed);
  const safeNowMs = Math.floor((serverNowMs - 2000) / 1000) * 1000;
  const safeNow = formatAt(safeNowMs, offset);
  const ahead = epochMillis(parsed) - safeNowMs;
  return ahead > 0 && ahead <= toleranceMs && parsed.slice(0, 10) === safeNow.slice(0, 10) ? safeNow : dateTime;
}

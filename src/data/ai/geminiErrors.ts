/*
 * Gemini HTTP errors to AiError (Android: GeminiErrors.kt; docs/AI_ATTACHMENTS_NOTES.md, Gemini §7 and the reviewer
 * corrections). Also the constructors of the AiError kinds, so every message matches the Android exception's.
 */
import { AiError } from '@/domain/ai';
import { isJsonObject } from './json';

const API_KEY_INVALID = 'API_KEY_INVALID';
const ERROR_INFO_TYPE = 'type.googleapis.com/google.rpc.ErrorInfo';
const MAX_DETAIL_LENGTH = 300;

export const aiErrors = {
  notConfigured: () => new AiError('notConfigured', 'AI not configured'),
  invalidKey: () => new AiError('invalidKey', 'invalid API key'),
  permissionDenied: (detail: string | null) => new AiError('permissionDenied', detail ?? 'permission denied', { code: 403, detail }),
  quotaExceeded: (detail: string | null, code = 429) => new AiError('quotaExceeded', detail ?? 'quota exceeded', { code, detail }),
  modelNotFound: (modelId: string) => new AiError('modelNotFound', `model not found: ${modelId}`, { code: 404, detail: modelId }),
  blocked: (reason: string) => new AiError('blocked', `blocked: ${reason}`, { detail: reason }),
  /** The message is a user-facing text (UI language) where the Android code gives one. */
  unreadable: (message: string) => new AiError('unreadable', message),
  /** detail "timeout" for a request that took too long. */
  network: (message: string, timeout = false) => new AiError('network', message || 'network', { detail: timeout ? 'timeout' : null }),
  server: (code: number, detail: string | null) => new AiError('server', detail ?? `HTTP ${code}`, { code, detail }),
  storage: (cause: unknown) => new AiError('storage', `local storage failed (${cause instanceof Error ? cause.name : typeof cause})`),
};

/** `reason` of the google.rpc.ErrorInfo detail, e.g. "API_KEY_INVALID". */
function errorReason(details: unknown): string | null {
  if (!Array.isArray(details)) return null;
  for (const d of details) {
    if (isJsonObject(d) && d['@type'] === ERROR_INFO_TYPE && typeof d.reason === 'string') return d.reason;
  }
  return null;
}

/**
 * - 400 with ErrorInfo reason API_KEY_INVALID (and 401) -> invalidKey; any other 400 -> server.
 * - 402 (prepaid credit used up) and 429 RESOURCE_EXHAUSTED -> quotaExceeded.
 * - 403 PERMISSION_DENIED (blocked/leaked/restricted key, unverified project, billing) -> permissionDenied.
 * - 404 -> modelNotFound when a model was addressed, else server.
 * - everything else (3xx, 499, 5xx, 504, ...) -> server with the server message.
 */
export function fromHttp(code: number, body: string | null, modelId: string | null): AiError {
  let error: Record<string, unknown> | null = null;
  if (body && body.trim()) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (isJsonObject(parsed) && isJsonObject(parsed.error)) error = parsed.error;
    } catch {
      // not JSON: no message
    }
  }
  const rawMessage = typeof error?.message === 'string' ? error.message.trim() : '';
  const message = rawMessage ? rawMessage.slice(0, MAX_DETAIL_LENGTH) : null;
  if (error && errorReason(error.details) === API_KEY_INVALID) return aiErrors.invalidKey();
  if (code === 401) return aiErrors.invalidKey();
  if (code === 402 || code === 429) return aiErrors.quotaExceeded(message, code);
  if (code === 403) return aiErrors.permissionDenied(message);
  if (code === 404 && modelId !== null) return aiErrors.modelNotFound(modelId);
  return aiErrors.server(code, message);
}

/*
 * Every failure of the data layer reaches the UI as a FireflyError (Android: FireflyException). The UI maps it to a
 * localized message with errorMessage() in ui/components/errors.ts.
 */

export type FireflyErrorKind =
  | 'network' // no connection, DNS, timeout, TLS
  | 'unauthorized' // 401
  | 'forbidden' // 403
  | 'notFound' // 404
  | 'validation' // 422
  | 'server' // other HTTP error or unreadable answer
  | 'notFireflyApi' // a redirect or HTML page instead of the API (wrong URL, SSO gate)
  | 'notConfigured' // no server or token yet
  | 'proxyForbidden'; // this web installation does not allow that server

export class FireflyError extends Error {
  readonly kind: FireflyErrorKind;
  /** HTTP status (0 = none or unreadable). */
  readonly code: number;
  /** 422: API field paths ("transactions.0.amount") to the server's messages. */
  readonly fieldErrors: Record<string, string[]>;

  constructor(kind: FireflyErrorKind, message: string, code = 0, fieldErrors: Record<string, string[]> = {}) {
    super(message);
    this.name = 'FireflyError';
    this.kind = kind;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }

  static network(cause: unknown): FireflyError {
    return new FireflyError('network', cause instanceof Error ? cause.message : 'network error');
  }

  static validation(message: string, fieldErrors: Record<string, string[]> = {}): FireflyError {
    return new FireflyError('validation', message, 422, fieldErrors);
  }

  static notFound(message = 'not found'): FireflyError {
    return new FireflyError('notFound', message, 404);
  }
}

export function isFireflyError(e: unknown): e is FireflyError {
  return e instanceof FireflyError;
}

/**
 * True when a failed write may still have been stored by the server: a network error, a proxy page instead of the
 * API's answer (502/504), or a 5xx or unreadable answer.
 */
export function writeOutcomeUnknown(e: FireflyError): boolean {
  switch (e.kind) {
    case 'network':
      return true;
    case 'notFireflyApi':
      return e.code < 300 || e.code > 499;
    case 'server':
      return e.code === 0 || e.code >= 500;
    default:
      return false;
  }
}

/** An AbortController abort: never shown to the user. */
export function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError';
}

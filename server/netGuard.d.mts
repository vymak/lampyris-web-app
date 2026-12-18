// Types of netGuard.mjs for the TypeScript tests.
export type TrustProxy = { mode: 'private' | 'none' | 'all' } | { mode: 'list'; list: unknown };
export declare function plainAddress(address: string | undefined): string;
export declare function isInternalAddress(address: string): boolean;
export declare function publicAddresses(
  host: string,
  resolve?: (host: string, options: { all: true; verbatim: boolean }) => Promise<{ address: string; family: number }[]>,
): Promise<string[]>;
export declare function parseTrustProxy(value: string | undefined): TrustProxy;
export declare function isTrustedProxy(trust: TrustProxy, remoteAddress: string | undefined): boolean;

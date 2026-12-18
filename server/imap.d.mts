// Types of the pure helpers of imap.mjs for the TypeScript tests.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TrustProxy } from './netGuard.mjs';

export declare const KEYWORD: string;
export interface AllowedHost {
  host: string;
  port: number | null;
}
export interface ImapServerConfig {
  enabled: boolean;
  misconfigured: boolean;
  requireHttps: boolean;
  allowedHosts: AllowedHost[];
  trustProxy: TrustProxy;
}
export declare function parseAllowedHosts(value: string | undefined): AllowedHost[];
export declare function imapConfig(env: Record<string, string | undefined>, fixedServer: string | null): ImapServerConfig;
export declare function hostAllowed(config: ImapServerConfig, host: string, port: number): boolean;
export declare function cameOverHttps(req: Pick<IncomingMessage, 'headers'> & { socket?: { encrypted?: boolean; remoteAddress?: string } }, trust?: TrustProxy): boolean;
export declare function imapErrorCode(e: unknown): string;
export declare function uidSet(uids: number[]): string;
export interface ImapCandidate {
  uid: number;
  envelope: unknown;
  marked: boolean;
}
export declare function findCandidates(client: unknown, since: Date, limit?: number): Promise<{ candidates: ImapCandidate[]; truncated: boolean }>;
export declare function bodyPart(root: unknown): { part: string; html: boolean } | null;
export declare function markProcessed(client: unknown, uids: number[], options: { keywords: boolean; markSeen: boolean }): Promise<boolean>;
export declare function createImapHandler(options: unknown): ((req: IncomingMessage, res: ServerResponse, op: string) => Promise<void>) | null;
